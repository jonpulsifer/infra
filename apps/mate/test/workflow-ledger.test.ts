import { beforeAll, expect, test } from 'bun:test';
import type { Usage } from '@earendil-works/pi-ai';
import { z } from 'zod';
import {
  defineWorkflow,
  type WorkflowAdapter,
  WorkflowContracts,
  workflowDigest,
} from '../src/workflow.ts';
import {
  readWorkflowAnalytics,
  readWorkflowAnalyticsTrace,
} from '../src/workflow-analytics.ts';
import {
  DEPENDENCY_QUARANTINE_MS,
  dependencyShadowAdapters,
  dependencyShadowContracts,
  dependencyShadowWorkflow,
} from '../src/workflow-dependency.ts';
import {
  migrateWorkflowLedger,
  PostgresWorkflowEngine,
} from '../src/workflow-ledger.ts';
import { expectRows, withDatabase } from './db.ts';

const db = withDatabase();
beforeAll(async () => {
  await Promise.all([
    migrateWorkflowLedger(db().sql),
    migrateWorkflowLedger(db().sql),
  ]);
});

const owner = 'crew-owner';
const definition = defineWorkflow({
  format: 1,
  name: 'test-retry',
  version: 1,
  entry: 'execute',
  nodes: [
    {
      id: 'execute',
      kind: 'agent',
      handler: 'review@1',
      input: 'number@1',
      output: 'number@1',
      attempts: 2,
      retryMs: 60_000,
      leaseMs: 60_000,
      edges: [{ route: 'ok', to: null }],
    },
  ],
});
const contracts = new WorkflowContracts().register('number@1', z.number());
const retry = { owner, name: definition.name, version: 1, input: 1 };

function usage(
  totalTokens: number,
  total: number,
  totalFromProvider = false,
): Usage {
  return {
    input: totalTokens,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens,
    cost: {
      input: total,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      total,
      totalFromProvider,
    },
  };
}

async function makeDue(runId: string) {
  await db()
    .sql`UPDATE mate_workflow_runs SET due_at = clock_timestamp() - interval '1 second' WHERE id = ${runId}`;
}

