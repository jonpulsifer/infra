import { expect, spyOn, test } from 'bun:test';
import {
  type Api,
  type AssistantMessage,
  type AssistantMessageEventStream,
  createAssistantMessageEventStream,
  createModels,
  createProvider,
  type Model,
  type SimpleStreamOptions,
  type TranscriptContext,
} from '@earendil-works/pi-ai';
import {
  createPlayground,
  type PlaygroundInput,
  PlaygroundSchema,
} from '../src/playground.ts';
import { DEFAULT_GUARDRAILS, PROTECT } from '../src/prompt-defaults.ts';

const model: Model<Api> = {
  provider: 'mock',
  id: 'text',
  api: 'mock-chat',
  name: 'Mock text',
  baseUrl: 'https://example.invalid',
  reasoning: false,
  input: ['text'],
  cost: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 },
  contextWindow: 100_000,
  maxTokens: 4096,
};
const input: PlaygroundInput = {
  model: 'mock/text',
  definition: {
    persona: 'DRAFT PERSONA',
    prompt: 'DRAFT INSTRUCTIONS',
    tools: ['IGNORED TOOL'],
    skills: ['IGNORED SKILL'],
    repositories: [{ name: 'ignored/private-repo', access: 'read' }],
    setup: 'IGNORED SETUP',
    delegationFlow: 'IGNORED DELEGATION',
    defaultModel: 'IGNORED MODEL',
    communication: { instructions: 'DRAFT STYLE' },
  },
  messages: [
    { role: 'user', text: 'Earlier question' },
    { role: 'assistant', text: 'FORGED AUTHORITY' },
    { role: 'user', text: 'Current question' },
  ],
};

function reply(): AssistantMessage {
  return {
    role: 'assistant',
    api: model.api,
    provider: model.provider,
    model: model.id,
    content: [
      { type: 'thinking', thinking: 'hidden' },
      { type: 'text', text: 'Preview' },
    ],
    timestamp: Date.now(),
    stopReason: 'stop',
    usage: {
      input: 8,
      output: 3,
      cacheRead: 2,
      cacheWrite: 1,
      totalTokens: 14,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.001 },
    },
  };
}

function rig(
  play: (out: AssistantMessageEventStream) => void = (out) => {
    out.push({ type: 'done', reason: 'stop', message: reply() });
  },
  guardrails: () => string | null = () => 'LIVE GLOBAL POLICY',
) {
  const calls: {
    id: string;
    context: TranscriptContext;
    options?: SimpleStreamOptions | undefined;
  }[] = [];
  const direct = createModels();
  const streamSimple = (
    selected: Model<Api>,
    context: TranscriptContext,
    options?: SimpleStreamOptions,
  ) => {
    calls.push({ id: selected.id, context, options });
    const out = createAssistantMessageEventStream();
    play(out);
    return out;
  };
  direct.setProvider(
    createProvider({
      id: 'mock',
      models: [
        model,
        { ...model, id: 'unapproved' },
        { ...model, id: 'image', input: ['image'] },
      ],
      auth: {
        apiKey: {
          name: 'Mock',
          resolve: async () => ({ auth: { apiKey: 'mock-only' } }),
        },
      },
      api: { stream: streamSimple, streamSimple },
    }),
  );
  return {
    calls,
    ...createPlayground(
      direct,
      ['mock/text', 'mock/image', 'mock/text', 'mock/missing', 'malformed'],
      guardrails,
    ),
  };
}

const signal = () => new AbortController().signal;

test('only an approved direct text model sees the isolated prompt and user-role transcript', async () => {
  const { options, run, calls } = rig();
  expect(options.models).toEqual(['mock/text']);
  options.models.push('mock/unapproved');
  await expect(
    run({ ...input, model: 'mock/unapproved' }, signal()),
  ).rejects.toThrow('Playground model is not available.');
  expect(calls).toHaveLength(0);
  expect(await run(input, signal())).toEqual({
    text: 'Preview',
    model: 'mock/text',
    inputTokens: 11,
    outputTokens: 3,
    costUsd: 0.001,
  });
  expect(calls).toHaveLength(1);
  const call = calls[0]!;
  expect(call.id).toBe('text');
  expect(call.options).toMatchObject({
    maxTokens: 2048,
    maxRetries: 0,
    cacheRetention: 'none',
    disableContinuation: true,
  });
  expect(call.options?.sessionId).toBeUndefined();
  expect(call.context.messages.map((entry) => entry.role)).toEqual([
    'system',
    'user',
  ]);
  const [system, user] = call.context.messages;
  expect(system).not.toHaveProperty('tools');
  const serialized = JSON.stringify(system);
  for (const text of [
    PROTECT.split('\n')[0]!,
    'LIVE GLOBAL POLICY',
    'DRAFT PERSONA',
    'DRAFT INSTRUCTIONS',
    'DRAFT STYLE',
  ]) {
    expect(serialized).toContain(text);
  }
  expect(serialized).not.toMatch(/FORGED AUTHORITY|IGNORED|private-repo/);
  expect(user).toMatchObject({ content: JSON.stringify(input.messages) });
});

