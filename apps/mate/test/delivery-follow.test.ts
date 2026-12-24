import { expect, test } from 'bun:test';
import { SQL } from 'bun';
import { type CrewAccess, command } from '../src/crew-mcp.ts';
import type { DeliveryUpdate } from '../src/delivery.ts';
import { DeliveryRecords, type DeliverySource } from '../src/delivery-store.ts';
import type { PersonalGithubView } from '../src/personal-github.ts';
import { PostgresThreadStore } from '../src/store.ts';
import { withDatabase } from './db.ts';
import { FakeClock } from './support.ts';

const db = withDatabase();
const revision = 'a'.repeat(40);
const commit = 'b'.repeat(40);
const checkout = 'example/checkout';
const repository = 'example/tasks';
const owner = 'alice';
const profile = 'operator';
const plan = {
  kind: 'revision' as const,
  pull: 21,
  implementer: 'developer',
  reviewer: 'reviewer',
  checks: ['ci.yml'],
  criteria: [{ target: 'test', check: 'status', expected: 'ready' }],
};
const ci = {
  kind: 'ci',
  check: 'ci.yml',
  run: 75,
  runNumber: 4,
  attempt: 2,
  result: 'pass',
} as const;
const merge = { kind: 'merge', commit } as const;
const rollout = { kind: 'rollout', deployed: commit, target: 'test' } as const;
const verify = {
  ...rollout,
  kind: 'verify',
  check: 'status',
  result: 'pass',
  verifier: 'reviewer',
  observed: 'ready',
} as const;
const ok = async () => true;
async function setup(issue: number) {
  const { sql } = db();
  const clock = new FakeClock();
  const thread = `web:follow-${issue}`;
  await new PostgresThreadStore(sql, clock).open(
    { channel: 'web', chat: 'web', thread: `follow-${issue}` },
    profile,
    owner,
  );
  const scope = { owner, checkout, repository, issue };
  const github: PersonalGithubView = {
    revision: 1,
    repos: [
      { repo: repository, preset: 'read' },
      { repo: checkout, preset: 'contribute' },
    ],
    checkout,
    actionsWriteAllowed: false,
    checkoutActionsWrite: false,
  };
  const calls: string[] = [];
  const notices: string[] = [];
  const remote = {
    state: 'open',
    merged: false,
    head: { sha: revision },
    base: { ref: 'main' },
    merge_commit_sha: commit,
  };
  const run = {
    id: 75,
    run_number: 4,
    run_attempt: 2,
    event: 'pull_request',
    pull_requests: [{ number: 21 }],
    head_sha: revision,
    path: '.github/workflows/ci.yml',
    status: 'completed',
    conclusion: 'success',
  };
  const gate = {
    read: async () => {},
    total: 3,
    buildStatus: 'queued',
    buildResult: 'success',
    links: [{ number: 21, head: { sha: revision } }],
  };
  const source: DeliverySource = {
    async withRepositorySession(repo, permissions, use) {
      expect(repo).toBe(checkout);
      expect(Object.values(permissions).every((p) => p === 'read')).toBe(true);
      return use({
        gitAuthorization() {
          throw Error('No git credential');
        },
        async request(path, method = 'GET') {
          expect(method).toBe('GET');
          calls.push(path);
          await gate.read();
          if (path === `/commits/${revision}/pulls?per_page=2`)
            return gate.links;
          if (path === '/pulls/21') return remote;
          if (path === '/actions/runs/75') return run;
          if (
            path ===
            `/actions/runs?head_sha=${revision}&event=pull_request&per_page=100`
          )
            return {
              total_count: gate.total,
              workflow_runs: [
                {
                  ...run,
                  head_sha: commit,
                  run_number: 10,
                  conclusion: 'failure',
                },
                { ...run, run_attempt: 1, conclusion: 'failure' },
                run,
              ],
            };
          if (
            path === `/actions/runs?head_sha=${commit}&event=push&per_page=100`
          )
            return {
              total_count: 2,
              workflow_runs: [
                run,
                {
                  ...run,
                  path: '.github/workflows/build.yml',
                  event: 'push',
                  status: gate.buildStatus,
                  conclusion: gate.buildResult,
                  head_sha: commit,
                },
              ],
            };
          throw Error('Unexpected request');
        },
      });
    },
  };
  const store = new DeliveryRecords(sql, source, clock);
  const record = (
    version: number,
    event: DeliveryUpdate['event'],
    head = revision,
  ) =>
    store.record(
      scope,
      event.kind === 'verify' ? 'review' : thread,
      {
        repository,
        issue,
        revision: head,
        event,
        requestKey: crypto.randomUUID(),
        expectedVersion: version,
        at: new Date(1_700_000_000_000 + version).toISOString(),
      },
      ok,
    );
  await record(0, plan);
  const start = {
    repository,
    issue,
    action: 'follow',
    expectedVersion: 1,
    expectedControl: null,
  } as const;
  const control = (request: Parameters<typeof store.follows.set>[1] = start) =>
    store.follows.set(scope, request, thread, profile, github.revision, ok);
  const notice = () => store.follows.notice(thread, owner, profile, github);
  let previous: string | null = null;
  const poll = async (service = store) => {
    await service.follows.poll((person, agent) =>
      person === owner && agent === profile ? github : undefined,
    );
    const text = await notice();
    if (text && text !== previous) notices.push(text);
    previous = text;
    return service.follows.get(scope);
  };
  return {
    sql,
    thread,
    scope,
    store,
    clock,
    github,
    start,
    source,
    control,
    poll,
    record,
    notices,
    notice,
    calls,
    remote,
    run,
    gate,
  };
}