test('immutable versions, idempotent starts, owner isolation, strict results, and retry after restart', async () => {
  const adapter: WorkflowAdapter = ({
    attempt,
    input,
    idempotencyKey,
    outputSchema,
    recordUsage,
  }) => {
    expect(input).toBe(1);
    expect(outputSchema).toMatchObject({ type: 'number' });
    if (attempt === 1) {
      recordUsage?.(usage(12, 0));
      return { route: 'ok', output: 'incorrect' };
    }
    recordUsage?.(usage(3, 0.125), 'provider/actual');
    recordUsage?.(usage(4, 0.25, true), 'provider/actual');
    return {
      route: 'ok',
      output: 2,
      evidence: [{ key: 'review', data: { idempotencyKey } }],
    };
  };
  const engine = new PostgresWorkflowEngine(db().sql, contracts, {
    tasks: new Map(),
    agent: adapter,
  });
  const [published] = await Promise.all([
    engine.publish(definition),
    engine.publish(definition),
  ]);
  expect(await engine.version(definition.name, 1)).toEqual(published);
  await expect(
    engine.publish({
      ...definition,
      nodes: definition.nodes.map((n) => ({ ...n, leaseMs: 42 })),
    }),
  ).rejects.toThrow('different content');
  const request = { ...retry, requestKey: 'retry-test' };
  const [run, duplicate] = await Promise.all([
    engine.start(request),
    engine.start(request),
  ]);
  expect(duplicate.id).toBe(run.id);
  await expect(engine.start({ ...request, input: 9 })).rejects.toThrow(
    'reused',
  );
  const isolated = await engine.start({ ...request, owner: 'another-owner' });
  expect(isolated.id).not.toBe(run.id);
  expect(await engine.get('another-owner', run.id)).toBeNull();
  expect(await engine.tick('another-owner', run.id)).toBeNull();
  expectRows(await engine.history('another-owner', run.id)).toEqual([]);
  expectRows(await engine.handoffs('another-owner', run.id)).toEqual([]);
  expectRows(await engine.attempts('another-owner', run.id)).toEqual([]);
  expectRows(await engine.trace('another-owner', run.id)).toEqual([]);
  const withoutAgent = new PostgresWorkflowEngine(db().sql, contracts, {
    tasks: new Map(),
  });
  await expect(withoutAgent.tick(owner, run.id)).rejects.toThrow(
    'adapter unavailable',
  );
  expect(await engine.attempts(owner, run.id)).toHaveLength(0);
  await engine.tick(owner, run.id);
  expect(await engine.due(owner)).not.toContain(run.id);
  const resumed = new PostgresWorkflowEngine(db().sql, contracts, {
    tasks: new Map(),
    agent: adapter,
  });
  const drifted = new PostgresWorkflowEngine(
    db().sql,
    new WorkflowContracts().register('number@1', z.number().min(0)),
    { tasks: new Map(), agent: adapter },
  );
  await makeDue(run.id);
  expect(await resumed.due(owner)).toContain(run.id);
  await expect(drifted.tick(owner, run.id)).rejects.toThrow('contracts differ');
  await Promise.all([resumed.tick(owner, run.id), resumed.tick(owner, run.id)]);
  await resumed.tick(owner, run.id);
  expect(await resumed.get(owner, run.id)).toMatchObject({
    status: 'completed',
    handoff: 2,
  });
  const attempts = await resumed.attempts(owner, run.id);
  expectRows(attempts).toEqual([
    expect.objectContaining({
      number: 1,
      outcome: 'invalid_result',
      retryDelayMs: 60_000,
      totalTokens: 12,
      costUsd: null,
      costEstimated: null,
    }),
    expect.objectContaining({
      number: 2,
      outcome: 'completed',
      retryDelayMs: null,
      totalTokens: 7,
      costUsd: 0.375,
      costEstimated: true,
    }),
  ]);
  for (const attempt of attempts)
    expect(attempt.latencyMs).toBeGreaterThanOrEqual(0);
  const trace = await resumed.trace(owner, run.id);
  expect(trace.map(({ event, attempt }) => [event, attempt])).toEqual([
    ['started', null],
    ['claimed', 1],
    ['retry_scheduled', 1],
    ['claimed', 2],
    ['advanced', 2],
  ]);
  expect(
    trace.every(
      (event) =>
        Object.keys(event).sort().join() === 'at,attempt,event,node,sequence',
    ),
  ).toBe(true);
  expectRows(await resumed.handoffs(owner, run.id)).toEqual([
    {
      node: 'execute',
      phase: 'input',
      contract: 'number@1',
      data: 1,
      digest: workflowDigest(1),
    },
    {
      node: 'execute',
      phase: 'output',
      contract: 'number@1',
      data: 2,
      digest: workflowDigest(2),
    },
  ]);
  const data = { idempotencyKey: `${run.id}:execute` };
  expectRows(await resumed.evidence(owner, run.id)).toEqual([
    { node: 'execute', key: 'review', data, digest: workflowDigest(data) },
  ]);
  const analytics = await readWorkflowAnalytics(db().sql, owner, 1);
  expect(analytics.runs.map((r) => r.id)).toEqual([run.id]);
  expect(analytics.overview).toMatchObject({
    completed: 1,
    retries: 1,
    reportedPerCompletion: null,
    estimatedPerCompletion: 0.375,
  });
  expect(
    await readWorkflowAnalyticsTrace(db().sql, 'another-owner', run.id),
  ).toBeNull();
  const redacted = await readWorkflowAnalyticsTrace(db().sql, owner, run.id);
  expect(redacted?.attempts.map((a) => a.model)).toEqual([
    null,
    'provider/actual',
  ]);
  expect(JSON.stringify(redacted)).not.toContain('idempotencyKey');
  expect(JSON.stringify(redacted)).not.toContain('requestDigest');
  expect(JSON.stringify(redacted)).not.toContain('handoff');
  const events = await resumed.history(owner, run.id);
  expect(events.map((event) => event.event)).toEqual([
    'started',
    'claimed',
    'retry_scheduled',
    'claimed',
    'advanced',
  ]);
  expectRows(await resumed.history(owner, run.id, events[3]!.sequence)).toEqual(
    events.slice(4),
  );
});

