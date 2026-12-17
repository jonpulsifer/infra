import { expect, test } from 'bun:test';
import { PostgresAutomationConsole } from '../src/automation-console.ts';
import { silentLog } from '../src/log.ts';
import { withDatabase } from './db.ts';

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
  expect((await service.catalogue('admin')).runs).toEqual([]);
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
    summarize: async () => {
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