test('a supervised change survives restart, waits quietly and asks for independent review again after rollback', async () => {
  const f = await setup(1);
  const {
    store,
    clock,
    control,
    record,
    poll,
    notices,
    scope,
    github,
    remote,
  } = f;
  expect((await store.inspect(scope))?.follow).toBeNull();
  await poll();
  expect(f.calls).toHaveLength(0);
  const first = await control();
  await expect(control()).rejects.toThrow('Reload');
  f.run.status = 'in_progress';
  expect((await poll())?.step).toBe('checks');
  expect(f.calls).toHaveLength(2);
  await poll();
  expect(f.calls).toHaveLength(2);
  expect(notices).toHaveLength(0);
  f.run.status = 'completed';
  await clock.advance(120_000);
  const sql = new SQL(db().url, { max: 1 });
  try {
    const other = new DeliveryRecords(sql, f.source, clock);
    await Promise.all([poll(other), poll()]);
    expect((await other.follows.get(scope))?.step).toBe('receipts');
    expect(notices).toHaveLength(1);
    expect(f.calls).toHaveLength(4);
    expect((await other.lookup(scope))?.version).toBe(1);
  } finally {
    await sql.close();
  }
  await record(1, ci);
  expect((await poll())?.step).toBe('approval');
  await record(2, {
    kind: 'approval',
    target: 'main',
    scope: 'merge',
    approver: 'owner',
  });
  expect((await poll())?.step).toBe('merge');
  remote.merged = true;
  remote.state = 'closed';
  await clock.advance(120_000);
  expect((await poll())?.step).toBe('merged');
  expect((await store.lookup(scope))?.merged).toBeNull();
  await record(3, merge);
  const requests = f.calls.length;
  expect((await poll())?.step).toBe('rollout');
  await record(4, { ...rollout, deployed: 'c'.repeat(40) });
  expect((await poll())?.step).toBe('investigate');
  await record(5, rollout);
  expect(await poll()).toMatchObject({
    step: 'review',
    responsible: 'reviewer',
    nextAt: null,
  });
  await record(6, {
    ...verify,
    rolloutVersion: 6,
    result: 'unknown',
    observed: 'unavailable',
  });
  expect((await poll())?.step).toBe('investigate');
  await record(7, { ...verify, rolloutVersion: 6 });
  expect(await poll()).toMatchObject({ step: 'verified', nextAt: null });
  expect((await store.follows.list(owner, github)).items).toEqual([]);
  await record(8, { kind: 'rollback', target: 'test', deployed: revision });
  expect((await poll())?.step).toBe('rollback');
  expect((await store.follows.list(owner, github)).items[0]).toMatchObject({
    repository,
    issue: 1,
    step: 'rollback',
    control: first.control,
  });
  await record(9, rollout);
  expect((await poll())?.step).toBe('review');
  await record(10, { ...verify, rolloutVersion: 10 });
  expect((await poll())?.step).toBe('verified');
  expect(
    f.calls
      .slice(requests)
      .filter((path) => path.includes('event=pull_request')),
  ).toHaveLength(5);
  expect(notices.filter((n) => n.includes('Delivery verified'))).toHaveLength(
    2,
  );
  for (const text of notices)
    for (const value of [repository, checkout, revision, commit, 'reviewer'])
      expect(text).not.toContain(value);
  const rows =
    await f.sql`SELECT text FROM mate_web_messages WHERE thread=${f.thread} AND role='notice' ORDER BY id`;
  expect(rows).toHaveLength(0);
});

