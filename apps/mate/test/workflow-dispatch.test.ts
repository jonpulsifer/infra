import { expect, mock, test } from 'bun:test';
import type { Api, Model, Models } from '@earendil-works/pi-ai';
import { workflowConsoleRoute } from '../src/automation-console-rest.ts';
import { PROMPT_TIERS } from '../src/prompt-compiler.ts';
import { defineWorkflow } from '../src/workflow.ts';
import {
  canDispatchWorkflow,
  scopedWorkflowAgent,
  workflowDispatchAdapters,
} from '../src/workflow-dispatch.ts';

const digest = 'a'.repeat(64);
const node = {
  id: 'entry',
  kind: 'agent',
  handler: 'summarize-handoff@1',
  input: 'workflow-text@1',
  output: 'workflow-text@1',
  attempts: 1,
  retryMs: 1,
  leaseMs: 1000,
  edges: [{ route: 'done', to: null }],
};
const definition = defineWorkflow({
  format: 1,
  name: 'summarize',
  version: 1,
  entry: 'entry',
  nodes: [node],
});

test('approved digest and exact handler are both required; model receives only workflow handoff and no tools', async () => {
  const completeSimple = mock(
    async (..._args: Parameters<Models['completeSimple']>) =>
      ({
        stopReason: 'stop',
        content: [
          { type: 'text', text: '{"route":"done","output":{"text":"short"}}' },
        ],
      }) as Awaited<ReturnType<Models['completeSimple']>>,
  );
  const policy = scopedWorkflowAgent(
    { completeSimple },
    {} as Model<Api>,
    digest,
  );
  const invocation = {
    owner: 'private-owner',
    runId: 'private-run',
    node: 'entry',
    handler: node.handler,
    attempt: 1,
    idempotencyKey: 'private-key',
    input: { text: 'workflow memory' },
    inputSchema: {},
    outputSchema: {},
    routes: ['done'],
    signal: new AbortController().signal,
  };
  expect(canDispatchWorkflow(definition, digest)).toBe(false);
  expect(canDispatchWorkflow(definition, 'b'.repeat(64), policy)).toBe(false);
  expect(canDispatchWorkflow(definition, digest, policy)).toBe(true);
  expect(() =>
    workflowDispatchAdapters('b'.repeat(64), policy).agent!(invocation),
  ).toThrow();
  expect(() =>
    workflowDispatchAdapters(digest, policy).agent!({
      ...invocation,
      handler: 'unknown@1',
    }),
  ).toThrow();
  expect(completeSimple).not.toHaveBeenCalled();
  expect(
    await workflowDispatchAdapters(digest, policy).agent!(invocation),
  ).toEqual({ route: 'done', output: { text: 'short' } });
  const [, context, options] = completeSimple.mock.calls[0]!;
  expect(context.tools).toEqual([]);
  expect(Array.from(context.systemPrompt?.match(/^# .*$/gm) ?? [])).toEqual(
    PROMPT_TIERS.map((tier) => `# ${tier}`),
  );
  expect(context.messages).toHaveLength(1);
  expect(context.messages[0]).toMatchObject({
    content: '{"text":"workflow memory"}',
  });
  expect(options).not.toHaveProperty('sessionId');
  expect(options).not.toHaveProperty('apiKey');
});

test('run REST never delegates for member view or invalid typed envelope', async () => {
  const run = mock(async () => ({}));
  const service = { run } as unknown as NonNullable<
    Parameters<typeof workflowConsoleRoute>[5]
  >;
  const path = '/api/admin/workflows/runs';
  const request = (body: unknown, headers?: HeadersInit) =>
    new Request(`http://localhost${path}`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers,
    });
  const body = {
    name: 'example',
    version: 1,
    input: { text: 'hello' },
    requestKey: crypto.randomUUID(),
  };
  expect(
    (
      await workflowConsoleRoute(
        request(body),
        path,
        'member',
        false,
        false,
        service,
      )
    ).status,
  ).toBe(403);
  expect(
    (
      await workflowConsoleRoute(
        request(body, { 'x-mate-member-view': '1' }),
        path,
        'admin',
        true,
        false,
        service,
      )
    ).status,
  ).toBe(403);
  expect(
    (
      await workflowConsoleRoute(
        request({ ...body, version: '1' }),
        path,
        'admin',
        true,
        false,
        service,
      )
    ).status,
  ).toBe(400);
  expect(run).not.toHaveBeenCalled();
  expect(
    (
      await workflowConsoleRoute(
        request(body),
        path,
        'admin',
        true,
        false,
        service,
      )
    ).status,
  ).toBe(202);
  expect(run).toHaveBeenCalledWith(
    'admin',
    'example',
    1,
    body.input,
    body.requestKey,
  );
});