test('fences stale results and records terminal attempt exhaustion', async () => {
  let release!: () => void;
  let entered!: () => void;
  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const adapter: WorkflowAdapter = async ({ attempt, recordUsage }) => {
    if (attempt === 2) throw new Error('do not persist raw exception');
    entered();
    await gate;
    recordUsage?.(usage(200, 3));
    return {
      route: 'ok',
      output: 2,
      evidence: [{ key: 'expired', data: true }],
    };
  };
  const engine = new PostgresWorkflowEngine(db().sql, contracts, {
    tasks: new Map(),
    agent: adapter,
  });
  await engine.publish(definition);
  const run = await engine.start({ ...retry, requestKey: 'fencing-test' });
  const first = engine.tick(owner, run.id);
  try {
    await ready;
    expectRows(await engine.attempts(owner, run.id)).toEqual([
      expect.objectContaining({
        latencyMs: null,
        outcome: null,
        totalTokens: null,
        costUsd: null,
      }),
    ]);
    await makeDue(run.id);
    await engine.tick(owner, run.id);
    await makeDue(run.id);
    expect(await engine.tick(owner, run.id)).toMatchObject({
      status: 'failed',
    });
  } finally {
    release();
    await first;
  }
  expectRows(await engine.evidence(owner, run.id)).toEqual([]);
  expectRows(await engine.attempts(owner, run.id)).toEqual([
    expect.objectContaining({
      outcome: 'lease_expired',
      totalTokens: null,
      costUsd: null,
    }),
    expect.objectContaining({
      outcome: 'adapter_failed',
      totalTokens: null,
      costUsd: null,
    }),
  ]);
});

const hash = 'a'.repeat(64);
const basic = {
  repository: 'example/repo',
  package: 'library',
  from: '1.0',
  to: '1.1',
  hooks: 'unchanged',
  license: 'allowed',
  registry: 'unchanged',
  sensitivity: 'ordinary',
  update: 'minor',
  advisory: 'none',
  evidence: {
    manifest: hash,
    lockfile: hash,
    provenance: hash,
    advisoryScan: hash,
    necessity: hash,
  },
  review: null,
  alternative: 'none',
};
const shadow = { owner, name: dependencyShadowWorkflow.name, version: 1 };
function shadowEngine() {
  return new PostgresWorkflowEngine(
    db().sql,
    dependencyShadowContracts(),
    dependencyShadowAdapters(),
  );
}

test.each([
  ['hooks', { hooks: 'new-or-changed' }],
  ['license', { license: 'changed-or-denied' }],
  ['registry', { registry: 'changed' }],
  ['sensitive-major', { sensitivity: 'sensitive', update: 'major' }],
  ['missing-evidence', { evidence: { ...basic.evidence, lockfile: null } }],
] as const)(
  'hard block %s takes precedence over advisory, and acknowledgment cannot authorize changes',
  async (requestKey, patch) => {
    const engine = shadowEngine();
    await engine.publish(dependencyShadowWorkflow);
    const { id } = await engine.start({
      ...shadow,
      requestKey,
      input: { ...basic, advisory: 'present', ...patch },
    });
    expect(await engine.tick(owner, id)).toMatchObject({
      node: 'human',
      status: 'human',
      due_at: null,
    });
    const answer = {
      owner,
      runId: id,
      node: 'human',
      actor: 'reviewer',
      requestKey: 'decision',
      output: { acknowledgment: 'recorded' },
    };
    await expect(engine.signal({ ...answer, owner: 'other' })).rejects.toThrow(
      'not found',
    );
    await expect(
      engine.signal({
        ...answer,
        output: { acknowledgment: 'recorded', approve: true },
      }),
    ).rejects.toThrow();
    const resumed = shadowEngine();
    expect(
      (await readWorkflowAnalyticsTrace(db().sql, owner, id))?.waits,
    ).toEqual([
      expect.objectContaining({
        node: 'human',
        signaledAt: null,
        waitMs: expect.any(Number),
      }),
    ]);
    await Promise.all([engine.signal(answer), resumed.signal(answer)]);
    const signaled = await readWorkflowAnalyticsTrace(db().sql, owner, id);
    expect(signaled?.waits).toEqual([
      expect.objectContaining({
        node: 'human',
        signaledAt: expect.any(String),
        waitMs: expect.any(Number),
      }),
    ]);
    expect(JSON.stringify(signaled)).not.toContain('reviewer');
    expect(JSON.stringify(signaled)).not.toContain('acknowledgment');
    await expect(
      resumed.signal({ ...answer, actor: 'different' }),
    ).rejects.toThrow('already resolved');
    await resumed.tick(owner, id);
    expect(await resumed.tick(owner, id)).toMatchObject({
      status: 'completed',
      handoff: { mode: 'shadow', disposition: 'human-only' },
    });
    await resumed.signal(answer);
    expect(
      (await resumed.history(owner, id)).filter(
        (a) => a.event === 'human_signal',
      ),
    ).toHaveLength(1);
    expect((await resumed.evidence(owner, id)).map((e) => e.key)).toEqual([
      'digest',
      'human-response',
      'janitor',
      'triage',
    ]);
  },
);

