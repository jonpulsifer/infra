import { expect, test } from 'bun:test';
import type { Api, Model, Models } from '@earendil-works/pi-ai';
import { PostgresAutomationConsole } from '../src/automation-console.ts';
import { silentLog } from '../src/log.ts';
import { PostgresScopedMemory } from '../src/scoped-memory.ts';
import { scopedWorkflowAgent } from '../src/workflow-dispatch.ts';
import { expectRows, withDatabase } from './db.ts';

const database = withDatabase();
const yaml = `format: 1
name: example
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
const setup = () =>
  new PostgresAutomationConsole(
    database().sql,
    () => true,
    null,
    (owner) => owner === 'admin',
    silentLog,
  );

test('queues only explicit authorized typed runs and dispatches after restart', async () => {
  const service = setup();
  const key = crypto.randomUUID();
  await service.publish(yaml);
  expectRows((await service.catalogue('admin')).runs).toEqual([]);
  await expect(
    service.run('member', 'example', 1, { text: 'hello' }, key),
  ).rejects.toMatchObject({ status: 403 });
  await expect(
    service.run('admin', 'example', 2, { text: 'hello' }, key),
  ).rejects.toMatchObject({ status: 404 });
  await expect(
    service.run('admin', 'example', 1, { text: 42 }, key),
  ).rejects.toMatchObject({ status: 422 });
  await service.publish(
    yaml
      .replace('version: 1', 'version: 2')
      .replace('copy-handoff@1', 'unknown@1'),
  );
  await expect(
    service.run('admin', 'example', 2, { text: 'hello' }, key),
  ).rejects.toMatchObject({ status: 422 });
  await service.publish(
    yaml
      .replace('version: 1', 'version: 3')
      .replace('kind: task', 'kind: agent')
      .replace('copy-handoff@1', 'summarize-handoff@1'),
  );
  await expect(
    service.run('admin', 'example', 3, { text: 'hello' }, key),
  ).rejects.toMatchObject({ status: 422 });
  const run = await service.run('admin', 'example', 1, { text: 'hello' }, key);
  expect(run.status).toBe('ready');
  expect(
    await service.run('admin', 'example', 1, { text: 'hello' }, key),
  ).toEqual(run);
  await expect(
    service.run('admin', 'example', 1, { text: 'different' }, key),
  ).rejects.toMatchObject({ status: 409 });
  await service.stop();
  const resumed = setup();
  resumed.start();
  try {
    const deadline = Date.now() + 5_000;
    while (
      Date.now() < deadline &&
      (await resumed.detail('admin', run.id))?.run.status !== 'completed'
    )
      await Bun.sleep(30);
    expect(await resumed.detail('admin', run.id)).toMatchObject({
      run: { status: 'completed', handoff: { text: 'hello' } },
    });
    expect(await resumed.detail('member', run.id)).toBeNull();
  } finally {
    await resumed.stop();
  }
});

test('an approved agent queues, but restart without approval fails without calling the model', async () => {
  let calls = 0;
  const policy = {
    authorize: () => true,
    invoke: async () => {
      calls++;
      return { route: 'done', output: { text: 'model output' } };
    },
  };
  const service = new PostgresAutomationConsole(
    database().sql,
    () => true,
    null,
    (owner) => owner === 'admin',
    silentLog,
    policy,
  );
  const agent = yaml
    .replace('name: example', 'name: approved-agent')
    .replace('kind: task', 'kind: agent')
    .replace('copy-handoff@1', 'summarize-handoff@1');
  await service.publish(agent);
  const run = await service.run(
    'admin',
    'approved-agent',
    1,
    { text: 'hello' },
    crypto.randomUUID(),
  );
  await service.stop();
  const resumed = setup();
  resumed.start();
  try {
    const deadline = Date.now() + 5000;
    while (
      Date.now() < deadline &&
      (await resumed.detail('admin', run.id))?.run.status !== 'failed'
    )
      await Bun.sleep(30);
    const detail = await resumed.detail('admin', run.id);
    expect(detail?.run.status).toBe('failed');
    expect(detail?.attempts.map(({ outcome }) => outcome)).toEqual([
      'adapter_failed',
    ]);
    expect(calls).toBe(0);
  } finally {
    await resumed.stop();
  }
});

test('generic human waits accept a typed idempotent response only from the owner', async () => {
  const service = setup();
  await service.publish(
    yaml
      .replace('name: example', 'name: human-example')
      .replace('kind: task', 'kind: human')
      .replace(/ {4}(handler|attempts|retryMs|leaseMs): .*\n/g, ''),
  );
  const run = await service.run(
    'admin',
    'human-example',
    1,
    { text: 'original' },
    crypto.randomUUID(),
  );
  expect(run.status).toBe('human');
  expect((await service.detail('admin', run.id))?.humanSignal?.node).toBe(
    'start',
  );
  const key = crypto.randomUUID();
  await expect(
    service.signal('member', run.id, 'start', { text: 'reviewed' }, key),
  ).rejects.toMatchObject({ status: 403 });
  await expect(
    service.signal('admin', run.id, 'start', {}, key),
  ).rejects.toMatchObject({ status: 422 });
  await service.signal('admin', run.id, 'start', { text: 'reviewed' }, key);
  await service.signal('admin', run.id, 'start', { text: 'reviewed' }, key);
  expect((await service.detail('admin', run.id))?.run).toMatchObject({
    status: 'completed',
    handoff: { text: 'reviewed' },
  });
  await service.stop();
});

test('worker loads memory by the pinned workflow name and chains registered typed handlers', async () => {
  const flow = `format: 1
