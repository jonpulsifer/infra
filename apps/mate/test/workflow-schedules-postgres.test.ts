import { expect, test } from 'bun:test';
import { PostgresAutomationConsole } from '../src/automation-console.ts';
import { GithubAppError } from '../src/github-app.ts';
import { silentLog } from '../src/log.ts';
import {
  dailySlots,
  type ScheduleSpec,
  scheduleKeys,
  scheduleRevocation,
  WorkflowSchedules,
} from '../src/workflow-schedules.ts';
import { withDatabase } from './db.ts';
import { RecordingLog } from './support.ts';

const database = withDatabase();
const yaml = `format: 1
name: scheduled-example
version: 1
entry: start
nodes:
  - id: start
    kind: task
    input: workflow-text@1
    output: workflow-text@1
    handler: copy-handoff@1
    attempts: 1
    retryMs: 1
    leaseMs: 1000
    edges:
      - route: done
        to: null
`;
const generic = {
  time: '09:30',
  target: {
    kind: 'workflow',
    name: 'scheduled-example',
    version: 1,
    input: { text: 'scheduled' },
  },
} satisfies ScheduleSpec;

async function makeOverdue(id: string) {
  await database()
    .sql`UPDATE mate_workflow_schedules SET next_at = clock_timestamp() - interval '9 days' WHERE id = ${id}`;
}

const runs = (owner: string) =>
  database()
    .sql`SELECT id, request_key, version FROM mate_workflow_runs WHERE owner = ${owner}`;

async function eventually(check: () => Promise<boolean>) {
  const deadline = Date.now() + 8_000;
  do {
    if (await check()) return;
    await Bun.sleep(25);
  } while (Date.now() < deadline);
  expect(await check()).toBe(true);
}

