import { expect, test } from 'bun:test';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import {
  CustomConnections,
  McpConnectionsSchema,
  NewConnection,
  UpdateConnection,
} from '../src/mcp-connections.ts';
import { relay } from '../src/mcp-relay.ts';
import { DEFAULT_SHAPE } from '../src/sandbox-shape.ts';
import {
  DEFAULT_LIMIT_SETTINGS,
  MemorySettingsStore,
  RuntimeSettings,
} from '../src/settings.ts';
import { eventually } from './crew-support.ts';
import { FakeMcp } from './fake-mcp.ts';
import { RecordingLog } from './support.ts';

const custom = {
  slug: 'sea',
  label: 'Tides',
  url: 'https://tides.example.com/mcp',
};
const log = new RecordingLog();
async function load(store: MemorySettingsStore) {
  const settings = new RuntimeSettings(
    store,
    {
      ...DEFAULT_LIMIT_SETTINGS,
      principalModels: {},
      voiceTranscripts: false,
      discordVoiceName: '',
      voicePrompt: '',
      dreamMemory: '',
      chatgptPausedUntil: null,
      sandboxShape: DEFAULT_SHAPE,
      turnCap: null,
      sandboxCap: null,
    },
    log,
  );
  await settings.load(true);
  return settings;
}

test('disconnect stops the bridge, invalidates retained tools and persists across restart; reconnect restores discovery', async () => {
  const store = new MemorySettingsStore();
  const fake = new FakeMcp({
    tools: [{ name: 'now', inputSchema: { type: 'object' } }],
  }).start();
  const servers = [
    {
      name: 'weather',
      url: fake.url,
      access: 'read-only' as const,
      voice: '*' as const,
    },
  ];
  let mcp = new CustomConnections(await load(store), servers, { log });
  try {
    mcp.start();
    expect(await mcp.ready(3000)).toBe(true);
    const cached = mcp.tools()[0]!;
    expect(cached.name).toBe('weather_now');
    expect(await mcp.change({ name: 'kthx', connected: false })).toBeTruthy();
    expect(await mcp.change({ name: 'weather', connected: false })).toBeNull();
    expect(mcp.tools()).toEqual([]);
    expect(
      (await cached.execute({}, {} as never, BACKGROUND_CONTEXT)).isError,
    ).toBe(true);
    expect(fake.calls('tools/call')).toEqual([]);
    await mcp.close();
    mcp = new CustomConnections(await load(store), servers, { log });
    mcp.start();
    expect(mcp.status()[0]).toMatchObject({
      disconnected: true,
      tools: [],
      online: false,
    });
    expect(await mcp.change({ name: 'weather', connected: true })).toBeNull();
    expect(await mcp.ready(3000)).toBe(true);
    expect(mcp.tools()[0]?.name).toBe('weather_now');
    expect(fake.calls('initialize')).toHaveLength(2);
  } finally {
    await mcp.close();
    await fake.stop();
  }
});

test('UI connections go only to the relay, start private, and keep immutable tool identities', async () => {
  const store = new MemorySettingsStore();
  const fake = new FakeMcp({
    tools: [{ name: 'today', inputSchema: { type: 'object' } }],
  }).start();
  fake.handlers.set('today', () => ({
    content: [{ type: 'text', text: 'sample tide' }],
  }));
  const send = ((_url: URL, init: RequestInit) =>
    fetch(fake.url, {
      method: init.method,
      headers: init.headers,
      body: init.body,
    })) as unknown as typeof fetch;
  const gateway = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request) =>
      relay(
        request,
        async (host) => (host === 'tides.example.com' ? ['1.1.1.1'] : []),
        send,
      ),
  });
  let mcp = new CustomConnections(
    await load(store),
    [],
    { log },
    gateway.url.href,
  );
  try {
    mcp.start();
    const [first, second] = await Promise.all([
      mcp.change(custom),
      mcp.change(custom),
    ]);
    expect(first).toBeNull();
    expect(second).toContain('already');
    await eventually(() => mcp.ownerTools().length === 1, 'discover UI tools');
    const name = mcp.ownerTools()[0]!.name;
    expect(name).toBe('sea_today');
    expect(
      await mcp.change({
        ...custom,
        label: 'Other',
        url: 'https://other.example.com/mcp',
      }),
    ).toContain('slug');
    expect(mcp.tools()).toEqual([]);
    expect(fake.calls('tools/call')).toHaveLength(0);
    expect(mcp.status()[0]).toMatchObject({
      access: 'owner',
      host: 'tides.example.com',
      online: true,
    });
    await mcp.close();
    mcp = new CustomConnections(
      await load(store),
      [],
      { log },
      gateway.url.href,
    );
    mcp.start();
    await eventually(() => mcp.ownerTools().length === 1, 'restore UI tools');
    expect(mcp.ownerTools()[0]?.name).toBe(name);
    const result = await mcp
      .ownerTools()[0]!
      .execute({}, {} as never, BACKGROUND_CONTEXT);
    expect(result.output).toEqual([{ type: 'text', text: 'sample tide' }]);
    expect(fake.requests.every((r) => r.authorization === null)).toBe(true);
  } finally {
    await mcp.close();
    await gateway.stop(true);
    await fake.stop();
  }
});