test('cancel and new evidence invalidate in-flight checks, including a return to the old SHA', async () => {
  for (const issue of [2, 3]) {
    const f = await setup(issue);
    const first = await f.control();
    const started = Promise.withResolvers<void>();
    const proceed = Promise.withResolvers<void>();
    f.gate.read = async () => {
      started.resolve();
      await proceed.promise;
    };
    const pending = f.poll();
    await started.promise;
    if (issue === 2)
      await f.control({
        ...f.start,
        action: 'cancel',
        expectedControl: first.control,
      });
    else {
      await f.record(1, plan, commit);
      await f.record(2, plan);
    }
    proceed.resolve();
    await pending;
    expect((await f.poll())?.step).toBe(issue === 2 ? 'cancelled' : 'replaced');
    expect(f.notices).toHaveLength(0);
    expect(f.calls).toHaveLength(1);
    await expect(f.control()).rejects.toThrow();
  }
});

test('read errors, stale heads and slow checks are bounded and no evidence is appended', async () => {
  for (const [issue, mode] of [
    'missing',
    'truncated',
    'changed',
    'closed',
    'fail',
    'timeout',
  ].entries()) {
    const f = await setup(10 + issue);
    await f.control();
    if (mode === 'truncated') f.gate.total = 101;
    if (mode === 'missing')
      f.gate.read = async () => {
        throw Error('private failure');
      };
    if (mode === 'changed') f.remote.head.sha = commit;
    if (mode === 'closed') f.remote.state = 'closed';
    if (mode === 'fail') f.run.conclusion = 'failure';
    if (mode === 'timeout') f.run.status = 'queued';
    for (let i = 0; i < 9; i++) {
      await f.poll();
      await f.clock.advance(30 * 60_000);
    }
    const last = await f.poll();
    expect(last?.nextAt).toBeNull();
    expect(last?.step).toBe(
      mode === 'closed' || mode === 'changed'
        ? mode
        : mode === 'missing' || mode === 'truncated'
          ? 'unavailable'
          : mode === 'fail'
            ? 'failed'
            : 'stalled',
    );
    expect(f.notices).toHaveLength(1);
    expect(f.calls.length).toBeLessThanOrEqual(14);
    expect((await f.store.lookup(f.scope))?.version).toBe(1);
  }
});

test('owner, checkout, thread privacy and grant revision are checked before and after GitHub reads', async () => {
  for (const [n, mode] of ['grant', 'member', 'archived', 'denied'].entries()) {
    const f = await setup(20 + n);
    await f.control();
    const revoke = async () => {
      if (mode === 'grant') f.github.revision++;
      if (mode === 'member')
        await f.sql`INSERT INTO mate_thread_members VALUES(${f.thread},'another','member','alice',1) ON CONFLICT DO NOTHING`;
      if (mode === 'archived')
        await f.sql`UPDATE mate_threads SET archived=TRUE WHERE key=${f.thread}`;
    };
    if (mode === 'denied') f.github.repos.pop();
    else f.gate.read = revoke;
    expect((await f.poll())?.step).toBe('suspended');
    expect(f.calls).toHaveLength(mode === 'denied' ? 0 : 1);
    expect(f.notices).toHaveLength(0);
    if (mode === 'denied') {
      await expect(f.store.follows.list(owner, f.github)).rejects.toThrow(
        'Checkout unavailable',
      );
      continue;
    }
    expect((await f.store.follows.list('another', f.github)).items).toEqual([]);
    expect(
      (
        await f.store.follows.list(owner, {
          ...f.github,
          repos: f.github.repos.slice(1),
        })
      ).items,
    ).toEqual([]);
  }
});

