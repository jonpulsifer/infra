import { expect, test } from 'bun:test';
import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable';
import { SQL } from 'bun';
import { type CrewAccess, crewTools } from '../src/crew-mcp.ts';
import { type DeliveryUpdate, deliveryUpdate } from '../src/delivery.ts';
import { DeliveryRecords, type DeliverySource } from '../src/delivery-store.ts';
import { migrateWorkflowLedger } from '../src/workflow-ledger.ts';
import { withDatabase } from './db.ts';

const db = withDatabase();
const owner = 'owner';
const checkout = 'sample/service';
const repository = 'sample/tasks';
const revision = 'a'.repeat(40);
const commit = 'b'.repeat(40);
const newer = 'c'.repeat(40);
const older = 'd'.repeat(40);
const digest = 'a'.repeat(64);
const plan = {
  kind: 'revision',
  pull: 21,
  implementer: 'developer',
  reviewer: 'reviewer',
  checks: ['test.yml'],
  criteria: [{ target: 'test', check: 'faults', expected: '14-passed' }],
} as const;
const ci = {
  kind: 'ci',
  check: 'test.yml',
  run: 50,
  runNumber: 10,
  attempt: 1,
  result: 'pass',
} as const;
const merge = { kind: 'merge', commit } as const;
const release = { target: 'test', deployed: newer, digest };
const rollout = { kind: 'rollout', ...release } as const;
const verify = {
  kind: 'verify',
  rolloutVersion: 5,
  ...release,
  check: 'faults',
  observed: '14-passed',
  result: 'pass',
  verifier: 'reviewer',
} as const;
const rollback = { kind: 'rollback', target: 'test', deployed: older } as const;
const allowed = () => true;
function update(
  issue: number,
  expectedVersion: number,
  event: unknown,
): DeliveryUpdate {
  const at = new Date(Date.UTC(2025, 0, 1, 1, expectedVersion)).toISOString();
  return deliveryUpdate.parse({
    repository,
    issue,
    requestKey: crypto.randomUUID(),
    at,
    revision,
    event,
    expectedVersion,
  });
}
function fixture(issue: number) {
  const calls: string[] = [];
  const source: DeliverySource = {
    async withRepositorySession(repo, permissions, use) {
      expect(repo).toBe(checkout);
      expect(Object.values(permissions)).toEqual(['read']);
      return use({
        gitAuthorization() {
          throw Error('No git credentials');
        },
        async request(path, method = 'GET') {
          expect(method).toBe('GET');
          calls.push(path);
          if (path === '/pulls/21')
            return {
              head: { sha: revision },
              merged: true,
              merge_commit_sha: commit,
            };
          if (path.startsWith('/actions/runs/')) {
            const id = Number(path.split('/').at(-1));
            return {
              id,
              run_number: id - 40,
              run_attempt: 1,
              event: 'pull_request',
              pull_requests: [{ number: 21 }],
              head_sha: id === 99 ? older : revision,
              path: '.github/workflows/test.yml',
              status: 'completed',
              conclusion: id === 51 ? 'failure' : 'success',
            };
          }
          if (path === `/compare/${commit}...${newer}?per_page=1`)
            return { status: 'ahead', merge_base_commit: { sha: commit } };
          if (path === `/compare/${commit}...${older}?per_page=1`)
            return { status: 'ahead', merge_base_commit: { sha: older } };
          throw Error('Unexpected request');
        },
      });
    },
  };
  const scope = { owner, checkout, repository, issue };
  const store = new DeliveryRecords(db().sql, source);
  const record = (version: number, event: unknown, thread = 'builder') =>
    store.record(scope, thread, update(issue, version, event), allowed);
  return { source, scope, store, record, calls };
}