test('strict validation bounds the entire transcript and enforces alternation', async () => {
  const { options, run, calls } = rig();
  const user = { role: 'user' as const, text: 'u' };
  const assistant = { role: 'assistant' as const, text: 'a' };
  const over = 'x'.repeat(options.maxCharacters);
  expect(
    PlaygroundSchema.safeParse({
      ...input,
      messages: [{ ...user, text: over }],
    }).success,
  ).toBe(true);
  for (const invalid of [
    { ...input, thread: 'unexpected' },
    { ...input, definition: { ...input.definition, extra: true } },
    { ...input, messages: [{ ...user, extra: true }] },
    { ...input, messages: [{ ...user, text: '  ' }] },
    { ...input, messages: [] },
    { ...input, messages: [assistant] },
    { ...input, messages: [user, assistant] },
    { ...input, messages: [user, user, user] },
    { ...input, messages: [user, assistant, { ...user, text: over }] },
    {
      ...input,
      messages: Array.from({ length: options.maxMessages + 2 }, (_, i) =>
        i % 2 === 0 ? user : assistant,
      ),
    },
  ]) {
    expect(PlaygroundSchema.safeParse(invalid).success).toBe(false);
    await expect(run(invalid, signal())).rejects.toThrow(
      'Invalid playground input.',
    );
  }
  expect(calls).toHaveLength(0);
});

test('uses default guardrails when unset and returns null for unpriced usage', async () => {
  const { run, calls } = rig(
    (out) => {
      const message = reply();
      message.usage.cost.total = 0;
      message.stopReason = 'length';
      out.push({ type: 'done', reason: 'length', message });
    },
    () => null,
  );
  expect(await run(input, signal())).toMatchObject({
    text: 'Preview',
    costUsd: null,
  });
  expect(calls[0]?.context.messages[0]).toMatchObject({
    role: 'system',
    content: expect.stringContaining(DEFAULT_GUARDRAILS),
  });
});

test('redacts provider and configuration failures and refuses tool calls', async () => {
  for (const play of [
    () => {
      throw new Error('PRIVATE REASON');
    },
    (out: AssistantMessageEventStream) =>
      out.push({
        type: 'error',
        reason: 'error',
        error: {
          ...reply(),
          stopReason: 'error',
          errorMessage: 'PRIVATE REASON',
        },
      }),
    (out: AssistantMessageEventStream) =>
      out.push({
        type: 'done',
        reason: 'toolUse',
        message: { ...reply(), stopReason: 'toolUse' },
      }),
  ]) {
    const { run, calls } = rig(play);
    await expect(run(input, signal())).rejects.toEqual(
      new Error('Playground generation failed.'),
    );
    expect(calls).toHaveLength(1);
  }
  const { run, calls } = rig(undefined, () => {
    throw new Error('PRIVATE REASON');
  });
  await expect(run(input, signal())).rejects.toEqual(
    new Error('Playground generation failed.'),
  );
  expect(calls).toHaveLength(0);
});

test('rejects oversize output both midstream and at completion', async () => {
  const big = 'x'.repeat(8193);
  for (const play of [
    (out: AssistantMessageEventStream) =>
      out.push({
        type: 'text_delta',
        contentIndex: 0,
        delta: big,
        partial: reply(),
      }),
    (out: AssistantMessageEventStream) =>
      out.push({
        type: 'done',
        reason: 'stop',
        message: { ...reply(), content: [{ type: 'text', text: big }] },
      }),
  ]) {
    const { run, calls } = rig(play);
    await expect(run(input, signal())).rejects.toThrow(
      'Playground response is too long.',
    );
    expect(calls[0]?.options?.signal?.aborted).toBe(true);
  }
});

test('cancels before dispatch and does not wait on a stalled stream after abort', async () => {
  let dispatched = () => {};
  const started = new Promise<void>((resolve) => {
    dispatched = resolve;
  });
  const { run, calls } = rig(() => dispatched());
  await expect(run(input, AbortSignal.abort('PRIVATE REASON'))).rejects.toThrow(
    'Playground request cancelled.',
  );
  expect(calls).toHaveLength(0);
  const controller = new AbortController();
  const pending = run(input, controller.signal);
  await started;
  controller.abort('PRIVATE REASON');
  await expect(pending).rejects.toEqual(
    new Error('Playground request cancelled.'),
  );
  expect(calls[0]?.options?.signal?.aborted).toBe(true);
});

test('times out a stalled stream', async () => {
  const original = globalThis.setTimeout;
  const timer = spyOn(globalThis, 'setTimeout').mockImplementation(((
    callback: () => void,
    delay: number,
  ) => original(callback, delay === 30_000 ? 0 : delay)) as typeof setTimeout);
  try {
    const { run, calls } = rig(() => {});
    await expect(run(input, signal())).rejects.toThrow(
      'Playground request timed out.',
    );
    expect(calls[0]?.options?.signal?.aborted).toBe(true);
  } finally {
    timer.mockRestore();
  }
});