test('the private tool binds the planning thread and cannot start a watch with only read access', async () => {
  const f = await setup(30);
  const ctx = {
    admin: {
      isAdmin: () => true,
      isSuperAdmin: () => true,
      canManageAgents: () => true,
      crewOperator: () => profile,
      personalGithub: () => f.github,
    },
    person: { id: owner, ownerLogin: 'owner@example.test', profile },
    deliveries: f.store,
    thread: f.thread,
    turnKey: new AbortController().signal,
  } as unknown as CrewAccess;
  const tool = () =>
    command(ctx, 'kthx_crewFollowDelivery', f.start, async () => ctx);
  ctx.thread = 'review';
  await expect(tool()).rejects.toThrow();
  ctx.thread = f.thread;
  f.github.repos[1]!.preset = 'read';
  await expect(tool()).rejects.toThrow();
  f.github.repos[1]!.preset = 'contribute';
  expect(await tool()).toMatchObject({ step: 'queued' });
  expect(
    await command(
      ctx,
      'kthx_crewGetDelivery',
      { repository, issue: 30 },
      async () => ctx,
    ),
  ).toMatchObject({ follow: { step: 'queued' } });
  await f.sql`DELETE FROM mate_threads WHERE key=${f.thread}`;
  expect(await f.store.follows.get(f.scope)).toBeNull();
});

test('a newer attempt needs its own receipt; a post-merge build cannot establish rollout', async () => {
  const f = await setup(40);
  await f.control({ ...f.start, build: 'build.yml' });
  await f.record(1, ci);
  f.run.run_attempt++;
  expect((await f.poll())?.step).toBe('receipts');
  await f.record(2, { ...ci, attempt: 3 });
  f.remote.merged = true;
  await f.record(3, merge);
  f.gate.buildStatus = 'queued';
  expect((await f.poll())?.step).toBe('build');
  f.gate.buildStatus = 'completed';
  f.gate.buildResult = 'failure';
  await f.clock.advance(120_000);
  expect((await f.poll())?.step).toBe('buildFailed');
  f.gate.buildResult = 'success';
  await f.clock.advance(300_000);
  expect((await f.poll())?.step).toBe('rollout');
  expect((await f.store.lookup(f.scope))?.state).toBe('verification-pending');
  await f.record(4, rollout);
  expect((await f.poll())?.step).toBe('review');
});

test('an invite committing while the thread lock waits blocks follow-up registration', async () => {
  const f = await setup(45);
  const { attempt } = await f.sql.begin(async (tx) => {
    await tx`INSERT INTO mate_thread_members VALUES(${f.thread},'other','viewer','alice',1)`;
    const attempt = Promise.allSettled([f.control()]);
    for (let n = 0; n < 100; n++) {
      const [blocked] =
        await tx`SELECT 1 FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid)) LIMIT 1`;
      if (blocked) return { attempt };
      await Bun.sleep(5);
    }
    throw Error('Expected the follow-up to wait for the invite');
  });
  expect(await attempt).toEqual([
    { status: 'rejected', reason: Error('Follow-up denied') },
  ]);
  expect(await f.store.follows.get(f.scope)).toBeNull();
});

test('only a current private owner stream can see action notices, even after a later invite', async () => {
  const f = await setup(46);
  await f.control();
  f.remote.state = 'closed';
  await f.poll();
  expect(await f.notice()).toContain('closed without merge');
  expect(
    await f.store.follows.notice(f.thread, 'other', profile, f.github),
  ).toBeNull();
  expect(
    await f.store.follows.notice(f.thread, owner, 'other', f.github),
  ).toBeNull();
  expect(
    await f.store.follows.notice(f.thread, owner, profile, {
      ...f.github,
      revision: 2,
    }),
  ).toBeNull();
  await f.sql`INSERT INTO mate_thread_members VALUES(${f.thread},'other','viewer','alice',1)`;
  expect(await f.notice()).toBeNull();
  expect(
    await f.sql`SELECT 1 FROM mate_web_messages WHERE thread=${f.thread}`,
  ).toHaveLength(0);
});