test('generated slugs can be replaced once without reconnecting or transferring grants', async () => {
  const store = new MemorySettingsStore();
  const name = 'custom0123456789abcdef';
  const saved = McpConnectionsSchema.parse({
    added: [{ name, label: 'Tides', url: custom.url }],
    disabled: [name],
  });
  await store.write('mcpConnections', saved);
  const settings = await load(store);
  const mcp = new CustomConnections(settings, [], { log });
  mcp.start();
  try {
    expect(mcp.status()[0]?.generatedSlug).toBe(true);
    const change = UpdateConnection.parse({ name, slug: 'tides' });
    const roster = settings.get().agentRoster!;
    const operator = roster.entries[roster.defaultAgent]!;
    await settings.set('agentRoster', {
      ...roster,
      entries: {
        ...roster.entries,
        [roster.defaultAgent]: {
          ...operator,
          definition: { ...operator.definition, tools: [`${name}_today`] },
        },
      },
    });
    expect(await mcp.change(change)).toContain('grants');
    await settings.set('agentRoster', roster);
    expect(await mcp.change(change)).toBeNull();
    expect(mcp.status()[0]).toMatchObject({
      name: 'tides',
      disconnected: true,
      generatedSlug: false,
    });
    expect((await load(store)).get().mcpConnections).toEqual({
      added: [{ name: 'tides', label: 'Tides', url: custom.url }],
      disabled: ['tides'],
    });
    expect(
      UpdateConnection.safeParse({ name: 'tides', slug: 'other' }).success,
    ).toBe(false);
  } finally {
    await mcp.close();
  }
});

test('public MCP accepts only credential-free public HTTPS URLs', () => {
  expect(NewConnection.safeParse(custom).success).toBe(true);
  for (const slug of [
    'kthx',
    'github',
    'elevenlabs',
    'constructor',
    'site',
    'custom0123456789abcdef',
    'a_b',
    '7',
    'Test',
    'a'.repeat(32),
  ])
    expect(NewConnection.safeParse({ ...custom, slug }).success).toBe(false);
  for (const url of [
    'http://example.com',
    'https://server.svc.cluster.local',
    'https://admin@example.com',
    'https://example.com:8443',
    'https://example.com/mcp?key=a',
    'https://example.com/#secret',
    'https://[::1]',
    'https://127.0.0.1',
    'https://0x7f000001',
    'https://localhost',
  ])
    expect(NewConnection.safeParse({ ...custom, url }).success).toBe(false);
  expect(
    NewConnection.safeParse({ ...custom, access: 'read-only' }).success,
  ).toBe(false);
});

test('relay pins the public address, refuses mixed DNS answers and forwards only protocol headers', async () => {
  const request = (method = 'tools/list') =>
    new Request('http://relay/', {
      method: 'POST',
      body: JSON.stringify({ jsonrpc: '2.0', method }),
      headers: {
        'x-mcp-endpoint': custom.url,
        'mcp-session-id': 'abcd',
        'x-kthx-owner-login': 'ignored',
        cookie: 'ignored',
        authorization: 'ignored',
      },
    });
  let count = 0;
  const send = (async (target: URL, init: RequestInit) => {
    count++;
    expect(target.href).toBe('https://1.1.1.1/mcp');
    const headers = new Headers(init.headers);
    expect(headers.get('host')).toBe('tides.example.com');
    expect(headers.get('mcp-session-id')).toBe('abcd');
    for (const name of [
      'authorization',
      'cookie',
      'x-kthx-owner-login',
      'x-mcp-endpoint',
    ])
      expect(headers.has(name)).toBe(false);
    expect(init.redirect).toBe('error');
    return Response.json(
      { ok: true },
      { headers: { 'set-cookie': 'ignored' } },
    );
  }) as unknown as typeof fetch;
  for (const ip of [
    '127.0.0.1',
    '169.254.169.254',
    '10.8.0.1',
    '100.65.0.1',
    '::ffff:127.0.0.1',
    '192.168.12.1',
    '172.16.1.1',
  ])
    expect(
      (await relay(request(), async () => ['1.1.1.1', ip], send)).status,
    ).toBe(403);
  expect(
    (await relay(request('other'), async () => ['1.1.1.1'], send)).status,
  ).toBe(400);
  const result = await relay(request(), async () => ['1.1.1.1'], send);
  expect(count).toBe(1);
  expect(result.status).toBe(200);
  expect(result.headers.has('set-cookie')).toBe(false);
  expect(await result.json()).toEqual({ ok: true });
});