test('independent delivery resumes across connections; retry, rollback and recovery keep history', async () => {
  const { source, scope, calls } = fixture(1);
  const approval = {
    kind: 'approval',
    approver: 'operator',
    target: 'main',
    scope: 'merge',
  } as const;
  const steps: [unknown, string][] = [
    [plan, 'checks-pending'],
    [ci, 'merge-pending'],
    [approval, 'merge-pending'],
    [merge, 'verification-pending'],
    [{ ...rollout, deployed: older }, 'verification-pending'],
    [rollout, 'verification-pending'],
    [
      {
        ...verify,
        rolloutVersion: 6,
        observed: 'worker-unavailable',
        result: 'unknown',
      },
      'verification-pending',
    ],
    [{ ...verify, rolloutVersion: 6 }, 'verified'],
    [rollback, 'rolled-back'],
    [rollout, 'verification-pending'],
    [{ ...verify, rolloutVersion: 10 }, 'verified'],
  ];
  const updates = steps.map(([event], i) => update(1, i, event));
  for (const [i, input] of updates.entries()) {
    const sql = new SQL(db().url, { max: 1 });
    try {
      const service = new DeliveryRecords(sql, source);
      const actor =
        input.event.kind === 'verify' ? 'separate-review' : 'builder';
      const result = await service.record(scope, actor, input, allowed);
      expect(result?.state).toBe(steps[i]![1]);
      expect(result?.version).toBe(i + 1);
      const replay = await service.record(scope, actor, input, allowed);
      expect(replay).toEqual(result);
      expect(await service.lookup(scope)).toEqual(replay);
      if (i === 4)
        expect(result?.pending).toEqual([
          {
            target: 'test',
            check: 'faults',
            reason: 'revision mismatch',
            owner: 'developer',
          },
        ]);
      if (i === 6)
        expect(result?.pending[0]).toMatchObject({
          reason: 'unknown: worker-unavailable',
          owner: 'reviewer',
        });
      if (i === 8) {
        const after = await service.record(
          scope,
          'separate-review',
          updates[7]!,
          allowed,
        );
        expect(after?.state).toBe('rolled-back');
        expect(after?.history[1]?.event).toEqual({
          ...verify,
          rolloutVersion: 6,
        });
        await expect(
          service.record(
            scope,
            'separate-review',
            update(1, 9, verify),
            allowed,
          ),
        ).rejects.toThrow();
      }
      if (i === 9)
        await expect(
          service.record(
            scope,
            'separate-review',
            {
              ...update(1, 10, { ...verify, rolloutVersion: 10 }),
              at: input.at,
            },
            allowed,
          ),
        ).rejects.toThrow();
    } finally {
      await sql.close();
    }
  }
  expect(calls).toHaveLength(5);
  const service = new DeliveryRecords(db().sql, source);
  const final = await service.lookup(scope);
  expect(final?.history.find((row) => row.kind === 'approval')?.event).toEqual(
    approval,
  );
  expect(final?.pending).toEqual([]);
  expect(await service.lookup({ ...scope, owner: 'somebody' })).toBeNull();
  expect(
    await service.lookup({ ...scope, checkout: 'sample/elsewhere' }),
  ).toBeNull();
  expect(
    await service.lookup({ ...scope, repository: 'sample/other' }),
  ).toBeNull();
});

test('every target needs independent evidence for the active build, and negative results revoke a pass', async () => {
  const { record, store, scope } = fixture(2);
  await expect(
    record(0, { ...plan, reviewer: plan.implementer }),
  ).rejects.toThrow();
  await record(0, {
    ...plan,
    criteria: [...plan.criteria, { ...plan.criteria[0], target: 'other' }],
  });
  await expect(record(1, { ...ci, run: 99, runNumber: 59 })).rejects.toThrow();
  await record(1, ci);
  await expect(record(2, { ...merge, commit: newer })).rejects.toThrow();
  await record(2, merge);
  await record(3, { ...rollout, deployed: older });
  await expect(
    record(4, { ...verify, deployed: older }, 'review'),
  ).rejects.toThrow();
  await record(4, rollout);
  await expect(record(5, verify)).rejects.toThrow();
  for (const invalid of [
    { digest: undefined },
    { deployed: commit },
    { observed: 'failed' },
    { verifier: 'developer' },
    { check: 'other' },
  ])
    await expect(
      record(5, { ...verify, ...invalid }, 'review'),
    ).rejects.toThrow();
  const first = await record(5, verify, 'review');
  expect(first?.pending).toHaveLength(1);
  expect(first?.state).toBe('verification-pending');
  await record(6, { ...rollout, target: 'other', deployed: commit });
  const passed = await record(
    7,
    { ...verify, rolloutVersion: 7, target: 'other', deployed: commit },
    'review',
  );
  expect(passed?.state).toBe('verified');
  expect(
    (
      await record(
        8,
        { ...verify, observed: 'timeout', result: 'fail' },
        'review',
      )
    )?.state,
  ).toBe('verification-pending');
  await expect(
    store.record(
      scope,
      'review',
      { ...update(2, 9, verify), at: update(2, 8, verify).at },
      allowed,
    ),
  ).rejects.toThrow();
  expect((await record(9, verify, 'review'))?.state).toBe('verified');
  expect(
    (await record(10, { ...ci, run: 51, runNumber: 11, result: 'unknown' }))
      ?.state,
  ).toBe('checks-pending');
  await expect(record(11, ci)).rejects.toThrow();
  await expect(record(11, { ...ci, run: 51, runNumber: 11 })).rejects.toThrow();
  expect((await store.lookup(scope))?.state).toBe('checks-pending');
  const changed = await store.record(
    scope,
    'builder',
    { ...update(2, 11, plan), revision: newer },
    allowed,
  );
  expect(changed?.merged).toBeNull();
  expect(changed?.pending.map((row) => row.reason)).toEqual([
    'missing',
    'missing',
    'awaiting rollout',
  ]);
  await expect(record(12, ci)).rejects.toThrow();
  await expect(
    store.record(
      scope,
      'builder',
      { ...update(2, 12, ci), revision: newer },
      allowed,
    ),
  ).rejects.toThrow();
});

