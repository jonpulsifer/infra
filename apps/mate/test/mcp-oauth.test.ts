import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { ToolExecutionApi } from '@earendil-works/pi-durable';
import { AgentRegistry } from '../src/agents.ts';
import { createMcpBridge } from '../src/mcp.ts';
import { elevenLabs, type GrantStore, McpOAuth } from '../src/mcp-oauth.ts';
import { eventually, FakeMcp } from './fake-mcp.ts';
import { fixtureRoster } from './fixtures-roster.ts';
import { RecordingLog } from './support.ts';

function memory(): GrantStore {
  let grant: Awaited<ReturnType<GrantStore['load']>> = null;
  return {
    load: async () => grant,
    save: async (value) => {
      grant = value;
    },
  };
}

test('consent binds the owner, issuer, one-time state and PKCE to the published metadata', async () => {
  const client = await Bun.file(
    new URL('../../../docs/assets/crew-oauth.json', import.meta.url),
  ).json();
  expect(client.client_id).toBe(elevenLabs.client);
  expect(client.redirect_uris).toEqual([elevenLabs.redirect]);
  const store = memory();
  const requests: URLSearchParams[] = [];
  const request = async (_input: string, init: RequestInit) => {
    requests.push(init?.body as URLSearchParams);
    return Response.json({
      access_token: 'example',
      refresh_token: 'rotate',
      expires_in: 3600,
      token_type: 'Bearer',
    });
  };
  const oauth = new McpOAuth(elevenLabs, store, request);
  const params = new URL(oauth.start('jo')).searchParams;
  expect(params.get('scope')).not.toContain('convai_write');
  expect(params.get('resource')).toBe(elevenLabs.resource);
  const callback = new URLSearchParams({
    code: 'one-use',
    state: params.get('state')!,
    iss: elevenLabs.issuer,
  });
  expect(() => oauth.finish('other', callback)).toThrow();
  expect(() =>
    oauth.finish('jo', new URLSearchParams('state=wrong')),
  ).toThrow();
  expect(requests).toHaveLength(0);
  await oauth.finish('jo', callback);
  expect(() => oauth.finish('jo', callback)).toThrow();
  expect(
    createHash('sha256')
      .update(requests[0]!.get('code_verifier')!)
      .digest('base64url'),
  ).toBe(params.get('code_challenge')!);
  expect(oauth.enabled).toEqual([]);
  expect(oauth.agentTools).toBeUndefined();
  callback.set('state', new URL(oauth.start('jo')).searchParams.get('state')!);
  callback.set('iss', 'https://untrusted.invalid');
  expect(() => oauth.finish('jo', callback)).toThrow();
  expect(requests).toHaveLength(1);
});

test('restart rotates a refresh token once, retains approvals and forgets a revoked grant', async () => {
  const store = memory();
  await store.save({
    access: 'old',
    refresh: 'first',
    expires: 0,
    tools: ['elevenlabs_test'],
  });
  let requests = 0;
  const oauth = new McpOAuth(elevenLabs, store, async (_input, init) => {
    requests++;
    expect((init.body as URLSearchParams).get('refresh_token')).toBe('first');
    return Response.json({
      access_token: 'next',
      refresh_token: 'second',
      token_type: 'bearer',
      expires_in: 3600,
    });
  });
  expect(await Promise.all([oauth.access(), oauth.access()])).toEqual([
    'next',
    'next',
  ]);
  expect(requests).toBe(1);
  expect(oauth.enabled).toEqual(['elevenlabs_test']);
  expect((await store.load())?.refresh).toBe('second');
  await store.save({
    access: 'next',
    refresh: 'second',
    expires: 0,
    tools: [],
  });
  const restored = new McpOAuth(elevenLabs, store, async () =>
    Response.json({ error: 'invalid_grant' }, { status: 400 }),
  );
  await expect(restored.access()).rejects.toThrow();
  expect(await store.load()).toBeNull();
});

