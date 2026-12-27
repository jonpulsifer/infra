import { expect, test } from 'bun:test';
import { InMemoryCredentialStore } from '@earendil-works/pi-ai';
import { apertureProvider } from '../src/aperture.ts';
import {
  createModelSetup,
  defaultProviders,
  pickerModels,
  profileModel,
  refreshAperture,
  webModelCatalog,
} from '../src/model.ts';
import { RecordingLog } from './support.ts';

test('Aperture Luna streams tool calls anonymously outside the subscription router', async () => {
  const setup = createModelSetup({
    spec: 'openai-codex/gpt-6-luna',
    thinking: 'medium',
    fallbackSpec: 'aperture/gpt-6-luna',
    credentials: new InMemoryCredentialStore(),
    log: new RecordingLog(),
  });
  const spec = 'aperture/gpt-6-luna';
  expect(
    pickerModels(setup)
      .filter((s) => s.endsWith('/gpt-6-luna'))
      .sort(),
  ).toEqual([spec, 'openai-codex/gpt-6-luna']);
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

test('Aperture refresh lists only versioned Responses tiers and retains last good catalog', async () => {
  const rates = {
    input: '0.000002',
    output: '0.00001',
    input_cache_read: '0.0000005',
    input_cache_write: '0',
  };
  const row = {
    id: 'gpt-6.1-terra',
    supported_endpoints: ['/v1/responses'],
    context_window_tokens: 500000,
    max_output_tokens: 32768,
    pricing: {
      ...rates,
      tiers: [{ ...rates, above_input_tokens: 120000, input: '0.000004' }],
    },
  };
  let data: unknown[] = [
    row,
    row,
    { ...row, id: 'gpt-6.2-sol', pricing: { ...rates, input: '-3' } },
    { ...row, id: 'gpt-7-luna', supported_endpoints: [] },
    { ...row, id: 'gpt-7-astra' },
    { ...row, id: 'gpt-7-sol-preview' },
    null,
  ];
  let credentials: RequestCredentials | undefined;
  const requests: Request[] = [];
  const send: typeof fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      credentials = init?.credentials;
      requests.push(new Request(input, init));
      return Response.json({ data });
    },
    { preconnect: fetch.preconnect },
  );
  const setup = createModelSetup({
    spec: 'aperture/gpt-6-luna',
    thinking: 'medium',
    providers: [apertureProvider(send)],
    credentials: new InMemoryCredentialStore(),
    log: new RecordingLog(),
  });
  const catalog = webModelCatalog(setup, null, 'aperture/gpt-6-luna');
  const { pickerWebModels, capabilities } = catalog;
  const refresh = () => refreshAperture(setup, new AbortController().signal);
  expect(await refresh()).toBe(true);
  expect(requests[0]?.url).toBe(
    'http://crew-aperture.tailscale.svc.cluster.local/v1/models',
  );
  catalog.sync();
  expect(pickerWebModels).toContain('aperture/gpt-6.1-terra');
  expect(capabilities.modelEfforts['aperture/gpt-6.1-terra']).toContain('high');
  expect(requests[0]?.redirect).toBe('error');
  expect(credentials).toBe('omit');
  expect([...(requests[0]?.headers.keys() ?? [])]).toEqual([]);
  expect(pickerModels(setup).sort()).toEqual([
    'aperture/gpt-6-luna',
    'aperture/gpt-6.1-terra',
    'aperture/gpt-6.2-sol',
  ]);
  expect(setup.direct.getModel('aperture', row.id)).toMatchObject({
    contextWindow: 272000,
    maxTokens: 32768,
    cost: {
      input: 2,
      output: 10,
      cacheRead: 0.5,
      cacheWrite: 0,
      tiers: [
        {
          inputTokensAbove: 120000,
          input: 4,
          output: 10,
          cacheRead: 0.5,
          cacheWrite: 0,
        },
      ],
    },
  });
  expect(setup.direct.getModel('aperture', 'gpt-6.2-sol')?.cost.input).toBe(0);
  const model = profileModel(
    setup,
    'test',
    'aperture/gpt-6.1-terra',
    'medium',
  ).model;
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
      model,
      { messages: [{ role: 'user', content: 'hello', timestamp: 1 }] },
      { fetch: transport },
    )
    .result();
  expect(result.stopReason).toBe('stop');
  expect(await requests[1]?.json()).toMatchObject({ model: 'gpt-6.1-terra' });
  data = [];
  expect(await refresh()).toBe(false);
  expect(pickerModels(setup)).toContain('aperture/gpt-6.1-terra');
  data = [{ ...row, id: 'gpt-7-luna' }];
  expect(await refresh()).toBe(true);
  catalog.sync();
  expect(pickerWebModels).not.toContain('aperture/gpt-6.1-terra');
  expect(capabilities.modelEfforts['aperture/gpt-6.1-terra']).toBeUndefined();
  expect(pickerModels(setup).sort()).toEqual([
    'aperture/gpt-6-luna',
    'aperture/gpt-7-luna',
  ]);
});

test('direct and fallback Aperture streams preserve token usage and cost estimates', async () => {
  const catalog = Object.assign(
    async () =>
      Response.json({
        data: [
          {
            id: 'gpt-6-luna',
            supported_endpoints: ['/v1/responses'],
            pricing: {
              input: '0.000001',
              output: '0.000002',
              input_cache_read: '0',
              input_cache_write: '0',
            },
          },
        ],
      }),
    { preconnect: fetch.preconnect },
  );
  const setup = createModelSetup({
    spec: 'openai-codex/gpt-6.2-sol',
    thinking: 'medium',
    fallbackSpec: 'aperture/gpt-6-luna',
    credentials: new InMemoryCredentialStore(),
    log: new RecordingLog(),
    providers: defaultProviders().map((p) =>
      p.id === 'aperture' ? apertureProvider(catalog) : p,
    ),
  });
  expect(await refreshAperture(setup, new AbortController().signal)).toBeTrue();
  const transport = Object.assign(
    async () =>
      new Response(
        'data: {"type":"response.completed","response":{"status":"completed","output":[],"usage":{"input_tokens":100,"output_tokens":50,"total_tokens":150}}}\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      ),
    { preconnect: fetch.preconnect },
  );
  const direct = setup.direct.getModel('aperture', 'gpt-6-luna')!;
  for (const model of [direct, setup.model]) {
    const result = await setup.models
      .streamSimple(
        model,
        { messages: [{ role: 'user', content: 'hello', timestamp: 1 }] },
        { fetch: transport },
      )
      .result();
    expect(result.provider).toBe('aperture');
    expect(result.stopReason).toBe('stop');
    expect(result.usage.totalTokens).toBe(150);
    expect(result.usage.cost.total).toBeCloseTo(0.0002, 8);
  }
  expect(setup.router?.status().requests.fallback).toBe(1);
});