test.each([
  ['subtraction', 'veto'],
  ['stdlib', 'veto'],
  ['none', 'would-propose'],
] as const)(
  'advisory review leads to durable quarantine, then evaluates %s',
  async (alternative, disposition) => {
    const engine = shadowEngine();
    await engine.publish(dependencyShadowWorkflow);
    const { id } = await engine.start({
      ...shadow,
      requestKey: `quarantine-${alternative}`,
      input: {
        ...basic,
        advisory: 'present',
        review: { finding: 'cleared', report: hash },
        alternative,
      },
    });
    expect(await engine.tick(owner, id)).toMatchObject({
      node: 'security-review',
    });
    const now = Date.now();
    const waiting = await engine.tick(owner, id);
    expect(waiting).toMatchObject({ status: 'timer', node: 'quarantine' });
    expect(waiting!.due_at!.getTime() - now).toBeGreaterThanOrEqual(
      DEPENDENCY_QUARANTINE_MS - 500,
    );
    expect(waiting!.due_at!.getTime() - now).toBeLessThan(
      DEPENDENCY_QUARANTINE_MS + 5000,
    );
    const resumed = shadowEngine();
    expect(await resumed.tick(owner, id)).toEqual(waiting);
    await makeDue(id);
    for (let turn = 0; turn < 4; turn++) await resumed.tick(owner, id);
    expect(await resumed.get(owner, id)).toMatchObject({
      status: 'completed',
      handoff: { owner, mode: 'shadow', disposition },
    });
    expect(
      (await resumed.evidence(owner, id)).find((e) => e.key === 'review')?.data,
    ).toMatchObject({ mode: 'read-only' });
  },
);

test('unavailable advisory review fails closed to human', async () => {
  const engine = shadowEngine();
  await engine.publish(dependencyShadowWorkflow);
  const { id } = await engine.start({
    ...shadow,
    requestKey: 'advisory-unknown',
    input: { ...basic, advisory: 'present' },
  });
  await engine.tick(owner, id);
  expect(await engine.tick(owner, id)).toMatchObject({
    status: 'human',
    handoff: { reasons: ['missing-security-review'] },
  });
});

test('subscription attempts price individual requests without reporting a bill', async () => {
  const engine = new PostgresWorkflowEngine(db().sql, contracts, {
    tasks: new Map(),
    agent: ({ recordUsage }) => {
      for (let i = 0; i < 2; i++)
        recordUsage?.(usage(150000, 9, true), 'openai-codex/gpt-6-sol');
      return { route: 'ok', output: 2 };
    },
  });
  await engine.publish(definition);
  const account = 'subscription-owner';
  const run = await engine.start({
    ...retry,
    owner: account,
    requestKey: 'subscription',
  });
  await engine.tick(account, run.id);
  const report = await readWorkflowAnalytics(db().sql, account, 1);
  expect(report.overview.reported.value).toBeNull();
  expect(report.overview.estimated.value).toBeNull();
  expect(report.overview.equivalentPerCompletion).toBeCloseTo(0.6, 7);
  expect(report.attribution[0]?.equivalent.samples).toBe(1);
});