test('concurrent retries insert one event; revocations, stale writes and conflicting replays fail', async () => {
  const { store, scope, record } = fixture(3);
  const first = update(3, 0, plan);
  const results = await Promise.all(
    Array.from({ length: 5 }, () =>
      store.record(scope, 'author', first, allowed),
    ),
  );
  expect(results.map((r) => r?.version)).toEqual([1, 1, 1, 1, 1]);
  await expect(
    store.record(scope, 'author', { ...first, event: ci }, allowed),
  ).rejects.toThrow();
  await expect(store.record(scope, 'other', first, allowed)).rejects.toThrow();
  let reads = 0;
  await expect(
    store.record(scope, 'author', update(3, 1, ci), () => ++reads === 1),
  ).rejects.toThrow();
  const race = await Promise.allSettled([
    record(1, ci),
    record(1, { ...ci, result: 'unknown' }),
  ]);
  expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  await expect(record(1, ci)).rejects.toThrow();
  await expect(
    store.record(
      scope,
      'author',
      { ...update(3, 2, ci), at: first.at },
      allowed,
    ),
  ).rejects.toThrow();
  expect((await store.lookup(scope))?.history).toHaveLength(2);
});

test('links only owned workflow evidence without copying the payload', async () => {
  const { store, scope, record } = fixture(4);
  const { sql } = db();
  await migrateWorkflowLedger(sql);
  const run = crypto.randomUUID();
  await sql`INSERT INTO mate_workflow_versions VALUES ('test',1,'fixture','{}','{}')`;
  await sql`INSERT INTO mate_workflow_runs(id,owner,request_key,name,version,request_digest,node,handoff,status) VALUES (${run},${owner},'key','test',1,'fixture','step','{}','completed')`;
  await sql`INSERT INTO mate_workflow_evidence VALUES (${run},'step','receipt','{"private":"do-not-copy"}',${digest})`;
  const input = {
    ...update(4, 0, plan),
    workflow: { run, evidence: { node: 'step', key: 'receipt', digest } },
  };
  await expect(
    store.record({ ...scope, owner: 'other' }, 'author', input, allowed),
  ).rejects.toThrow();
  await expect(
    store.record(
      scope,
      'author',
      {
        ...input,
        workflow: {
          run,
          evidence: { ...input.workflow.evidence, digest: '0'.repeat(64) },
        },
      },
      allowed,
    ),
  ).rejects.toThrow();
  const saved = await store.record(scope, 'author', input, allowed);
  expect(saved?.history[0]?.workflow).toEqual(input.workflow);
  expect(JSON.stringify(saved)).not.toContain('do-not-copy');
  for (let i = 1; i <= 20; i++) await record(i, { ...ci, result: 'unknown' });
  const page = await store.lookup(scope);
  expect(page?.history).toHaveLength(20);
  expect(
    (await store.lookup(scope, page?.before))?.history.map((r) => r.version),
  ).toEqual([1]);
});

