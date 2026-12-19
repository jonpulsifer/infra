import { expect, test } from 'bun:test';
import { InMemoryCredentialStore } from '@earendil-works/pi-ai';
import { createModelSetup, pickerModels, profileModel } from '../src/model.ts';
import { RecordingLog } from './support.ts';

test('Aperture Luna streams tool calls anonymously outside the subscription router', async () => {
  const setup = createModelSetup({
    spec: 'openai-codex/gpt-6-luna',
    thinking: 'medium',
    fallbackSpec: 'opencode-go/gpt-6-luna',
    keyFile: '/missing',
    credentials: new InMemoryCredentialStore(),
    log: new RecordingLog(),
  });
  const spec = 'aperture/gpt-6-luna';
  expect(
    pickerModels(setup)
      .filter((s) => s.endsWith('/gpt-6-luna'))
      .sort(),
  ).toEqual([spec, 'openai-codex/gpt-6-luna', 'opencode-go/gpt-6-luna']);
  expect(setup.direct.getModels('aperture').map((m) => m.id)).toEqual([
    'gpt-6-luna',
  ]);
  const { model } = profileModel(setup, 'test', spec, 'medium');
  const requests: Request[] = [];
  const item = {
    type: 'function_call',
    id: 'fc_1',
    call_id: 'call_1',
    name: 'lookup',
    arguments: '{}',
  };
  const events = [
    { type: 'response.created', response: { id: 'resp_1' } },
    { type: 'response.output_item.added', item },
    { type: 'response.output_item.done', item },
    {
      type: 'response.completed',
      response: { status: 'completed', output: [item] },
    },
  ];
  const transport: typeof fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      requests.push(new Request(input, init));
      return new Response(
        events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
    { preconnect: fetch.preconnect },
  );
  const result = await setup.models
    .streamSimple(
      model,
      { messages: [{ role: 'user', content: 'lookup', timestamp: 1 }] },
      {
        fetch: transport,
        apiKey: 'test-only',
        headers: {
          Authorization: 'test-only',
          Cookie: 'test-only',
          'X-Api-Key': 'test-only',
        },
      },
    )
    .result();
  expect(requests).toHaveLength(1);
  const [request] = requests;
  if (!request) throw new Error('No request');
  expect(request.url).toBe(
    'http://crew-aperture.tailscale.svc.cluster.local/v1/responses',
  );
  expect([...request.headers.keys()].sort()).toEqual([
    'accept',
    'content-type',
  ]);
  expect(await request.json()).toMatchObject({
    model: 'gpt-6-luna',
    stream: true,
    store: false,
  });
  expect(result.provider).toBe('aperture');
  expect(result.stopReason).toBe('toolUse');
  expect(result.content).toContainEqual(
    expect.objectContaining({ type: 'toolCall', name: 'lookup' }),
  );
});

test('Sol without subscription credentials falls back to Aperture Luna', async () => {
  const setup = createModelSetup({
    spec: 'openai-codex/gpt-6.2-sol',
    thinking: 'medium',
    fallbackSpec: 'aperture/gpt-6-luna',
    keyFile: '/missing',
    credentials: new InMemoryCredentialStore(),
    log: new RecordingLog(),
  });
  const requests: Request[] = [];
  const transport: typeof fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      requests.push(new Request(input, init));
      return new Response(
        'data: {"type":"response.completed","response":{"status":"completed","output":[]}}\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
    { preconnect: fetch.preconnect },
  );
  const result = await setup.models
    .streamSimple(
      setup.model,
      { messages: [{ role: 'user', content: 'hello', timestamp: 1 }] },
      { fetch: transport },
    )
    .result();
  expect(requests).toHaveLength(1);
  expect(requests[0]?.headers.has('authorization')).toBe(false);
  expect(result.provider).toBe('aperture');
  expect(result.model).toBe('gpt-6-luna');
  expect(result.stopReason).toBe('stop');
  expect(setup.router?.status().requests.fallback).toBe(1);
});

test('large Sol turns and compaction requests fail explicitly before reaching Luna', async () => {
  const setup = createModelSetup({
    spec: 'openai-codex/gpt-6.2-sol',
    thinking: 'medium',
    fallbackSpec: 'aperture/gpt-6-luna',
    keyFile: '/missing',
    credentials: new InMemoryCredentialStore(),
    log: new RecordingLog(),
  });
  expect(setup.model.contextWindow).toBe(500_000);
  let calls = 0;
  const transport: typeof fetch = Object.assign(
    async () => {
      calls++;
      throw new Error('unexpected transport');
    },
    { preconnect: fetch.preconnect },
  );
  const content = 'word '.repeat(210_000);
  const turn = await setup.models
    .streamSimple(
      setup.model,
      {
        messages: [{ role: 'user', content, timestamp: 1 }],
      },
      { fetch: transport },
    )
    .result();
  const compact = await setup.models.completeSimple(
    setup.model,
    {
      systemPrompt: content,
      messages: [{ role: 'user', content: 'summarize', timestamp: 1 }],
    },
    { fetch: transport, sessionId: 'test:compact:1' },
  );
  const measured = await setup.models.completeSimple(
    setup.model,
    {
      messages: [
        {
          ...turn,
          provider: setup.model.provider,
          model: setup.model.id,
          stopReason: 'stop',
          content: [{ type: 'text', text: 'ok' }],
          usage: { ...turn.usage, totalTokens: 260_000 },
        },
      ],
    },
    { fetch: transport },
  );
  for (const result of [turn, compact, measured]) {
    expect(result.stopReason).toBe('error');
    expect(result.errorMessage).toContain('too large for the fallback');
    expect(result.errorMessage).toContain('272000');
  }
  expect(calls).toBe(0);
  expect(setup.router?.status().requests.fallback).toBe(0);
});