test('manual dispatch, unrelated pulls and ambiguous associations cannot satisfy PR checks', async () => {
  const f = await setup(51);
  await f.control();
  f.run.event = 'workflow_dispatch';
  await expect(f.record(1, ci)).rejects.toThrow('Run does not match');
  expect((await f.poll())?.step).toBe('checks');
  f.run.event = 'pull_request';
  f.run.pull_requests = [{ number: 99 }];
  await expect(f.record(1, ci)).rejects.toThrow('Run does not match');
  f.run.pull_requests = [];
  f.gate.links.push({ number: 22, head: { sha: revision } });
  await expect(f.record(1, ci)).rejects.toThrow('Run does not match');
  f.gate.links.pop();
  await f.record(1, ci);
  expect((await f.poll())?.step).toBe('approval');
  await f.record(2, {
    kind: 'approval',
    scope: 'merge',
    target: 'other',
    approver: 'owner',
  });
  expect((await f.poll())?.step).toBe('approval');
  await f.record(3, {
    kind: 'approval',
    scope: 'merge',
    target: 'main',
    approver: 'owner',
  });
  f.gate.read = async () => {
    if (f.calls.at(-1)?.startsWith('/actions/runs?'))
      f.remote.head.sha = commit;
  };
  expect((await f.poll())?.step).toBe('changed');
});

test('an unexpected failed rerun blocks a completion banner after merge without rewriting history', async () => {
  const f = await setup(52);
  await f.control();
  await f.record(1, ci);
  f.remote.merged = true;
  await f.record(2, merge);
  await f.record(3, rollout);
  await f.record(4, { ...verify, rolloutVersion: 4 });
  f.run.run_attempt++;
  f.run.conclusion = 'failure';
  expect((await f.poll())?.step).toBe('failed');
  expect(await f.notice()).toContain('failed checks');
  expect((await f.store.lookup(f.scope))?.version).toBe(5);
});

test('the final polling slot reports a new failure instead of masking it as a stall', async () => {
  const f = await setup(53);
  await f.control();
  f.run.status = 'in_progress';
  for (let i = 0; i < 6; i++) {
    expect((await f.poll())?.step).toBe('checks');
    await f.clock.advance(30 * 60_000);
  }
  f.run.status = 'completed';
  f.run.conclusion = 'failure';
  expect(await f.poll()).toMatchObject({ step: 'failed', nextAt: null });
  expect(f.notices).toHaveLength(1);
});

test('finalizing a poll serializes with the planning thread recording fresh evidence', async () => {
  const f = await setup(55);
  await f.control();
  f.remote.state = 'closed';
  const started = Promise.withResolvers<void>();
  const proceed = Promise.withResolvers<void>();
  f.gate.read = async () => {
    started.resolve();
    await proceed.promise;
  };
  const pending = f.poll();
  await started.promise;
  const saved = await f.store.record(
    f.scope,
    f.thread,
    {
      repository,
      issue: 55,
      revision,
      expectedVersion: 1,
      requestKey: crypto.randomUUID(),
      at: new Date().toISOString(),
      event: {
        kind: 'approval',
        scope: 'merge',
        target: 'main',
        approver: 'owner',
      },
    },
    async (tx) => {
      if (!tx) return true;
      proceed.resolve();
      for (let n = 0; n < 100; n++) {
        const [blocked] =
          await tx`SELECT 1 FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid)) LIMIT 1`;
        if (blocked) {
          await tx`SELECT 1 FROM mate_threads WHERE key=${f.thread} FOR UPDATE`;
          return true;
        }
        await Bun.sleep(5);
      }
      throw Error('Expected the poll to wait for new evidence');
    },
  );
  expect(saved?.version).toBe(2);
  expect((await pending)?.version).toBe(2);
});