name: action-list
version: 1
entry: extract
nodes:
  - id: extract
    kind: agent
    handler: extract-action-items@1
    input: workflow-text@1
    output: workflow-items@1
    attempts: 1
    retryMs: 1
    leaseMs: 1000
    edges:
      - route: done
        to: format
  - id: format
    kind: task
    handler: format-items@1
    input: workflow-items@1
    output: workflow-text@1
    attempts: 1
    retryMs: 1
    leaseMs: 1000
    edges:
      - route: done
        to: null
`;
  const publisher = setup();
  await publisher.publish(flow);
  const { digest } = (await publisher.export('action-list', 1))!;
  await publisher.stop();
  const { sql } = database();
  const memory = new PostgresScopedMemory(sql);
  await memory.write(
    { scope: 'workflow', id: 'action-list' },
    'Workflow context',
  );
  await memory.write(
    { scope: 'agent', id: 'action-list' },
    'Agent private context',
  );
  await memory.write({ scope: 'user', id: 'admin' }, 'User private context');
  const contexts: Parameters<Models['completeSimple']>[1][] = [];
  const completeSimple: Models['completeSimple'] = async (_model, context) => {
    contexts.push(context);
    return {
      stopReason: 'stop',
      usage: {
        input: 12,
        output: 3,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 15,
        cost: {
          input: 0.01,
          output: 0.005,
          cacheRead: 0,
          cacheWrite: 0,
          total: 0.015,
          totalFromProvider: true,
        },
      },
      content: [
        {
          type: 'text',
          text: '{"route":"done","output":{"items":["Check the handoff"]}}',
        },
      ],
    } as Awaited<ReturnType<Models['completeSimple']>>;
  };
  const service = new PostgresAutomationConsole(
    sql,
    () => true,
    null,
    (owner) => owner === 'admin',
    silentLog,
    scopedWorkflowAgent({ completeSimple }, {} as Model<Api>, digest, memory),
  );
  const run = await service.run(
    'admin',
    'action-list',
    1,
    { text: 'Check the handoff' },
    crypto.randomUUID(),
  );
  expect(contexts).toEqual([]);
  service.start();
  try {
    const deadline = Date.now() + 5_000;
    while (
      Date.now() < deadline &&
      (await service.detail('admin', run.id))?.run.status !== 'completed'
    )
      await Bun.sleep(30);
    const completed = await service.detail('admin', run.id);
    expect(completed).toMatchObject({
      run: { status: 'completed', handoff: { text: '1. Check the handoff' } },
    });
    expectRows(completed?.attempts).toEqual([
      expect.objectContaining({
        node: 'extract',
        totalTokens: 15,
        costUsd: 0.015,
        costEstimated: false,
      }),
      expect.objectContaining({
        node: 'format',
        totalTokens: null,
        costUsd: null,
      }),
    ]);
    expect(contexts).toHaveLength(1);
    expect(contexts[0]?.messages).toMatchObject([
      {
        content:
          '{"text":"Check the handoff","workflowMemory":"Workflow context"}',
      },
    ]);
  } finally {
    await service.stop();
  }
});

test('registered starters validate without granting agent execution', async () => {
  const service = setup();
  try {
    const { starters } = await service.catalogue('admin');
    expect(starters.map((s) => s.handler)).toContain('extract-action-items@1');
    for (const starter of starters) {
      const validated = service.validate(starter.yaml);
      expect(validated.name).toBe(starter.handler.split('@')[0]!);
      expect(starter.yaml).not.toContain('systemPrompt');
    }
  } finally {
    await service.stop();
  }
});

test('a queued task loses execution authority when the superadmin grant is removed', async () => {
  let authorized = true;
  const service = new PostgresAutomationConsole(
    database().sql,
    () => true,
    null,
    () => authorized,
    silentLog,
  );
  try {
    await service.publish(yaml);
    const run = await service.run(
      'admin',
      'example',
      1,
      { text: 'no execution' },
      crypto.randomUUID(),
    );
    authorized = false;
    service.start();
    const deadline = Date.now() + 4000;
    while (
      Date.now() < deadline &&
      (await service.detail('admin', run.id))?.run.status === 'ready'
    )
      await Bun.sleep(25);
    const detail = await service.detail('admin', run.id);
    expect(detail?.run.status).toBe('failed');
    expect(detail?.attempts).toHaveLength(0);
    expect(detail?.trace.map((e) => e.event)).toEqual([
      'started',
      'access_revoked',
    ]);
  } finally {
    await service.stop();
  }
});