test('only explicit agent approval survives token rotation and restart', async () => {
  const store = memory();
  const tools = ['elevenlabs_creative_get_flow_node_types'];
  await store.save({
    access: 'test',
    refresh: 'rotate',
    tools,
    catalogueVersion: 1,
    expires: 0,
  });
  const rotate = async () =>
    Response.json({
      access_token: 'next',
      token_type: 'bearer',
      expires_in: 3600,
    });
  const oauth = new McpOAuth(elevenLabs, store, rotate);
  await oauth.access();
  expect(oauth.agentTools).toBeUndefined();
  await oauth.enable(tools, true);
  await store.save({ ...(await store.load())!, expires: 0 });
  const resumed = new McpOAuth(elevenLabs, store, rotate);
  await resumed.access();
  expect(resumed.agentTools).toEqual(tools);
  await resumed.disconnect();
  expect(resumed.agentTools).toBeUndefined();
});

test('only approved tools reach the owner bridge and disconnect blocks stale tools', async () => {
  const remote = new FakeMcp({
    pageSize: 2,
    tools: [
      'creative_generate_in_flow',
      'creative_get_flow_run_status',
      'transcripts',
      'creative_get_flow_node_types',
      'creative_get_model_guide',
      'creative_get_flow',
      'creative_show_flow_results',
    ].map((name) => ({
      name,
      description: `About ${name}`,
      inputSchema: { type: 'object' },
    })),
  }).start();
  const store = memory();
  await store.save({
    access: 'test',
    refresh: 'rotation',
    expires: Date.now() + 300000,
    tools: [],
  });
  const provider = { ...elevenLabs, resource: remote.url };
  const auth = new McpOAuth(
    provider,
    store,
    async () => new Response(null, { status: 503 }),
  );
  const bridge = createMcpBridge({
    name: 'elevenlabs',
    prefix: 'elevenlabs_',
    url: remote.url,
    oauth: auth,
    log: new RecordingLog(),
  });
  try {
    bridge.start();
    await eventually(() => !!bridge.status?.()[0]?.online, 'MCP discovery');
    expect(bridge.tools()).toEqual([]);
    expect(bridge.ownerTools?.()).toEqual([]);
    expect(bridge.status?.()[0]?.tools).toEqual([
      'elevenlabs_creative_generate_in_flow',
      'elevenlabs_creative_get_flow',
      'elevenlabs_creative_get_flow_node_types',
      'elevenlabs_creative_get_flow_run_status',
      'elevenlabs_creative_get_model_guide',
      'elevenlabs_creative_show_flow_results',
      'elevenlabs_transcripts',
    ]);
    expect(bridge.status?.()[0]?.descriptions).toBeUndefined();
    expect(
      bridge.status?.(true)[0]?.descriptions?.elevenlabs_creative_get_flow,
    ).toBe('About creative_get_flow');
    await auth.enable(['elevenlabs_creative_generate_in_flow']);
    const tools = bridge.ownerTools!();
    expect(tools.map((t) => t.name)).toEqual([
      'elevenlabs_creative_generate_in_flow',
    ]);
    expect(bridge.tools()).toEqual([]);
    const call = () =>
      tools[0]!.execute({}, {} as ToolExecutionApi, BACKGROUND_CONTEXT);
    await call();
    expect(remote.calls('tools/call')[0]?.authorization).toBe('Bearer test');
    expect(await auth.disconnect()).toBe(false);
    expect((await call()).isError).toBe(true);
    expect(remote.calls('tools/call')).toHaveLength(1);
    await bridge.reload?.('elevenlabs');
    expect(bridge.status?.()[0]?.online).toBe(false);
    expect(await store.load()).toBeNull();
  } finally {
    await bridge.close();
    await remote.stop();
  }
});

test('existing operator rosters gain the connector without broadening explicit tool selections', () => {
  const registry = new AgentRegistry(
    [],
    null,
    [],
    undefined,
    [],
    ['elevenlabs_*'],
  );
  const roster = fixtureRoster(
    {
      assistant: {
        tools: null,
        skills: null,
        repositories: [],
        setup: '',
        prompt: '',
      },
    },
    [],
  );
  registry.loadRoster(roster);
  expect(registry.profiles.get('operator')?.tools.mcp).toContain(
    'elevenlabs_*',
  );
  expect(registry.profiles.get('assistant')!.tools.mcp).not.toContain(
    'elevenlabs_*',
  );
  expect(registry.catalogue().customTools).not.toContain('elevenlabs_*');
  const operator = roster.entries.operator!;
  registry.loadRoster({
    ...roster,
    entries: {
      ...roster.entries,
      operator: {
        ...operator,
        definition: { ...operator.definition, tools: ['read'] },
      },
    },
  });
  expect(registry.profiles.get('operator')?.tools.mcp).toEqual([]);
});