test('only the private root with both current repository grants can use the tools', async () => {
  const { store, scope } = fixture(5);
  let repos = [
    { repo: checkout, preset: 'contribute' },
    { repo: repository, preset: 'read' },
  ];
  let authorized = true;
  const access = {
    admin: {
      isAdmin: () => true,
      isSuperAdmin: () => authorized,
      canManageAgents: () => true,
      crewOperator: () => 'operator',
      personalGithub: () => ({ checkout, repos, revision: 1 }),
    },
    person: {
      id: owner,
      ownerLogin: 'owner@example.test',
      profile: 'operator',
    },
    deliveries: store,
    thread: 'thread',
    turnKey: new AbortController().signal,
  } as unknown as CrewAccess;
  let remaining = Number.POSITIVE_INFINITY;
  const tools = crewTools(() => (remaining-- > 0 ? access : undefined));
  const execute = (
    action: 'Get' | 'Record',
    input: unknown,
    id: unknown = ROOT_CONVERSATION_ID,
  ) =>
    tools
      .find((t) => t.name === `kthx_crew${action}Delivery`)!
      .execute(input, { conversationId: id } as never, {} as never);
  const lookup = { repository, issue: 5 };
  const input = update(5, 0, plan);
  for (const denied of [
    { ...input, thread: 'other' },
    { ...input, event: { ...plan, logs: 'not permitted' } },
    { ...input, event: { ...plan, implementer: 'multiline\nlog' } },
    { ...input, event: { ...plan, reviewer: 'v'.repeat(80) } },
  ])
    expect((await execute('Record', denied)).isError).toBe(true);
  await expect(execute('Record', input, 'child')).rejects.toThrow(
    'Root conversation required',
  );
  expect(await store.lookup(scope)).toBeNull();
  expect((await execute('Record', input)).isError).not.toBe(true);
  expect((await execute('Get', lookup)).isError).not.toBe(true);
  await expect(execute('Get', lookup, 'child')).rejects.toThrow(
    'Root conversation required',
  );
  const denied = async () => {
    const result = await execute('Get', lookup);
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).not.toContain(repository);
    expect((await execute('Record', update(5, 1, ci))).isError).toBe(true);
  };
  remaining = 1;
  const lost = await execute('Get', lookup);
  expect(lost.isError).toBe(true);
  expect(JSON.stringify(lost)).not.toContain('faults');
  remaining = 2;
  expect((await execute('Record', update(5, 1, ci))).isError).toBe(true);
  remaining = Number.POSITIVE_INFINITY;
  authorized = false;
  await denied();
  authorized = true;
  repos = repos.slice(0, 1);
  await denied();
  repos = [{ repo: repository, preset: 'triage' }];
  await denied();
  expect((await store.lookup(scope))?.version).toBe(1);
});

test('rejects self-certification and invalidates a pass even when comparison is unavailable', async () => {
  const { record, store, scope } = fixture(6);
  await record(0, plan);
  await record(1, ci, 'checks');
  await record(2, merge, 'merger');
  await record(3, rollout, 'deploy');
  const observation = { ...verify, rolloutVersion: 4 };
  for (const role of ['builder', 'checks', 'merger', 'deploy'])
    await expect(record(4, observation, role)).rejects.toThrow();
  await expect(record(4, verify, 'review')).rejects.toThrow();
  expect((await record(4, observation, 'review'))?.state).toBe('verified');
  const deployed = 'f'.repeat(40);
  const unproven = await record(5, { ...rollout, deployed });
  expect(unproven?.pending[0]?.reason).toBe('ancestry unavailable');
  await expect(
    record(6, { ...verify, deployed, rolloutVersion: 6 }, 'review'),
  ).rejects.toThrow();
  expect((await store.lookup(scope))?.state).toBe('verification-pending');
});

test('returning to a prior head neither restores passes nor forgets newer failures', async () => {
  const { record, store, scope } = fixture(7);
  await record(0, plan);
  await record(1, ci);
  await record(2, { ...ci, run: 51, runNumber: 11, result: 'fail' });
  await store.record(
    scope,
    'builder',
    { ...update(7, 3, plan), revision: newer },
    allowed,
  );
  const reset = await record(4, plan);
  expect(reset?.pending[0]?.reason).toBe('missing');
  await expect(record(5, ci)).rejects.toThrow('Stale workflow result');
  expect((await record(5, { ...ci, run: 52, runNumber: 12 }))?.state).toBe(
    'merge-pending',
  );
});

test('reviewers cannot turn into implementers to satisfy their own remaining checks', async () => {
  const { record } = fixture(8);
  await record(0, plan);
  await record(1, merge);
  await record(2, rollout);
  const observation = { ...verify, rolloutVersion: 3 };
  expect((await record(3, observation, 'review'))?.state).toBe(
    'checks-pending',
  );
  await expect(record(4, ci, 'review')).rejects.toThrow(
    'Separate implementation',
  );
  await record(
    4,
    { ...observation, result: 'fail', observed: 'failed' },
    'review',
  );
  expect((await record(5, ci))?.state).toBe('verification-pending');
});