test('schedule CRUD isolates owners and restart coalesces old slots once across replicas', async () => {
  const owner = 'generic-owner';
  let authorized = true;
  const open = () =>
    new PostgresAutomationConsole(
      database().sql,
      () => true,
      null,
      (id) => id === 'other' || (id === owner && authorized),
      silentLog,
    );
  const initial = open();
  const one = open();
  const two = open();
  try {
    await initial.publish(yaml);
    expect(await runs(owner)).toEqual([]);
    await expect(
      initial.schedules.create('member', generic),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      initial.schedules.create(owner, {
        ...generic,
        target: { ...generic.target, version: 3 },
      }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      initial.schedules.create(owner, {
        ...generic,
        target: { ...generic.target, input: true },
      }),
    ).rejects.toMatchObject({ status: 422 });
    const schedule = await initial.schedules.create(owner, generic);
    expect(schedule.nextAt!.getTime()).toBeGreaterThan(Date.now());
    expect(await initial.schedules.list('other')).toEqual([]);
    expect(
      await initial.schedules.update('other', schedule.id, { paused: true }),
    ).toBeNull();
    expect(await initial.schedules.delete('other', schedule.id)).toBe(false);
    const edited = await initial.schedules.update(owner, schedule.id, {
      ...generic,
      time: '17:01',
    });
    expect(edited?.time).toBe('17:01');
    expect(
      await initial.schedules.update(owner, schedule.id, { paused: true }),
    ).toMatchObject({ state: 'paused', nextAt: null });
    await makeOverdue(schedule.id);
    one.start();
    two.start();
    await Bun.sleep(100);
    expect(await runs(owner)).toEqual([]);
    const resumed = await initial.schedules.update(owner, schedule.id, {
      paused: false,
    });
    expect(resumed!.nextAt!.getTime()).toBeGreaterThan(Date.now());
    await makeOverdue(schedule.id);
    await initial.stop();
    const expectedSlot = dailySlots(new Date(), '17:01').latest;
    await eventually(async () => (await runs(owner)).length === 1);
    const [run] = await runs(owner);
    expect(run.request_key).toBe(scheduleKeys(schedule.id, expectedSlot, true));
    expect(run.version).toBe(1);
    const fired = (await two.schedules.list(owner))[0]!;
    expect(fired.lastRun).toBe(run.id);
    expect(fired.lastAt).toEqual(expectedSlot);

    await makeOverdue(schedule.id);
    await eventually(
      async () =>
        (await two.schedules.list(owner))[0]!.nextAt!.getTime() > Date.now(),
    );
    expect(await runs(owner)).toHaveLength(1);

    authorized = false;
    await makeOverdue(schedule.id);
    await eventually(async () => {
      const [row] = await database()
        .sql`SELECT state FROM mate_workflow_schedules WHERE id = ${schedule.id}`;
      return row.state === 'revoked';
    });
    expect(await runs(owner)).toHaveLength(1);
    authorized = true;
    expect(
      await two.schedules.update(owner, schedule.id, { paused: false }),
    ).toBeNull();
    expect((await two.schedules.list(owner))[0]?.lastFailure).toBe(
      scheduleRevocation.owner,
    );
    expect(await two.schedules.delete(owner, schedule.id)).toBe(true);
    expect(await two.schedules.list(owner)).toEqual([]);
    expect(await runs(owner)).toHaveLength(1);
  } finally {
    await Promise.all([initial.stop(), one.stop(), two.stop()]);
  }
}, 20_000);

test('dependency occurrences pin freshly observed commits and revoke on repository access loss', async () => {
  const owner = 'report-owner';
  const repository = 'crew/repo';
  const commit = 'a'.repeat(40);
  let head = commit;
  let failure: GithubAppError | null = null;
  const log = new RecordingLog();
  const paths: string[] = [];
  const source = {
    repository,
    github: {
      async read<T>(path: string): Promise<T> {
        paths.push(path);
        if (failure) throw failure;
        if (!path) return { default_branch: 'main' } as T;
        if (path === '/commits/main') return { sha: head } as T;
        if (path === `/contents/package.json?ref=${head}`) {
          const bytes = Buffer.from(
            JSON.stringify({ dependencies: { sample: '1.0.0' } }),
          );
          return {
            type: 'file',
            encoding: 'base64',
            size: bytes.length,
            content: bytes.toString('base64'),
          } as T;
        }
        throw new GithubAppError(404, 'Not found');
      },
    },
  };
  const service = new PostgresAutomationConsole(
    database().sql,
    () => true,
    source,
    (id) => id === owner,
    log,
  );
  const spec = {
    time: '14:10',
    target: { kind: 'dependency', repository, package: 'sample', to: '1.0.1' },
  } satisfies ScheduleSpec;
  try {
    await expect(
      service.schedules.create(owner, {
        ...spec,
        target: { ...spec.target, repository: 'crew/elsewhere' },
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(paths).toEqual([]);
    const schedule = await service.schedules.create(owner, spec);
    expect(schedule.commit).toBe(commit);
    expect(await runs(owner)).toEqual([]);
    head = 'b'.repeat(40);
    paths.length = 0;
    await makeOverdue(schedule.id);
    failure = new GithubAppError(
      403,
      'private upstream text',
      'rate-limit',
      180,
    );
    await service.schedules.work();
    expect((await service.schedules.list(owner))[0]).toMatchObject({
      state: 'active',
      lastFailure: 'GitHub rate limit reached.',
    });
    expect(log.of('A workflow schedule will retry.')[0]?.fields).toEqual({
      scheduleId: schedule.id,
      kind: 'dependency',
      phase: 'prepare',
      reason: 'GitHub rate limit reached.',
      retrySeconds: 180,
    });
    expect(JSON.stringify(log.entries)).not.toContain('private upstream text');
    const [retry] = await database()
      .sql`SELECT retry_at FROM mate_workflow_schedules WHERE id = ${schedule.id}`;
    expect(retry.retry_at.getTime()).toBeGreaterThan(Date.now() + 170_000);
    failure = null;
    await service.schedules.work();
    expect(await runs(owner)).toEqual([]);
    await database()
      .sql`UPDATE mate_workflow_schedules SET retry_at = NULL WHERE id = ${schedule.id}`;
    paths.length = 0;
    await service.schedules.work();
    expect((await service.schedules.list(owner))[0]?.lastFailure).toBeNull();
    const [run] = await runs(owner);
    const [pin] = await database()
      .sql`SELECT source_sha FROM mate_janitor_sources WHERE owner = ${owner} AND run_id = ${run.id}`;
    expect(pin.source_sha).toBe(head);
    expect(paths).toEqual([
      '',
      '/commits/main',
      ...['package.json', 'bun.lock', 'package-lock.json'].map(
        (path) => `/contents/${path}?ref=${head}`,
      ),
    ]);
    failure = new GithubAppError(
      403,
      'Resource not accessible by integration',
      'access',
    );
    await makeOverdue(schedule.id);
    await service.schedules.work();
    expect((await service.schedules.list(owner))[0]).toMatchObject({
      state: 'revoked',
      lastFailure: scheduleRevocation.access,
    });
    expect(await runs(owner)).toHaveLength(1);
  } finally {
    await service.stop();
  }
}, 15_000);

test('pausing can fence an in-flight observation without waiting for the network', async () => {
  const owner = 'paused-owner';
  const sql = database().sql;
  const store = new WorkflowSchedules(sql);
  const schedule = await store.create(
    owner,
    generic,
    { digest: 'fixture', input: generic.target.input },
    () => {},
  );
  await makeOverdue(schedule.id);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let dispatches = 0;
  const work = store.work(
    async ({ pin }) => {
      entered.resolve();
      await release.promise;
      return pin;
    },
    async () => {
      dispatches++;
      return { revoke: scheduleRevocation.workflow };
    },
  );
  try {
    await entered.promise;
    expect(
      await store.work(
        async () => {
          throw new Error('Claimed twice');
        },
        async () => ({ revoke: scheduleRevocation.workflow }),
      ),
    ).toBeUndefined();
    expect(
      await store.update(
        owner,
        schedule.id,
        { paused: true },
        undefined,
        () => {},
      ),
    ).toMatchObject({ state: 'paused' });
  } finally {
    release.resolve();
    await work;
  }
  expect(dispatches).toBe(0);
  expect(await runs(owner)).toEqual([]);
});
