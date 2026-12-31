import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { linkedBlockPatch } from '@repo/agent-blocks';
import {
  AgentDefinitionSchema,
  AgentRegistry,
  scopedCapabilities,
} from '../src/agents.ts';
import {
  type AutomationInput,
  Automations,
  PostgresAutomationStore,
} from '../src/automations.ts';
import { ChatgptAccount, ChatgptKeeper } from '../src/chatgpt.ts';
import { readConfig } from '../src/config.ts';
import { PostgresCredentialStore } from '../src/credential-store.ts';
import { DeliveryRecords } from '../src/delivery-store.ts';
import { chatgptModel, createModelSetup } from '../src/model.ts';
import { type People, parsePeople } from '../src/people.ts';
import type { PeopleDirectory } from '../src/people-access.ts';
import { DEFAULT_SHAPE } from '../src/sandbox-shape.ts';
import {
  PostgresSettingsStore,
  RuntimeSettings,
  type VoicePolicy,
} from '../src/settings.ts';
import {
  MemoryThreadStore,
  migrateThreads,
  PostgresThreadStore,
} from '../src/store.ts';
import { ChatTargets } from '../src/team-chat.ts';
import { Threads } from '../src/threads.ts';
import { DEFAULT_VOICE_PERSONA } from '../src/voice-lane.ts';
import { WebChannel, webRef } from '../src/web.ts';
import { type AdminControlDeps, createAdminControl } from '../src/web-admin.ts';
import {
  busy,
  PROXY_AUTH_HEADER,
  PROXY_LOGIN_HEADER,
  WebApi,
  type WebCore,
} from '../src/web-api.ts';
import { MemoryWebStore } from '../src/web-store.ts';
import { withDatabase } from './db.ts';
import { FIXTURE_PROFILES as PROFILES } from './fixtures-profiles.ts';
import { fixtureRoster } from './fixtures-roster.ts';
import { StubBrain } from './stub-brain.ts';
import {
  FakeClock,
  NOON_UTC,
  RecordingInstruments,
  RecordingLog,
  settle,
} from './support.ts';

const database = withDatabase();
const ADMIN = 'jo@example.com';
const OTHER_OP = 'alex@example.com';
const KID = 'kid@example.com';
const DEPLOYED = 'openai-codex/gpt-6-sol';
const FALLBACK = 'aperture/gpt-6-luna';
const USER_CODE = 'WEB7-K9LM';

function jwt(n: number): string {
  const payload = btoa(
    JSON.stringify({
      'https://api.openai.com/auth': { chatgpt_account_id: 'acct-web-test' },
    }),
  );
  return `${btoa('{"alg":"none"}')}.${payload}.SECRET-web-${n}`;
}

function pong(): Response {
  const events = [
    {
      type: 'response.output_item.added',
      item: { type: 'message', id: 'm1', role: 'assistant', content: [] },
    },
    { type: 'response.output_text.delta', delta: 'pong' },
    {
      type: 'response.output_item.done',
      item: {
        type: 'message',
        id: 'm1',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'pong' }],
      },
    },
    {
      type: 'response.completed',
      response: {
        status: 'completed',
        usage: {
          input_tokens: 4,
          output_tokens: 1,
          total_tokens: 5,
          input_tokens_details: { cached_tokens: 0 },
        },
      },
    },
  ];
  const body = events
    .map((event) => `data: ${JSON.stringify(event)}\n\n`)
    .join('');
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

class FakeOpenAI {
  usercodeStatus = 200;
  codexStatus = 200;
  pollGate: Promise<'complete' | 'pending'> | null = null;
  private issued = 0;

  readonly fetch = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const at = `${url.hostname}${url.pathname}`;
    switch (at) {
      case 'auth.openai.com/api/accounts/deviceauth/usercode':
        if (this.usercodeStatus !== 200) {
          return new Response('refused', { status: this.usercodeStatus });
        }
        return Response.json({
          device_auth_id: 'dev-web-1',
          user_code: USER_CODE,
          interval: '1',
        });
      case 'auth.openai.com/api/accounts/deviceauth/token': {
        const gate = this.pollGate;
        const answer = gate
          ? await new Promise<'complete' | 'pending'>((resolve, reject) => {
              init?.signal?.addEventListener('abort', () =>
                reject(init.signal?.reason),
              );
              void gate.then(resolve);
            })
          : 'complete';
        if (answer === 'pending') {
          return Response.json({ error: 'pending' }, { status: 403 });
        }
        return Response.json({
          authorization_code: 'SECRET-auth-code',
          code_verifier: 'SECRET-verifier',
        });
      }
      case 'auth.openai.com/oauth/token':
        this.issued += 1;
        return Response.json({
          access_token: jwt(this.issued),
          refresh_token: `rt_SECRET_${this.issued}`,
          expires_in: 864_000,
        });
      case 'chatgpt.com/backend-api/codex/responses':
        if (this.codexStatus !== 200) {
          return new Response('forbidden', { status: this.codexStatus });
        }
        return pong();
      default:
        throw new Error(`unexpected fetch to ${at}`);
    }
  };
}

function peopleRegistry(owner = false): People {
  return parsePeople(
    {
      people: [
        {
          id: 'jo',
          name: 'Jo',
          logins: owner ? [ADMIN, 'owner@example.test'] : [ADMIN],
          profile: 'operator',
          voiceId: 'voice-jo',
          admin: true,
          dailyTurns: 200,
        },
        {
          id: 'alex',
          name: 'Alex',
          logins: [OTHER_OP],
          profile: 'operator',
          voiceId: null,
          dailyTurns: 100,
        },
        {
          id: 'kid',
          name: 'Kid',
          logins: [KID],
          profile: 'investigator',
          voiceId: null,
          dailyTurns: 20,
        },
      ],
    },
    undefined,
    owner ? 'owner@example.test' : undefined,
  );
}

const realFetch = globalThis.fetch;

describe('web admin API', () => {
  let clock: FakeClock;
  let openai: FakeOpenAI;
  let server: Bun.Server<unknown> | null = null;
  let keeper: ChatgptKeeper | null = null;
  let account: ChatgptAccount | null = null;
  let credentials: PostgresCredentialStore | null = null;

  beforeEach(async () => {
    clock = new FakeClock(NOON_UTC);
    openai = new FakeOpenAI();
    await migrateThreads(database().sql);
    await database().sql`DELETE FROM mate_settings`;
  });

  afterEach(async () => {
    globalThis.fetch = realFetch;
    await account?.stop();
    keeper?.stop();
    await credentials?.close();
    server?.stop(true);
    server = null;
    keeper = null;
    account = null;
    credentials = null;
  });

  async function mount(
    options: {
      storeUp?: boolean;
      personal?: { actions: boolean; allowed?: string; offline?: boolean };
      mcpInventory?: string[];
      oauth?: WebCore['oauth'];
      mcp?: WebCore['mcp'];
      radio?: boolean;
      owner?: boolean;
      playground?: AdminControlDeps['playground'];
      fixtureAgents?: boolean;
      chatProfiles?: AdminControlDeps['chatProfiles'];
      agentRemoval?: AdminControlDeps['agentRemoval'];
      sandboxInventory?: WebCore['sandboxInventory'];
      analytics?: WebCore['analytics'];
    } = {},
  ) {
    const storeUp = options.storeUp ?? true;
    const log = new RecordingLog();
    const metrics = new RecordingInstruments();
    const people = peopleRegistry(options.owner);
    const config = readConfig({
      ...(options.personal
        ? {
            MATE_GITHUB_APP_ID: '1',
            MATE_GITHUB_OPERATOR_ACTIONS_WRITE: String(
              options.personal.actions,
            ),
            MATE_GITHUB_ALLOWED_REPOS: options.personal.allowed ?? '',
          }
        : {}),
      DISCORD_TOKEN: 'token',
      MATE_GUILD_ID: '1509024936717455381',
      MATE_ALLOWED_USER_IDS: '308072071949320204',
      MATE_ALLOWED_CHANNEL_IDS: '1509024937422356532',
      MATE_VOICE_REALTIME_MODEL: 'eleven_realtime_v1_max',
      MATE_DISCORD_VOICE_ID: 'OwnerVoice00001',
      MATE_WEB_VOICE_ID: 'OwnerVoice00001',
      MATE_ELEVENLABS_KEY_FILE: '/nonexistent/elevenlabs-key',
      MATE_SANDBOX_IMAGE_FILE: '/var/run/mate/sandbox-image/image',
      MATE_REX_HOST: 'rex.example.ts.net',
      MATE_REX_FLEET_HOSTS: 'homepi4',
    });
    const db = { sql: database().sql, up: () => storeUp };
    credentials = new PostgresCredentialStore({ db, log, clock, metrics });
    const setup = createModelSetup({
      spec: DEPLOYED,
      thinking: 'medium',
      fallbackSpec: FALLBACK,
      fallbackThinking: 'medium',
      credentials,
      log,
      clock,
      metrics,
    });
    keeper = new ChatgptKeeper({
      models: setup.direct,
      credentials,
      clock,
      log,
      metrics,
      router: setup.router,
    });
    const settingsStore = new PostgresSettingsStore(database().sql, clock);
    const settings = new RuntimeSettings(
      settingsStore,
      {
        voiceTranscripts: false,
        discordVoiceName: '',
        voicePrompt: DEFAULT_VOICE_PERSONA,
        dreamMemory: '# Seed memory',
        chatgptPausedUntil: null,
        principalLimits: {},
        principalModels: {},
        sandboxShape: DEFAULT_SHAPE,
        turnCap: null,
        sandboxCap: null,
      },
      log,
    );
    const agents = new AgentRegistry(
      [],
      config.githubApp,
      [FALLBACK],
      undefined,
      [],
      options.mcpInventory ? ['elevenlabs_*'] : [],
      options.mcpInventory
        ? {
            available: () => options.mcpInventory ?? [],
            sandboxPools: ['primary'],
            privatePrefixes: ['kthx_', 'elevenlabs_'],
            readOnlyPrefixes: ['weather_'],
          }
        : undefined,
    );
    if (options.fixtureAgents) {
      await settingsStore.write(
        'agentRoster',
        fixtureRoster(
          {
            source: {
              prompt: 'Keep this prompt',
              tools: ['read'],
              skills: [],
              repositories: [],
              setup: '',
            },
            operator: {
              prompt: 'Keep this prompt',
              tools: ['read'],
              skills: null,
              repositories: [],
              setup: '',
            },
          },
          ['investigator'],
        ),
      );
    }
    if (!options.fixtureAgents && !(await settingsStore.readAll()).agentRoster)
      await settingsStore.write('agentRoster', fixtureRoster({}, []));
    const loaded = await settings.load(true);
    if (loaded.agentRoster) agents.loadRoster(loaded.agentRoster);
    if (options.personal) {
      await settings.savePersonalGithub({
        owner: 'jo',
        agent: 'operator',
        checkout: 'jonpulsifer/infra',
        revision: 1,
        repos: [],
        checkoutActionsWrite: false,
      });
    }
    account = new ChatgptAccount({
      models: setup.direct,
      keeper,
      credentials,
      model: chatgptModel(setup),
      lane: { model: setup.model, thinking: setup.thinking },
      router: setup.router,
      clock,
      log,
      deviceCodeWaitMs: 5_000,
      onPauseChange: async (untilMs) => {
        await settings.set('chatgptPausedUntil', untilMs);
      },
    });
    await keeper.check();
    let voiceTranscripts = false;
    const githubApp = {
      listRepositories: async () => {
        if (options.personal?.offline) throw new Error('Discovery unavailable');
        return (options.personal ? ['infra', 'notes'] : ['infra']).map(
          (name) => ({
            fullName: `jonpulsifer/${name}`,
            owner: 'jonpulsifer',
            name,
            installationId: 42,
            private: true,
            defaultBranch: 'main',
          }),
        );
      },
    } as never;
    const admin = createAdminControl({
      elevenLabsAgentTools: () => options.oauth?.agentTools,
      radio: options.radio,
      config,
      people,
      settings,
      rows: new MemoryThreadStore(clock),
      chatProfiles: options.chatProfiles,
      clock,
      chatgpt: account,
      agents,
      playground: options.playground,
      agentRemoval: options.agentRemoval,
      githubApp,
      modelChoices: {
        titleChoices: ['openai-codex/gpt-6-luna'],
        titleModelOrder: (selected) =>
          selected === 'off' ? [] : [selected ?? 'openai-codex/gpt-6-luna'],
        fallbackChoices: [FALLBACK],
        voiceChoices: [FALLBACK],
      },
      storeUp: () => storeUp,
      githubConfigured: true,
      voiceStatus: () => ({
        bridgeConnected: true,
        inCall: false,
        transcripts: voiceTranscripts,
      }),
      setVoiceTranscripts: (enabled) => {
        voiceTranscripts = enabled;
      },
    });
    const rows = new MemoryThreadStore(clock);
    const messages = new MemoryWebStore(clock);
    const brain = new StubBrain({
      clock,
      script: (prompt) => [{ text: `heard: ${prompt}` }],
    });
    const threads = new Threads({
      defaultProfile: () => 'operator',
      profiles: PROFILES,
      channels: [],
      brain,
      store: rows,
      clock,
      log,
      config: {
        quietMs: 30 * 60_000,
        maxConcurrent: 3,
      },
      metrics,
    });
    const channel = new WebChannel({
      people,
      store: messages,
      clock,
      log,
      busy: (id) => busy(threads, id),
    });
    await threads.add(channel);
    const api = new WebApi({
      rexHost: config.web.rexHost,
      rexFleetHosts: config.web.rexFleetHosts,
      spaces: () => settings.get().spaces,
      configured: {
        github: false,
        vault: false,
        kube: { admin: false, reader: false },
      },
      profiles: options.fixtureAgents ? agents.profiles : PROFILES,
      threads,
      rows,
      messages,
      oauth: options.oauth,
      mcp: options.mcp,
      admin,
      deliveries: new DeliveryRecords(database().sql, githubApp),
      automations: new Automations({
        profiles: PROFILES,
        store: new PostgresAutomationStore(database().sql),
        models: [FALLBACK],
        threads,
        clock,
        log,
        admin: (id) => {
          const person = people.get(id);
          return person && admin.isAdmin(person) ? person : undefined;
        },
      }),
      capacity: () => ({ turns: [], workers: [] }),
      sandboxInventory: options.sandboxInventory,
      analytics: options.analytics,
      channel,
      people,
      proxyAuth: { verify: async (token) => token === 'valid' },
      fallback: () => setup.router?.status().now.route === 'fallback',
      clock,
      log,
      metrics,
    });
    server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (req, srv) => api.fetch(req, srv),
    });
    const origin = `http://127.0.0.1:${server.port}`;
    const call = (
      path: string,
      init: {
        method?: string;
        body?: unknown;
        login?: string;
        origin?: string | null;
        memberView?: boolean;
        proxyLogin?: string;
      } = {},
    ) => {
      const headers = new Headers();
      headers.set(PROXY_AUTH_HEADER, 'Bearer valid');
      headers.set(PROXY_LOGIN_HEADER, init.proxyLogin ?? init.login ?? ADMIN);
      if (init.memberView) headers.set('x-mate-member-view', 'member');
      const method = init.method ?? 'GET';
      if (method !== 'GET' && init.origin !== null) {
        headers.set('origin', init.origin ?? origin);
      }
      if (init.body !== undefined) {
        headers.set('content-type', 'application/json');
      }
      return realFetch(`${origin}${path}`, {
        method,
        ...(path.includes('/callback') ? { redirect: 'manual' as const } : {}),
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      });
    };
    return {
      call,
      brain,
      agents,
      threads,
      admin,
      people,
      settings,
      settingsStore,
      rows,
      getVoiceTranscripts: () => voiceTranscripts,
      log,
    };
  }

  test('terminal grants use the direct owner and versioned roster, not an alias or legacy PUT', async () => {
    const { call, agents, admin } = await mount({ owner: true });
    const login = 'owner@example.test';
    const path = '/api/admin/agents';
    const id = 'reporter';
    const endpoint = `${path}/${id}`;
    const host = 'homepi4.example.ts.net';
    const base = {
      prompt: '',
      skills: [],
      tools: [],
      repositories: [],
      setup: '',
    };
    const grant = { host, access: 'diagnostics' as const };
    const definition = { ...base, terminalHosts: [grant] };
    const create = (entry: unknown, user = login) =>
      call(`${endpoint}/versions`, {
        method: 'POST',
        login: user,
        body: { action: 'create', definition: entry },
      });
    expect(await (await call(path, { login })).json()).toMatchObject({
      terminalTargets: [host],
    });
    expect(await (await call(path)).json()).not.toHaveProperty(
      'terminalTargets',
    );
    expect((await create(definition, ADMIN)).status).toBe(403);
    expect(
      (await call(endpoint, { method: 'PUT', login, body: definition })).status,
    ).toBe(403);
    for (const terminalHosts of [
      [{ ...grant, host: 'rex.example.ts.net' }],
      [grant, grant],
      [{ ...grant, access: 'kiosk' }],
      [{ ...grant, access: 'radio' }],
    ])
      expect((await create({ ...base, terminalHosts })).status).toBe(400);
    expect((await create(definition)).status).toBe(200);
    expect(agents.profiles.get(id)?.terminalHosts).toEqual([grant]);
    expect(admin.isScopedAgent?.(id)).toBe(false);
    expect(
      (await call(endpoint, { method: 'PUT', login, body: base })).status,
    ).toBe(403);
    const versions = `${endpoint}/versions`;
    const { revision } = (await (await call(versions, { login })).json()) as {
      revision: number;
    };
    const publish = (entry: unknown) =>
      call(versions, {
        method: 'POST',
        login,
        body: { action: 'publish', definition: entry, expected: revision },
      });
    expect((await publish(base)).status).toBe(200);
    expect((await publish(definition)).status).toBe(409);
    expect(agents.profiles.get(id)?.terminalHosts).toBeUndefined();
  });

  test.each([true, false])(
    'only the owner grants individual private tools (owner: %s)',
    async (owner) => {
      const { call } = await mount({
        owner,
        mcpInventory: ['kthx_listApps', 'weather_current', 'elevenlabs_voices'],
      });
      const path = '/api/admin/agents/reporter';
      const save = (tools: string[]) =>
        call(path, {
          method: 'PUT',
          body: {
            tools,
            skills: null,
            prompt: '',
            repositories: [],
            setup: '',
          },
        });
      expect((await save(['weather_current'])).status).toBe(200);
      expect((await save(['kthx_*'])).status).toBe(400);
      expect((await save(['elevenlabs_not_enabled'])).status).toBe(400);
      const result = await save(['kthx_listApps', 'elevenlabs_voices']);
      expect(result.status).toBe(owner ? 200 : 400);
      if (owner) expect((await save([])).status).toBe(200);
    },
  );

  test.each([false, true])(
    'connector inventory is read-only and Crew is part of kthx (owner: %s)',
    async (owner) => {
      const { call } = await mount({ owner });
      const path = '/api/admin/connectors';
      const data = (await (await call(path)).json()) as {
        servers: { name: string; tools: string[] }[];
        canAddMcp: boolean;
        canManageMcp: boolean;
      };
      expect(data.canAddMcp).toBe(false);
      expect(data.canManageMcp).toBe(false);
      expect(data.servers.map((s) => s.name)).toEqual(['kthx']);
      expect(data.servers[0]?.tools).toContain('kthx_crewList');
      expect(
        (
          await call(path + '/custom', {
            method: 'POST',
            body: {
              slug: 'sea',
              label: 'Tides',
              url: 'https://tide.example.com/mcp',
            },
          })
        ).status,
      ).toBe(404);
      expect(
        (await call(path + '/elevenlabs/login', { method: 'POST' })).status,
      ).toBe(404);
    },
  );

  test('a wider catalogue cannot reactivate dormant approvals from the old grant store', async () => {
    const { elevenLabs, McpOAuth, postgresGrant } = await import(
      '../src/mcp-oauth.ts'
    );
    const store = postgresGrant(database().sql, elevenLabs.name);
    const flow = 'elevenlabs_creative_generate_in_flow';
    const hidden = 'elevenlabs_transcripts';
    await store.save({
      access: 'test',
      refresh: 'rotation',
      expires: Date.now() + 300000,
      tools: [flow, hidden],
    });
    try {
      const auth = new McpOAuth(elevenLabs, store);
      await auth.access();
      expect(auth.enabled).toEqual([flow]);
      await auth.enable([flow, hidden]);
      expect((await store.load())?.tools).toEqual([flow, hidden]);
    } finally {
      await store.save(null);
    }
  });

  test('only direct owner consent unlocks the private connector and saved tools must be live', async () => {
    const { elevenLabs, McpOAuth } = await import('../src/mcp-oauth.ts');
    const oauth = new McpOAuth(
      elevenLabs,
      { load: async () => null, save: async () => {} },
      async () =>
        Response.json({
          access_token: 'test',
          refresh_token: 'rotate',
          token_type: 'Bearer',
          expires_in: 3600,
        }),
    );
    const name = 'elevenlabs_creative_generate_in_flow';
    const { call } = await mount({
      owner: true,
      oauth,
      mcp: {
        tools: () => [],
        status: () => [
          {
            name: 'elevenlabs',
            online: true,
            tools: [
              name,
              'elevenlabs_creative_get_flow',
              'elevenlabs_transcripts',
            ],
          },
        ],
        onChange: () => () => {},
        start: () => {},
        ready: async () => true,
        close: async () => {},
      },
    });
    const path = '/api/admin/connectors/elevenlabs/';
    const login = 'owner@example.test';
    expect((await call(`${path}login`, { method: 'POST' })).status).toBe(403);
    expect(await (await call('/api/admin/connectors')).text()).not.toContain(
      'elevenlabs',
    );
    const res = await call(`${path}login`, { method: 'POST', login });
    const { url } = (await res.json()) as { url: string };
    const state = new URL(url).searchParams.get('state');
    const callback = await call(`${path}callback?code=test&state=${state}`, {
      login,
    });
    expect(callback.headers.get('location')).toBe(
      '/settings/channels/connected',
    );
    const enable = (tool: string) =>
      call(`${path}tools`, { method: 'PUT', login, body: { tools: [tool] } });
    expect((await enable('elevenlabs_other')).status).toBe(409);
    expect((await enable(name)).status).toBe(200);
    expect(oauth.enabled).toEqual([name]);
    const catalogue = await (
      await call('/api/admin/connectors', { login })
    ).json();
    expect(catalogue).toMatchObject({
      servers: expect.arrayContaining([
        expect.objectContaining({
          name: 'elevenlabs',
          enabled: [name],
          flowHelpers: ['elevenlabs_creative_get_flow'],
          scopedTools: [name, 'elevenlabs_creative_get_flow'],
          tools: [
            name,
            'elevenlabs_creative_get_flow',
            'elevenlabs_transcripts',
          ],
        }),
      ]),
    });
    expect(
      (await call(`${path}login`, { method: 'DELETE', login })).status,
    ).toBe(200);
    expect(oauth.connected).toBe(false);
  });

  test('one owner confirmation unlocks matching scoped tools without editing Personal chat', async () => {
    const { elevenLabs, McpOAuth } = await import('../src/mcp-oauth.ts');
    const helper = 'elevenlabs_creative_get_flow_node_types';
    const other = 'elevenlabs_creative_generate_speech';
    const inventory = [helper, other, 'elevenlabs_transcripts'];
    const oauth = new McpOAuth(elevenLabs, {
      load: async () => ({
        access: 'test',
        refresh: 'rotate',
        expires: Date.now() + 300000,
        catalogueVersion: 1,
        tools: [helper],
      }),
      save: async () => {},
    });
    await oauth.access();
    const { call, admin, people, agents } = await mount({
      owner: true,
      fixtureAgents: true,
      oauth,
      mcpInventory: inventory,
      mcp: {
        tools: () => [],
        status: () => [{ name: 'elevenlabs', online: true, tools: inventory }],
        onChange: () => () => {},
        start: () => {},
        ready: async () => true,
        close: async () => {},
      },
    });
    const login = 'owner@example.test';
    const path = '/api/admin/connectors';
    const review = async () =>
      (await (await call(path, { login })).json()).servers[0].reviewAgentTools;
    const options = () => admin.scopedOptions!(people.get('jo')!).tools;
    const save = (tools: string[], as = login) =>
      call(`${path}/elevenlabs/tools`, {
        method: 'PUT',
        login: as,
        body: { tools, approvedForAgents: true },
      });
    expect(await review()).toBe(true);
    expect(options()).not.toContain(helper);
    expect((await save([helper], ADMIN)).status).toBe(403);
    expect(options()).not.toContain(helper);
    expect((await save([helper])).status).toBe(200);
    expect(await review()).toBe(false);
    expect(options()).toEqual(['read', helper]);
    expect(agents.profiles.get('operator')?.tools.mcp).toEqual([]);
    expect((await save([other, 'elevenlabs_transcripts'])).status).toBe(200);
    expect(options()).toEqual(['read', other]);
    inventory.splice(1, 1);
    expect(options()).toEqual(['read']);
    expect((await save([])).status).toBe(200);
    expect(oauth.agentTools).toEqual([]);
  });

  describe('Personal chat GitHub access', () => {
    const login = 'owner@example.test';
    const path = '/api/admin/github/personal';
    const repo = 'jonpulsifer/infra';
    const body = {
      expectedRevision: 1,
      repos: [{ repo, preset: 'contribute' }],
      checkoutActionsWrite: true,
    };
    test('only the direct owner can view and save access', async () => {
      const { call, settings } = await mount({
        owner: true,
        personal: { actions: true },
      });
      await settings.set('principalLimits', { alex: { superAdmin: true } });
      for (const denied of [
        { login: ADMIN },
        { login: OTHER_OP },
        { login: KID },
        { login, memberView: true },
        { login, proxyLogin: ADMIN },
      ]) {
        expect((await call(path, denied)).status).toBe(403);
        expect(
          (await call(path, { ...denied, method: 'PUT', body })).status,
        ).toBe(403);
        expect(await (await call('/api/me', denied)).json()).not.toHaveProperty(
          'canManagePersonalGithub',
        );
      }
      expect(await (await call('/api/me', { login })).json()).toHaveProperty(
        'canManagePersonalGithub',
        true,
      );
      const initial = await call(path, { proxyLogin: login });
      expect(initial.headers.get('cache-control')).toBe('no-store');
      expect(await initial.json()).toEqual({
        revision: 1,
        checkout: repo,
        actionsWriteAllowed: true,
        checkoutActionsWrite: false,
        repos: [],
      });
      expect(
        (await call(path, { login, method: 'PUT', body, origin: null })).status,
      ).toBe(403);
      const save = () => call(path, { login, method: 'PUT', body });
      const results = await Promise.all([save(), save()]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await (await call(path, { login })).json()).toMatchObject({
        revision: 2,
        repos: body.repos,
        checkoutActionsWrite: true,
      });
      expect((await save()).status).toBe(409);
    });
    test('the delivery inspector only reads within current direct owner grants', async () => {
      const { call, settings } = await mount({
        owner: true,
        personal: { actions: true },
      });
      const endpoint = '/api/admin/delivery/lookup';
      const outstanding = '/api/admin/delivery/outstanding';
      const input = { repository: 'jonpulsifer/notes', issue: 42 };
      const lookup = { method: 'POST', login, body: input };
      expect((await call(endpoint, lookup)).status).toBe(403);
      const repos = [
        ...body.repos,
        { repo: input.repository, preset: 'triage' },
      ];
      expect(
        (await call(path, { login, method: 'PUT', body: { ...body, repos } }))
          .status,
      ).toBe(200);
      await settings.set('principalLimits', { alex: { superAdmin: true } });
      for (const denied of [
        { login: ADMIN },
        { login: OTHER_OP },
        { login: KID },
        { memberView: true },
        { proxyLogin: ADMIN },
        { origin: null },
      ]) {
        expect((await call(endpoint, { ...lookup, ...denied })).status).toBe(
          403,
        );
        expect(
          (await call(outstanding, { ...lookup, body: {}, ...denied })).status,
        ).toBe(403);
      }
      const empty = await call(outstanding, { ...lookup, body: {} });
      expect(empty.headers.get('cache-control')).toBe('no-store');
      expect(await empty.json()).toEqual({ items: [] });
      expect(
        (await call(outstanding, { ...lookup, body: { owner: 'other' } }))
          .status,
      ).toBe(400);
      expect((await call(endpoint, lookup)).status).toBe(404);
      expect(
        (await call(endpoint, { ...lookup, body: { ...input, owner: 'jo' } }))
          .status,
      ).toBe(400);
      const store = new DeliveryRecords(database().sql, {
        async withRepositorySession() {
          throw Error('Unexpected request');
        },
      });
      await store.record(
        { owner: 'jo', checkout: repo, ...input },
        'writer',
        {
          ...input,
          requestKey: crypto.randomUUID(),
          revision: 'a'.repeat(40),
          at: new Date().toISOString(),
          expectedVersion: 0,
          event: {
            kind: 'revision',
            pull: 20,
            checks: ['ci.yml'],
            implementer: 'one',
            reviewer: 'two',
            criteria: [{ target: 'test', check: 'api', expected: 'ready' }],
          },
        },
        () => true,
      );
      const view = await call(endpoint, lookup);
      expect(view.headers.get('cache-control')).toBe('no-store');
      expect(await view.json()).toMatchObject({
        version: 1,
        state: 'checks-pending',
        checkout: repo,
      });
      expect(
        (
          await call(path, {
            login,
            method: 'PUT',
            body: { ...body, expectedRevision: 2 },
          })
        ).status,
      ).toBe(200);
      expect((await call(endpoint, lookup)).status).toBe(403);
    });
    test('only the direct owner stream gets a delivery banner, never shared history', async () => {
      const { call, rows } = await mount({
        owner: true,
        personal: { actions: true },
      });
      expect((await call(path, { login, method: 'PUT', body })).status).toBe(
        200,
      );
      const { sql } = database();
      const ref = webRef('delivery-private');
      await rows.create(ref, 'operator', 'jo');
      const thread = await new PostgresThreadStore(sql).open(
        ref,
        'operator',
        'jo',
      );
      await sql`INSERT INTO mate_delivery_follows(owner,checkout,repository,issue,thread,profile,grant_revision,control,version,step,responsible)
        VALUES ('jo',${repo},${repo},8,${thread.key},'operator',2,${crypto.randomUUID()},1,'failed','engineer')`;
      const url = `/api/threads/${ref.thread}`;
      const page = { method: 'POST', login, body: {} };
      try {
        const result = await call('/api/admin/delivery/outstanding', page);
        expect(await result.json()).toMatchObject({
          items: [{ repository: repo, issue: 8, step: 'failed' }],
        });
        for (const user of [login, ADMIN]) {
          const res = await call(`${url}/events`, { login: user });
          expect(res.status).toBe(200);
          const reader = res.body!.getReader();
          let text = '';
          const until = async (event: string) => {
            while (!text.includes(`event: ${event}\n`)) {
              const { value, done } = await reader.read();
              if (done) throw Error('Stream closed');
              text += new TextDecoder().decode(value);
            }
          };
          try {
            await until('state');
            if (user === login) {
              await until('delivery');
              expect(text).toContain('Investigate failed checks');
              expect(text).not.toContain(repo);
            } else {
              await clock.advance(15_000);
              await until('ping');
              expect(text).not.toContain('event: delivery');
            }
          } finally {
            await reader.cancel();
          }
          const messages = await call(`${url}/messages`, { login: user });
          expect(await messages.json()).toMatchObject({ messages: [] });
        }
      } finally {
        await sql`DELETE FROM mate_threads WHERE key=${thread.key}`;
      }
    });
    test('rejects uninstalled repositories, unsupported grants and illegal Actions writes', async () => {
      const { call } = await mount({
        owner: true,
        personal: { actions: false },
      });
      const entry = body.repos[0]!;
      for (const repos of [
        [{ ...entry, repo: 'org/unknown' }],
        [{ ...entry, repo: '../test' }],
        [entry, { ...entry, repo: repo.toUpperCase() }],
        [{ ...entry, preset: 'maintain' }],
        [{ ...entry, permissions: { actions: 'write' } }],
      ]) {
        expect(
          (
            await call(path, {
              login,
              method: 'PUT',
              body: { ...body, repos, checkoutActionsWrite: false },
            })
          ).status,
        ).toBe(400);
      }
      expect((await call(path, { login, method: 'PUT', body })).status).toBe(
        400,
      );
      expect(
        (
          await call(path, {
            login,
            method: 'PUT',
            body: { ...body, checkoutActionsWrite: false },
          })
        ).status,
      ).toBe(200);
    });
    test('finding an additional App repository leaves it ungranted until the owner saves', async () => {
      const { call, agents, settings } = await mount({
        owner: true,
        personal: { actions: true },
      });
      const entry = { repo: 'jonpulsifer/notes', preset: 'triage' };
      expect(
        (await call('/api/admin/github/repositories?refresh=1', { login }))
          .status,
      ).toBe(200);
      expect(settings.get().personalGithub?.repos).toEqual([]);
      const save = await call(path, {
        login,
        method: 'PUT',
        body: {
          expectedRevision: 1,
          repos: [entry],
          checkoutActionsWrite: false,
        },
      });
      expect(await save.json()).toMatchObject({ revision: 2, repos: [entry] });
      expect(agents.profiles.get('operator')?.githubPolicy?.repos).toEqual([
        { repo, preset: 'contribute' },
      ]);
    });
    test('enforces the deployment ceiling even with fresh discovery', async () => {
      const { call } = await mount({
        owner: true,
        personal: { actions: true, allowed: 'org/other' },
      });
      expect((await call(path, { login, method: 'PUT', body })).status).toBe(
        400,
      );
    });
    test.each([
      ['', [repo]],
      ['org/other', []],
    ] as const)(
      'offline discovery offers only the checkout within ceiling %s',
      async (allowed, expected) => {
        const { call } = await mount({
          owner: true,
          personal: { actions: true, offline: true, allowed },
        });
        const response = await call('/api/admin/github/repositories', {
          login,
        });
        expect(response.status).toBe(200);
        const result = await response.json();
        expect(result.fallback).toBe(true);
        expect(
          result.repositories.map(
            ({ fullName }: { fullName: string }) => fullName,
          ),
        ).toEqual([...expected]);
      },
    );
    test('a discovery outage blocks grants but not revocation', async () => {
      const { call, settings } = await mount({
        owner: true,
        personal: { actions: true, offline: true },
      });
      expect((await call(path, { login, method: 'PUT', body })).status).toBe(
        503,
      );
      await settings.savePersonalGithub({
        ...settings.get().personalGithub!,
        revision: 2,
        repos: [{ repo, preset: 'contribute' }],
        checkoutActionsWrite: true,
      });
      const downgrade = {
        ...body,
        expectedRevision: 2,
        repos: [{ repo, preset: 'read' }],
      };
      expect(
        (await call(path, { login, method: 'PUT', body: downgrade })).status,
      ).toBe(400);
      expect(
        (
          await call(path, {
            login,
            method: 'PUT',
            body: { ...downgrade, checkoutActionsWrite: false },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await call(path, {
            login,
            method: 'PUT',
            body: {
              expectedRevision: 3,
              repos: [],
              checkoutActionsWrite: false,
            },
          })
        ).status,
      ).toBe(200);
    });
  });

  test('guardrails require superadmin and keep audited revisions under concurrent edits', async () => {
    const { call, settings, settingsStore } = await mount({ owner: true });
    const path = '/api/admin/settings/guardrails';
    const change = (body: unknown, login = ADMIN) =>
      call(path, { method: 'PATCH', body, login });
    for (const login of [OTHER_OP, KID]) {
      expect((await call(path, { login })).status).toBe(403);
      expect(
        (await change({ expectedRevision: 0, text: 'Blocked' }, login)).status,
      ).toBe(403);
    }
    const initial = await call(path);
    expect(initial.headers.get('cache-control')).toBe('no-store');
    expect(await initial.json()).toEqual({
      revision: 0,
      defaultText: expect.any(String),
      policyDefaults: {
        core: expect.stringContaining('Never expose'),
        vault: expect.stringContaining('GitOps'),
      },
      text: null,
      history: [],
    });
    expect((await change({ expectedRevision: 0, text: ' ' })).status).toBe(400);
    expect((await change({ expectedRevision: 0, rollbackTo: 99 })).status).toBe(
      404,
    );
    expect(
      (await change({ expectedRevision: 0, text: '  Verify results.  ' }))
        .status,
    ).toBe(200);
    const results = await Promise.all([
      change({ expectedRevision: 1, text: 'Second policy' }),
      change({ expectedRevision: 1, text: 'Different policy' }),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect((await change({ expectedRevision: 1, rollbackTo: 1 })).status).toBe(
      409,
    );
    const rollback = await change({ expectedRevision: 2, rollbackTo: 1 });
    expect(rollback.status).toBe(200);
    const state = await rollback.json();
    expect(state).toMatchObject({ revision: 3, text: 'Verify results.' });
    expect(
      state.history.map(({ revision }: { revision: number }) => revision),
    ).toEqual([3, 2, 1]);
    expect(state.history[0]).toMatchObject({
      actor: 'jo',
      at: expect.any(Number),
      rollbackTo: 1,
    });
    expect(settings.get().agentGuardrails).toBe('Verify results.');
    const restarted = new PostgresSettingsStore(database().sql, clock);
    expect(await restarted.readGuardrails()).toEqual({
      revision: state.revision,
      text: state.text,
      history: state.history,
    });
    expect((await settingsStore.readAll()).agentGuardrails).toBe(
      'Verify results.',
    );
    expect((await change({ expectedRevision: 3, rollbackTo: 0 })).status).toBe(
      200,
    );
    expect(settings.get().agentGuardrails).toBeNull();
    const policy = { core: 'Custom baseline', vault: 'Custom vault' };
    expect(
      (await change({ expectedRevision: 4, text: null, policy })).status,
    ).toBe(200);
    expect((await settingsStore.readAll()).agentPolicy).toEqual(policy);
    expect(
      (await change({ expectedRevision: 5, text: 'New global' })).status,
    ).toBe(200);
    expect(settings.get().agentPolicy).toEqual(policy);
    expect((await change({ expectedRevision: 6, rollbackTo: 1 })).status).toBe(
      200,
    );
    expect(settings.get().agentPolicy).toBeNull();
    expect((await change({ expectedRevision: 7, rollbackTo: 5 })).status).toBe(
      200,
    );
    expect(settings.get().agentPolicy).toEqual(policy);
  });

  test.each([false, true])(
    'only a versioned owner edit enables direct Disco publishing (reader: %s)',
    async (radio) => {
      const { admin, call, people, agents } = await mount({
        owner: true,
        radio,
      });
      const owner = people.get('jo')!;
      const id = 'disco-studio';
      await admin.saveScopedAgent!(owner, id, {
        tools: [],
        readonlySubagents: false,
      });
      const endpoint = `/api/admin/agents/${id}/versions`;
      const login = 'owner@example.test';
      const { revision, live } = (await (
        await call(endpoint, { login })
      ).json()) as { revision: number; live: object };
      const definition = { ...live, radioPublishing: true };
      const publish = (login: string) =>
        call(endpoint, {
          login,
          method: 'POST',
          body: { action: 'publish', expected: revision, definition },
        });
      expect((await publish(ADMIN)).status).toBe(403);
      expect(
        (
          await call(`/api/admin/agents/${id}`, {
            login,
            method: 'PUT',
            body: definition,
          })
        ).status,
      ).toBe(403);
      expect((await publish(login)).status).toBe(radio ? 200 : 400);
      expect(agents.profiles.get(id)?.radioPublishing).toBe(
        radio ? true : undefined,
      );
      if (radio) {
        await expect(
          admin.saveScopedAgent!(owner, id, { prompt: 'replacement' }),
        ).rejects.toThrow();
        expect(agents.profiles.get(id)?.radio).toBeUndefined();
      }
    },
  );
  test('only the owner may opt the dedicated scoped studio into content publishing', async () => {
    const { admin, people, agents } = await mount({ owner: true, radio: true });
    const person = people.get('jo')!;
    const save = (name: string, tools: string[], readonlySubagents = false) =>
      admin.saveScopedAgent!(person, name, { tools, readonlySubagents });
    await expect(save('another', ['radio_folly'])).rejects.toThrow();
    await expect(
      save('disco-studio', ['radio_folly', 'read']),
    ).rejects.toThrow();
    await expect(save('disco-studio', ['radio_folly'], true)).rejects.toThrow();
    await save('disco-studio', ['radio_folly']);
    expect(admin.isScopedAgent?.('disco-studio')).toBe(true);
    expect(agents.profiles.get('disco-studio')).toMatchObject({
      radio: true,
      tools: { base: [], mcp: [], subagents: false },
      grants: { ssh: false, github: false, kthxSites: false },
    });
    await save('disco-studio', []);
    expect(agents.profiles.get('disco-studio')?.radio).toBeUndefined();
  });
  test('scoped Crew edits cannot enable unconfigured tools or bypass operator grants', async () => {
    const voice = 'elevenlabs_creative_list_voices';
    const { admin, people, settings } = await mount({
      owner: true,
      mcpInventory: [voice],
    });
    const person = people.get('jo')!;
    await admin.saveScopedAgent!(person, 'disco', { prompt: 'Music' });
    const definition = {
      ...settings.get().agentRoster!.entries.disco!.definition,
      tools: ['read', voice, 'site_create'],
    };
    await expect(
      admin.saveScopedAgent!(person, 'disco', {
        tools: definition.tools,
      } as never),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      admin.saveAgent!('disco', definition, false),
    ).rejects.toMatchObject({ status: 400 });
    await admin.saveAgent!('disco', definition, true);
    expect(admin.isScopedAgent?.('disco')).toBe(true);
    await expect(
      admin.saveScopedAgent!(person, 'disco', { prompt: 'Replace' }),
    ).rejects.toMatchObject({ status: 400 });
  });
  test('a linked alias does not inherit the direct installation owner turn grant', async () => {
    const { call, brain } = await mount({ owner: true });
    const seen: boolean[] = [];
    const prompt = brain.prompt.bind(brain);
    brain.prompt = (session, text, sink, turn) => {
      seen.push(!!turn.crewOwner);
      return prompt(session, text, sink, turn);
    };
    for (const login of [ADMIN, 'owner@example.test'])
      expect(
        (
          await call('/api/threads', {
            method: 'POST',
            login,
            body: { text: 'hello' },
          })
        ).status,
      ).toBe(201);
    expect(seen).toEqual([false, true]);
  });
  test('non-owner admin cannot provision', async () => {
    const { admin, people } = await mount();
    await expect(
      admin.saveScopedAgent!(people.get('jo')!, 'notes', {}),
    ).rejects.toMatchObject({ status: 403 });
  });
  test('owner provisions and verifies a persistent private agent without general tools', async () => {
    const voice = [
      'elevenlabs_creative_list_voices',
      'elevenlabs_creative_generate_speech',
      'elevenlabs_creative_generate_in_flow',
      'elevenlabs_creative_get_flow_run_status',
      'elevenlabs_creative_get_flow_node_types',
      'elevenlabs_creative_get_model_guide',
      'elevenlabs_creative_get_flow',
      'elevenlabs_creative_show_flow_results',
      'elevenlabs_account_get_usage',
    ];
    const inventory = [...voice];
    const { admin, people, settings, agents, threads, log } = await mount({
      owner: true,
      mcpInventory: inventory,
      agentRemoval: {
        busy: () => false,
        scheduled: async () => false,
        pause: (_, f) => f(),
        sites: {
          listSites: async () => {
            throw Error();
          },
          setOwner: async () => {
            throw Error();
          },
          revokeToken: async () => {
            throw Error();
          },
        },
      },
    });
    const { command } = await import('../src/crew-mcp.ts');
    const automations = new Automations({
      profiles: agents.profiles,
      store: new PostgresAutomationStore(database().sql),
      models: [FALLBACK],
      threads,
      clock,
      log,
      admin: (id) => people.get(id),
      isScopedAgent: admin.isScopedAgent,
    });
    const person = people.get('jo')!;
    const access = {
      admin,
      person,
      automations,
      profiles: agents.profiles,
      preview: () => ({
        identity: 'disco-agent@kthx.dev',
        tools: admin.scopedOptions!(person).tools,
      }),
    };
    const create = (id: string, settings: unknown) =>
      command(access, 'kthx_crewSaveAgent', { id, settings });
    await create('helper', {});
    const specialists = Object.fromEntries(
      ['music', 'lyrics', 'editing', 'production', 'mix', 'quality'].map(
        (id) => [
          id,
          { description: id, baseRole: 'researcher', model: FALLBACK },
        ],
      ),
    );
    await create('disco', { specialists });
    agents.loadRoster((await settings.load(true)).agentRoster!);
    const patch = {
      tools: [...voice, 'site_read_files', 'site_create', 'site_write_files'],
      sandboxPool: 'primary',
      defaultModel: FALLBACK,
      teammates: ['helper'],
      turnMinutes: 1,
    };
    await create('disco', patch);
    await create('disco', { prompt: 'Next' });
    expect(agents.profiles.get('disco')).toMatchObject({
      defaultModel: FALLBACK,
      privateMcp: voice,
      teammates: ['helper'],
      specialists,
      budget: { turnMinutes: 1 },
      sandbox: { pool: 'primary' },
      tools: { mcp: [], subagents: 'readonly' },
    });
    const schedule = {
      title: 'Music',
      prompt: 'Draft an idea',
      profile: 'disco',
      enabled: false,
      model: FALLBACK,
      schedule: { time: '08:00', timezone: 'UTC', weekday: null },
    };
    const saved = await command(access, 'kthx_crewSaveAutomation', schedule);
    expect(await command(access, 'kthx_crewList', {})).toMatchObject({
      automations: [
        { ...saved, profile: 'disco', model: FALLBACK, enabled: false },
      ],
    });
    const verify = () =>
      command(access, 'kthx_crewVerifyAgent', { id: 'disco' });
    expect(await verify()).toMatchObject({
      settings: { ...patch, specialists, prompt: 'Next' },
      unavailableTools: [],
    });
    expect(
      (await settings.load(true)).agentRoster?.entries.disco?.definition,
    ).toMatchObject({
      defaultModel: FALLBACK,
      teammates: ['helper'],
      specialists,
    });
    expect(agents.profiles.get('disco')?.siteAccess).toBeUndefined();
    inventory.pop();
    expect(await verify()).toMatchObject({
      unavailableTools: ['elevenlabs_account_get_usage'],
    });
    expect(admin.scopedOptions?.(access.person).tools).not.toContain(
      'elevenlabs_account_get_usage',
    );
    for (const tool of [
      '*',
      'elevenlabs_*',
      'site_*',
      'subagent_*',
      'bash',
      'kthx_crewSaveAgent',
      'elevenlabs_account_get_usage',
    ])
      await expect(create('bad', { tools: [tool] })).rejects.toThrow();
    for (const input of [
      {
        specialists: { bad: { baseRole: 'implementer', description: 'Write' } },
      },
      { turnMinutes: 99999 },
      { turnsPerThread: 1 },
      { sandboxPool: 'admin' },
      { siteAccess: {} },
      { tools: ['site_read_files'], sourceSite: 'radio' },
      { tools: ['site_write_files'], siteAccess: { maxRole: 'editor' } },
      { teammates: ['operator'] },
    ])
      await expect(create('bad', input)).rejects.toThrow();
    await create('disco', { tools: ['site_read_files', 'site_write_files'] });
    expect(agents.profiles.get('disco')?.privateSiteTools).toEqual([
      'site_read_files',
      'site_write_files',
    ]);
    await create('disco', {
      tools: [],
      readonlySubagents: false,
    });
    expect(admin.scopedSettings?.('disco')).toMatchObject({
      tools: [],
      readonlySubagents: false,
    });
  });
  test('scoped agent writes persist safe defaults and reject privilege changes', async () => {
    const { admin, people, settings } = await mount({ owner: true });
    const operator = people.get('jo')!;
    const save = admin.saveScopedAgent!;
    expect(admin.isScopedAgent?.('operator')).toBe(false);
    expect(admin.isScopedAgent?.('notes')).toBe(false);
    expect(admin.isScopedAgent?.('investigator')).toBe(false);
    const defaults = {
      researcher: { maxTurns: 4, instructions: 'Read first' },
    };
    await save(operator, 'notes', {
      displayName: 'Notes',
      prompt: 'Summarize notes',
      subagentDefaults: defaults,
    });
    expect(settings.get().agentRoster?.entries.notes).toMatchObject({
      capabilities: {
        grants: {
          kube: null,
          github: false,
          ssh: false,
          talos: false,
          kthxSites: false,
          switchboard: false,
          vault: false,
        },
        tools: { mcp: [], subagents: 'readonly', worktree: false },
      },
      definition: {
        prompt: 'Summarize notes',
        subagentDefaults: defaults,
        tools: ['read', 'subagent_*'],
        repositories: [],
        setup: '',
      },
    });
    const sprite = {
      role: 'Wizard',
      body: 'Cat',
      color: 'Mint',
      seed: 42,
    } as const;
    await admin.saveAgent!('notes', {
      ...settings.get().agentRoster!.entries.notes!.definition,
      sprite,
      teammates: [],
      communication: {
        verbosity: 'concise',
        instructions: 'Lead with the result.',
      },
      webNarration: false,
      sitePalette: false,
    });
    await expect(
      save(operator, 'notes', { sprite } as never),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      save(operator, 'notes', { teammates: ['operator'] } as never),
    ).rejects.toMatchObject({ status: 400 });
    await save(operator, 'notes', { prompt: 'Updated notes' });
    expect(
      settings.get().agentRoster?.entries.notes?.definition.sprite,
    ).toEqual(sprite);
    expect(settings.get().agentRoster?.entries.notes?.definition).toMatchObject(
      {
        communication: {
          verbosity: 'concise',
          instructions: 'Lead with the result.',
        },
        webNarration: false,
        sitePalette: false,
      },
    );
    expect(
      settings.get().agentRoster?.entries.notes?.definition.subagentDefaults,
    ).toEqual(defaults);
    const persisted = await settings.load(true);
    expect(persisted.agentRoster?.entries.notes?.definition.teammates).toEqual(
      [],
    );
    expect(admin.isScopedAgent?.('notes')).toBe(true);
    expect(persisted.agentRoster?.entries.notes?.definition.prompt).toBe(
      'Updated notes',
    );
    await expect(save(people.get('kid')!, 'another', {})).rejects.toMatchObject(
      { status: 403 },
    );
    await expect(save({ ...operator }, 'another', {})).rejects.toMatchObject({
      status: 403,
    });
    await expect(save(operator, 'operator', {})).rejects.toMatchObject({
      status: 403,
    });
    await expect(save(operator, 'investigator', {})).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      save(operator, 'notes', { setup: 'echo unsafe' } as never),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      save(operator, 'notes', {
        repositories: [{ name: 'lab/infra', access: 'read-write' }],
      } as never),
    ).rejects.toMatchObject({ status: 400 });
    await expect(save(operator, 'automation-worker', {})).rejects.toMatchObject(
      { status: 400 },
    );
    expect(settings.get().agentRoster?.entries.another).toBeUndefined();
  });

  async function linkedRoster() {
    const { call, settings } = await mount({ fixtureAgents: true });
    const source = settings.get().agentRoster!.entries.source!.definition;
    const version = async () =>
      (await (await call('/api/admin/agents')).json()).linksRevision as string;
    const post = (
      id: string,
      definition: unknown,
      linksRevision: string,
      expected?: number,
    ) =>
      call(`/api/admin/agents/${id}/versions`, {
        method: 'POST',
        body: {
          action: expected === undefined ? 'create' : 'publish',
          definition,
          expected,
          linksRevision,
        },
      });
    return { settings, source, version, post };
  }

  test('linked blocks pin published values without propagating writes or granting tools', async () => {
    const { settings, source, version, post } = await linkedRoster();
    const first = await version();
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    const target = {
      prompt: source.prompt,
      setup: '',
      repositories: [],
      tools: [],
      skills: [],
    };
    const link = (prompt: string) => ({
      ...target,
      links: { instructions: { source: 'source', base: { prompt } } },
    });
    const pinned = link(source.prompt);
    expect((await post('notes', link('invented'), first)).status).toBe(409);
    expect(
      (
        await post(
          'notes',
          {
            ...target,
            links: {
              instructions: {
                source: 'source',
                base: { prompt: source.prompt, tools: ['read'] },
              },
            },
          },
          first,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await post(
          'notes',
          {
            ...target,
            links: {
              instructions: {
                source: 'notes',
                base: { prompt: source.prompt },
              },
            },
          },
          first,
        )
      ).status,
    ).toBe(409);
    expect((await post('notes', pinned, first)).status).toBe(200);
    const second = await version();
    expect(second).not.toEqual(first);
    const updated = { ...source, prompt: 'A new shared instruction' };
    expect((await post('source', updated, first, 0)).status).toBe(409);
    expect((await post('source', updated, second, 0)).status).toBe(200);
    expect(settings.get().agentRoster!.entries.notes!.definition).toMatchObject(
      pinned,
    );
    expect((await post('second', pinned, second)).status).toBe(409);
    expect(
      (await post('notes', { ...pinned, prompt: 'local edit' }, second, 1))
        .status,
    ).toBe(200);
    expect(
      (
        await post(
          'notes',
          { ...link(updated.prompt), prompt: 'local edit' },
          second,
          2,
        )
      ).status,
    ).toBe(200);
    expect(
      (await settings.load(true)).agentRoster!.entries.notes!.definition,
    ).toMatchObject({
      prompt: 'local edit',
      tools: [],
      links: {
        instructions: { source: 'source', base: { prompt: updated.prompt } },
      },
    });
    expect((await post('notes', target, second, 3)).status).toBe(200);
    expect(await version()).toEqual(first);
    expect(settings.get().agentRoster!.entries.source!.definition.prompt).toBe(
      updated.prompt,
    );
  });

  test('partial review keeps the local persona when the source removes it and publishes only the new prompt', async () => {
    const { settings, source, version, post } = await linkedRoster();
    const initial = { ...source, persona: 'Source persona' };
    const first = await version();
    expect((await post('source', initial, first, 0)).status).toBe(200);
    const pinned = AgentDefinitionSchema.parse({
      ...linkedBlockPatch({}, 'instructions', {
        id: 'source',
        definition: initial,
      }),
      persona: 'Local persona',
      tools: [],
      skills: [],
      repositories: [],
      setup: '',
    });
    expect((await post('notes', pinned, first)).status).toBe(200);
    const revision = await version();
    const updated = { ...source, prompt: 'New prompt' };
    expect((await post('source', updated, revision, 2)).status).toBe(200);
    const before = settings.get().agentRoster!.entries.notes!;
    expect(before.definition).toEqual(pinned);
    const reviewed = {
      ...before.definition,
      ...linkedBlockPatch(
        before.definition,
        'instructions',
        { id: 'source', definition: updated },
        ['prompt'],
      ),
    };
    expect((await post('notes', reviewed, revision, 1)).status).toBe(200);
    const saved = (await settings.load(true)).agentRoster!.entries.notes!;
    expect(saved.capabilities).toEqual(before.capabilities);
    expect(saved.definition).toStrictEqual({
      prompt: 'New prompt',
      persona: 'Local persona',
      tools: [],
      skills: [],
      repositories: [],
      setup: '',
      links: {
        instructions: { source: 'source', base: { prompt: 'New prompt' } },
      },
    });
    expect((await post('another', pinned, revision)).status).toBe(409);
    expect((await post('notes', pinned, revision, 2)).status).toBe(200);
  });

  const playgroundOptions = {
    models: [FALLBACK],
    maxMessages: 21,
    maxCharacters: 16000,
  };
  const playgroundPath = '/api/admin/agents/source/playground';
  const draftInput = {
    model: FALLBACK,
    definition: {
      prompt: 'Only a test',
      tools: [],
      skills: [],
      repositories: [],
      setup: '',
    },
    messages: [{ role: 'user', text: 'Preview' }],
  };
  const playgroundReply = {
    model: FALLBACK,
    text: 'Answer',
    inputTokens: 5,
    outputTokens: 3,
    costUsd: null,
  };

  test('playground is hidden from ordinary operator admins', async () => {
    let runs = 0;
    const { call } = await mount({
      fixtureAgents: true,
      playground: {
        options: playgroundOptions,
        async run() {
          runs++;
          return playgroundReply;
        },
      },
    });
    expect(
      (await (await call('/api/admin/agents')).json()).playground,
    ).toBeUndefined();
    expect(
      (await call(playgroundPath, { method: 'POST', body: draftInput })).status,
    ).toBe(403);
    expect(runs).toBe(0);
  });

  test('playground requires explicit same-origin superadmin requests, bounds calls and leaves the live roster untouched', async () => {
    let runs = 0;
    const { call, settings } = await mount({
      fixtureAgents: true,
      owner: true,
      playground: {
        options: playgroundOptions,
        async run() {
          runs++;
          return playgroundReply;
        },
      },
    });
    const before = JSON.stringify(settings.get().agentRoster);
    expect((await (await call('/api/admin/agents')).json()).playground).toEqual(
      playgroundOptions,
    );
    const send = { method: 'POST', body: draftInput };
    expect((await call(playgroundPath, { ...send, origin: null })).status).toBe(
      403,
    );
    expect((await call(playgroundPath, { ...send, login: KID })).status).toBe(
      403,
    );
    for (const patch of [
      { model: 'unknown/forbidden' },
      { tools: [] },
      { messages: [{ role: 'system', text: 'no' }] },
      { definition: { ...draftInput.definition, tools: ['invalid_tool'] } },
    ]) {
      expect(
        (
          await call(playgroundPath, {
            ...send,
            body: { ...draftInput, ...patch },
          })
        ).status,
      ).toBe(400);
    }
    expect(runs).toBe(0);
    for (let i = 0; i < 12; i++) {
      const result = await call(playgroundPath, send);
      expect(result.status).toBe(200);
      expect(result.headers.get('cache-control')).toBe('no-store');
      expect(await result.json()).toEqual(playgroundReply);
    }
    expect((await call(playgroundPath, send)).status).toBe(429);
    expect(runs).toBe(12);
    await clock.advance(60001);
    expect((await call(playgroundPath, send)).status).toBe(200);
    expect(JSON.stringify(settings.get().agentRoster)).toBe(before);
  });

  test('playground rejects overlapping runs and does not reflect provider errors', async () => {
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const { call } = await mount({
      owner: true,
      fixtureAgents: true,
      playground: {
        options: playgroundOptions,
        async run() {
          started.resolve();
          await finish.promise;
          throw Error('provider diagnostics');
        },
      },
    });
    const send = { method: 'POST', body: draftInput };
    const first = call(playgroundPath, send);
    try {
      await started.promise;
      expect((await call(playgroundPath, send)).status).toBe(429);
    } finally {
      finish.resolve();
    }
    const result = await first;
    expect(result.status).toBe(503);
    expect(await result.text()).not.toContain('provider diagnostics');
    expect((await call(playgroundPath, send)).status).toBe(503);
  });
  test('scoped site settings agree across the editor, version history and publish', async () => {
    const { call, agents, settings, settingsStore } = await mount({
      owner: true,
      fixtureAgents: true,
    });
    const roster = settings.get().agentRoster!;
    const definition = {
      ...roster.entries.source!.definition,
      tools: ['site_read_files', 'site_write_files'],
      siteAccess: { allowedSites: ['notes'], maxRole: 'viewer' as const },
    };
    await settingsStore.write('agentRoster', {
      ...roster,
      entries: {
        ...roster.entries,
        studio: { capabilities: scopedCapabilities(), definition },
      },
    });
    agents.loadRoster((await settings.load(true)).agentRoster!);
    const path = '/api/admin/agents/studio/versions';
    const catalogue = await (await call('/api/admin/agents')).json();
    const editor = catalogue.agents.find(
      (a: { id: string }) => a.id === 'studio',
    ).definition;
    const versions = await (await call(path)).json();
    expect(editor).not.toHaveProperty('siteAccess');
    expect(versions.live).toEqual(editor);
    const publish = () =>
      call(path, {
        method: 'POST',
        body: {
          action: 'publish',
          expected: versions.revision,
          definition: { ...editor, prompt: 'New instructions' },
        },
      });
    expect((await publish()).status).toBe(200);
    expect((await publish()).status).toBe(409);
    const after = await (await call(path)).json();
    expect(after.live).toEqual({ ...editor, prompt: 'New instructions' });
    expect(after.history[1].definition).toEqual(editor);
    expect(
      (await settingsStore.readAgentVersions('studio')).history[1]?.definition,
    ).toEqual(definition);
  });
  test('draft history is private to managers and publishing requires a fresh revision', async () => {
    const { call, settings } = await mount({ fixtureAgents: true });
    const path = '/api/admin/agents/source/versions';
    const current = () =>
      settings.get().agentRoster!.entries.source!.definition;
    const live = current();
    const definition = { ...live, prompt: 'Proposed instructions' };
    const change = (action: string, expected?: number) =>
      call(path, {
        method: 'POST',
        body: { action, expected, label: 'Review 1', definition },
      });
    expect((await call(path, { login: KID })).status).toBe(403);
    expect(
      (
        await call(path, {
          method: 'POST',
          login: KID,
          body: { action: 'draft', expected: 0, definition },
        })
      ).status,
    ).toBe(403);
    expect((await call(path)).headers.get('cache-control')).toBe('no-store');
    expect((await change('publish')).status).toBe(400);
    expect((await change('create')).status).toBe(409);
    const results = await Promise.all([change('draft', 0), change('draft', 0)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(current()).toEqual(live);
    const draft = await (await call(path)).json();
    expect(draft.live.prompt).toBe(live.prompt);
    expect(draft.history[0]).toMatchObject({
      kind: 'draft',
      label: 'Review 1',
      definition: { prompt: definition.prompt },
    });
    expect(draft.history[1]).toMatchObject({
      kind: 'published',
      definition: { prompt: live.prompt },
    });
    expect((await change('publish', 0)).status).toBe(409);
    expect((await change('publish', draft.revision)).status).toBe(200);
    expect(current().prompt).toBe(definition.prompt);
    const published = await (await call(path)).json();
    expect(published.history[0].kind).toBe('published');
    expect((await change('draft', draft.revision)).status).toBe(409);
    expect(
      (
        await call(path, {
          method: 'POST',
          body: {
            action: 'publish',
            expected: published.revision,
            definition: { ...definition, tools: ['invalid_tool'] },
          },
        })
      ).status,
    ).toBe(400);
    expect((await (await call(path)).json()).revision).toBe(published.revision);
  });
  test('serves setting help without copying saved agent configuration into it', async () => {
    const { call } = await mount({ fixtureAgents: true });
    const catalogue = await call('/api/admin/agents');
    expect(catalogue.status).toBe(200);
    const data = await catalogue.json();
    const permissions = data.agents.find(
      (a: { id: string }) => a.id === 'source',
    ).permissions;
    expect(permissions.eligible).toBe(true);
    expect(permissions.ceiling).toContain('GitHub');
    expect(permissions.effective).not.toContain('GitHub');
    expect(Object.keys(permissions).sort()).toEqual([
      'ceiling',
      'effective',
      'eligible',
    ]);
    expect(data.settings).toMatchObject({
      maxTurns: { min: 1, max: 80 },
      githubPolicy: { label: 'GitHub grants' },
    });
    expect(JSON.stringify(data.settings)).not.toContain('Keep this prompt');
  });

  test('loads the V4 roster, preserving overrides and retired identities', async () => {
    const { call, settings } = await mount({
      fixtureAgents: true,
    });
    const imported = settings.get().agentRoster;
    expect(imported?.entries.operator).toMatchObject({
      capabilities: { grants: { kube: 'admin' }, workspace: 'deployment' },
      definition: { prompt: 'Keep this prompt', tools: ['read'] },
    });
    expect(imported?.entries.investigator).toBeUndefined();
    expect(imported?.retired).toEqual(
      expect.arrayContaining([
        'investigator',
        'builder',
        'default',
        'responder',
        'dreamer',
      ]),
    );
    expect(imported?.defaultAgent).toBe('operator');
    const definition = imported?.entries.operator?.definition;
    if (!definition) throw new Error('operator was not imported');
    const path = '/api/admin/agents/operator';
    expect(
      (
        await call(path, {
          method: 'PUT',
          body: {
            ...definition,
            displayName: 'Lab operator',
            preset: 'builder',
          },
        })
      ).status,
    ).toBe(400);
    const saved = await call(path, { method: 'PUT', body: definition });
    expect(saved.status).toBe(400);
    expect((await call(path + '/versions')).status).toBe(404);
    const catalogue = await (await call('/api/admin/agents')).json();
    expect(catalogue.agents.map(({ id }: { id: string }) => id)).toEqual([
      'source',
    ]);
    const overview = await (await call('/api/admin/overview')).json();
    expect(overview).not.toHaveProperty('limits');
    const { targets } = await (await call('/api/admin/people')).json();
    expect(targets).toEqual([expect.objectContaining({ key: 'source' })]);

    const reloaded = await settings.load(true);
    expect(reloaded.agentRoster?.entries.operator?.definition).toEqual(
      definition,
    );
    expect(reloaded.agentRoster?.entries.investigator).toBeUndefined();
  });

  for (const key of [
    'agentRoster',
    'agentRosterV1',
    'agentRosterV2',
    'agentRosterV3',
    'agentDefinitions',
    'retiredAgentIds',
  ])
    test('refuses bootstrap over ' + key, async () => {
      const { sql } = database();
      const store = new PostgresSettingsStore(sql);
      await sql`INSERT INTO mate_settings (key,value,updated_at) VALUES (${key},'invalid',42)`;
      await expect(
        store.initializeAgentRoster(() => fixtureRoster({}, [])),
      ).rejects.toThrow('agentRosterV4');
      expect((await store.readAll()).agentRoster).toBeUndefined();
      const current = fixtureRoster({}, []);
      await store.write('agentRoster', current);
      expect(
        await store.initializeAgentRoster(() => {
          throw Error('unexpected bootstrap');
        }),
      ).toEqual(current);
      expect((await store.readAll()).agentRoster).toEqual(current);
    });

  test('checks ownership on the server, hands off sites, and reserves retired identities', async () => {
    const subject = 'notes-agent@kthx.dev';
    let owner = subject;
    let unavailable = false;
    let busy = false;
    let scheduled = false;
    const revoked: string[] = [];
    const { call, settingsStore } = await mount({
      agentRemoval: {
        busy: () => busy,
        scheduled: async () => scheduled,
        pause: (_id, action) => action(),
        sites: {
          async listSites(caller, scope, after) {
            expect(caller).toMatchObject({ ownerLogin: ADMIN, role: 'admin' });
            expect(scope).toBe('all');
            if (unavailable) throw new Error('kthx unavailable');
            return after
              ? {
                  items: [
                    {
                      name: 'notes-site',
                      owner,
                      url: 'https://notes-site.kthx.dev',
                      deployed: null,
                      visibility: 'private',
                    },
                  ],
                  next: null,
                }
              : { items: [], next: 'second-page' };
          },
          async setOwner(_caller, name, recipient, expected) {
            expect(name).toBe('notes-site');
            expect(expected).toBe(owner);
            owner = recipient;
            return {
              name,
              owner,
              url: 'https://notes-site.kthx.dev',
              visibility: 'private',
              generation: '2',
            };
          },
          async revokeToken(_caller, input) {
            revoked.push(input.subject ?? '');
            return { revoked: 1 };
          },
        },
      },
    });
    const path = '/api/admin/agents/notes';
    const definition = {
      prompt: '',
      tools: null,
      skills: null,
      repositories: [],
      setup: '',
    };
    const remove = () => call(path, { method: 'DELETE' });
    expect((await call(path, { method: 'PUT', body: definition })).status).toBe(
      200,
    );
    expect((await call(path, { method: 'DELETE', login: KID })).status).toBe(
      403,
    );
    expect(await (await call(path)).json()).toMatchObject({
      owner: subject,
      sites: ['notes-site'],
    });
    expect((await remove()).status).toBe(409);
    expect(
      (
        await call(path, {
          method: 'POST',
          body: { site: 'notes-site', recipient: 'unknown@example.com' },
        })
      ).status,
    ).toBe(400);
    expect(revoked).toEqual([]);
    const transfer = await call(path, {
      method: 'POST',
      body: { site: 'notes-site', recipient: ADMIN },
    });
    expect(transfer.status).toBe(200);
    expect(await transfer.json()).toMatchObject({ sites: [] });
    expect(owner).toBe(ADMIN);
    unavailable = true;
    expect((await remove()).status).toBe(503);
    unavailable = false;
    busy = true;
    expect((await remove()).status).toBe(409);
    expect(revoked).toEqual([]);
    busy = false;
    scheduled = true;
    expect((await remove()).status).toBe(409);
    scheduled = false;
    expect(
      (await call('/api/admin/agents/operator', { method: 'DELETE' })).status,
    ).toBe(404);
    const deleted = await remove();
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).not.toMatchObject({
      agents: expect.arrayContaining([
        expect.objectContaining({ id: 'notes' }),
      ]),
    });
    expect(revoked).toEqual([subject]);
    expect(await settingsStore.readAll()).toMatchObject({
      agentRoster: { retired: expect.arrayContaining(['notes']) },
    });
    expect((await call(path, { method: 'PUT', body: definition })).status).toBe(
      400,
    );
    expect(
      (
        await call('/api/admin/agents/notes-agent', {
          method: 'PUT',
          body: definition,
        })
      ).status,
    ).toBe(400);
  });

  test('analytics limits links to readable web conversations, even for the owner', async () => {
    const { call, rows } = await mount({
      fixtureAgents: true,
      owner: true,
      analytics: async (_days, viewer) => {
        expect(viewer.publications).toBe(true);
        expect([...viewer.threads]).toEqual([['web:mine', 'mine']]);
        return { from: 0, to: 1, turns: [], children: [] };
      },
    });
    await rows.create(webRef('mine'), 'operator', 'jo');
    await rows.create(webRef('hidden'), 'operator', 'alex');
    await rows.create(
      { channel: 'discord', thread: 'external', chat: 'channel' },
      'operator',
      'jo',
    );
    expect((await call('/api/admin/analytics')).status).toBe(200);
  });

  test('only Crew admins can read a bounded, uncached usage report', async () => {
    const reads: number[] = [];
    const { call } = await mount({
      analytics: async (days) => {
        reads.push(days);
        if (days === 30) throw Error('offline');
        return { from: 0, to: 1, turns: [], children: [] };
      },
    });
    const path = '/api/admin/analytics';
    expect((await call(path, { login: OTHER_OP })).status).toBe(403);
    expect((await call(path, { login: KID })).status).toBe(403);
    expect((await call(`${path}?days=31`)).status).toBe(400);
    expect(reads).toEqual([]);
    const report = await call(path);
    expect(report.status).toBe(200);
    expect(report.headers.get('cache-control')).toBe('no-store');
    expect((await call(`${path}?days=30`)).status).toBe(503);
    expect(reads).toEqual([3, 30]);
  });

  test('restricts the live sandbox inventory to Crew admins', async () => {
    const sandboxes = [
      {
        name: 'warm-spare',
        threadId: null,
        profile: 'operator',
        runtime: 'runc',
        ready: true,
      },
    ];
    let reads = 0;
    const { call } = await mount({
      sandboxInventory: async () => {
        if (++reads === 2) throw new Error('Kubernetes unavailable');
        return sandboxes;
      },
    });
    const path = '/api/admin/sandboxes';
    expect((await call(path, { login: OTHER_OP })).status).toBe(403);
    expect((await call(path, { login: KID })).status).toBe(403);
    expect(reads).toBe(0);
    const result = await call(path);
    expect(result.status).toBe(200);
    expect(result.headers.get('cache-control')).toBe('no-store');
    expect(await result.json()).toEqual({ sandboxes });
    expect((await call(path)).status).toBe(503);
  });

  test('gates admin routes to admins and exposes person.admin on /api/me', async () => {
    const { call } = await mount();
    const adminMe = (await (await call('/api/me')).json()) as {
      person: { admin: boolean };
    };
    expect(adminMe.person.admin).toBe(true);

    const otherOpMe = (await (
      await call('/api/me', { login: OTHER_OP })
    ).json()) as { person: { admin: boolean } };
    expect(otherOpMe.person.admin).toBe(false);

    const kidMe = (await (await call('/api/me', { login: KID })).json()) as {
      person: { admin: boolean };
    };
    const capacity = await call('/api/admin/capacity');
    expect(capacity.headers.get('cache-control')).toBe('no-store');
    expect(await capacity.json()).toEqual({ turns: [], workers: [] });
    expect((await call('/api/admin/capacity', { login: KID })).status).toBe(
      403,
    );
    expect(kidMe.person.admin).toBe(false);

    expect(
      (await call('/api/admin/overview', { login: OTHER_OP })).status,
    ).toBe(403);
    expect((await call('/api/admin/overview', { login: KID })).status).toBe(
      403,
    );
    expect(
      (
        await call('/api/admin/settings', {
          method: 'PATCH',
          body: { voiceTranscripts: true },
          origin: 'https://evil.example',
        })
      ).status,
    ).toBe(403);

    const overviewRes = await call('/api/admin/overview');
    expect(overviewRes.status).toBe(200);
    const overview = (await overviewRes.json()) as {
      providers: {
        codex: { enabled: boolean; signIn: { state: string } };
      };
      channels: { web: { enabled: boolean } };
      system: { storeUp: boolean; githubConfigured: boolean };
    };
    expect(overview.providers.codex.enabled).toBe(true);
    expect(overview.providers.codex.signIn.state).toBe('none');
    expect(overview.providers).toMatchObject({
      opencodeGo: { configured: false, readable: false, models: [] },
    });
    expect(overview.channels.web.enabled).toBe(true);
    expect(overview.channels).not.toHaveProperty('slack');
    expect(overview.system.storeUp).toBe(true);
    expect(overview.system.githubConfigured).toBe(true);
  });

  test('runs OpenAI Codex device-code login, test, pause/resume and logout from the web API', async () => {
    const { call, settingsStore } = await mount();
    globalThis.fetch = openai.fetch as unknown as typeof fetch;

    const gate = Promise.withResolvers<'complete' | 'pending'>();
    openai.pollGate = gate.promise;

    const startRes = await call('/api/admin/providers/openai-codex/login', {
      method: 'POST',
    });
    expect(startRes.status).toBe(200);
    const started = (await startRes.json()) as {
      codex: {
        pendingLogin: {
          state: string;
          verificationUri: string;
          userCode: string;
        } | null;
      };
    };
    expect(started.codex.pendingLogin?.state).toBe('waiting');
    expect(started.codex.pendingLogin?.userCode).toBe(USER_CODE);
    expect(started.codex.pendingLogin?.verificationUri).toContain('openai.com');

    const secondRes = await call('/api/admin/providers/openai-codex/login', {
      method: 'POST',
    });
    const second = (await secondRes.json()) as typeof started;
    expect(second.codex.pendingLogin?.userCode).toBe(USER_CODE);

    gate.resolve('complete');
    for (let i = 0; i < 40; i += 1) {
      await settle();
      const check = (await (await call('/api/admin/overview')).json()) as {
        providers: {
          codex: {
            signIn: { state: string };
            pendingLogin: unknown;
            proof: { ok: boolean } | null;
          };
        };
      };
      if (
        check.providers.codex.signIn.state === 'good' &&
        check.providers.codex.pendingLogin === null &&
        check.providers.codex.proof !== null
      ) {
        expect(check.providers.codex.proof.ok).toBe(true);
        break;
      }
      await Bun.sleep(10);
    }

    const overviewAfterLogin = (await (
      await call('/api/admin/overview')
    ).json()) as {
      providers: {
        codex: {
          signIn: { state: string };
          pendingLogin: unknown;
          proof: { ok: boolean } | null;
        };
      };
    };
    expect(overviewAfterLogin.providers.codex.signIn.state).toBe('good');
    expect(overviewAfterLogin.providers.codex.pendingLogin).toBeNull();
    expect(overviewAfterLogin.providers.codex.proof?.ok).toBe(true);

    const testRes = await call('/api/admin/providers/openai-codex/test', {
      method: 'POST',
    });
    expect(testRes.status).toBe(200);
    const tested = (await testRes.json()) as {
      codex: { proof: { ok: boolean } | null };
    };
    expect(tested.codex.proof?.ok).toBe(true);

    const pauseRes = await call('/api/admin/routing/pause', {
      method: 'POST',
      body: { minutes: 30 },
    });
    expect(pauseRes.status).toBe(200);
    const paused = (await pauseRes.json()) as {
      codex: { route: { now: { route: string; reason?: string } } };
    };
    expect(paused.codex.route.now.route).toBe('fallback');
    expect(paused.codex.route.now.reason).toBe('paused');
    await settle();
    const persistedPause = await settingsStore.readAll();
    expect(persistedPause.chatgptPausedUntil).toBe(NOON_UTC + 30 * 60_000);

    const resumeRes = await call('/api/admin/routing/resume', {
      method: 'POST',
    });
    expect(resumeRes.status).toBe(200);
    const resumed = (await resumeRes.json()) as {
      codex: { route: { now: { route: string } } };
    };
    expect(resumed.codex.route.now.route).toBe('primary');

    const logoutRes = await call('/api/admin/providers/openai-codex/logout', {
      method: 'POST',
    });
    expect(logoutRes.status).toBe(200);
    const loggedOut = (await logoutRes.json()) as {
      codex: { signIn: { state: string } };
    };
    expect(loggedOut.codex.signIn.state).toBe('none');
  });

  test('cancels a pending Codex login and reports safe errors on refusal', async () => {
    const { call } = await mount();
    globalThis.fetch = openai.fetch as unknown as typeof fetch;

    const gate = Promise.withResolvers<'complete' | 'pending'>();
    openai.pollGate = gate.promise;
    await call('/api/admin/providers/openai-codex/login', { method: 'POST' });

    const cancelRes = await call('/api/admin/providers/openai-codex/login', {
      method: 'DELETE',
    });
    expect(cancelRes.status).toBe(200);
    const cancelled = (await cancelRes.json()) as {
      codex: { pendingLogin: unknown; lastError: unknown };
    };
    expect(cancelled.codex.pendingLogin).toBeNull();
    expect(cancelled.codex.lastError).toBeNull();

    openai.pollGate = null;
    openai.usercodeStatus = 404;
    const failedRes = await call('/api/admin/providers/openai-codex/login', {
      method: 'POST',
    });
    expect(failedRes.status).toBe(200);
    const failed = (await failedRes.json()) as {
      codex: { pendingLogin: unknown; lastError: { message: string } | null };
    };
    expect(failed.codex.pendingLogin).toBeNull();
    expect(failed.codex.lastError?.message).toContain('HTTP 404');
  });

  test('persists voice restrictions but rejects agent routing and non-boolean limits', async () => {
    const { call, settingsStore } = await mount();
    const patch = (body: Record<string, unknown>) =>
      call('/api/admin/settings', { method: 'PATCH', body });
    const policy = {
      voiceConfirmTasks: true,
      voiceSharedToolsDisabled: true,
      voiceDelegationDisabled: true,
    };
    const saved = await patch(policy);
    expect(saved.status).toBe(200);
    expect((await saved.json()).settings).toMatchObject(policy);
    expect((await patch({ voiceDelegationDisabled: 'false' })).status).toBe(
      400,
    );
    expect((await patch({ voiceAgent: 'admin' })).status).toBe(400);
    expect(await settingsStore.readAll()).toMatchObject(policy);
  });

  test('/me keeps owner and usage information without quota fields', async () => {
    const { call } = await mount({ owner: true });
    const response = await call('/api/me');
    expect(response.status).toBe(200);
    const me = await response.json();
    expect(me).toMatchObject({
      person: { admin: true, owner: true, superAdmin: true },
      turnsToday: 0,
    });
    for (const key of ['dailyTurns', 'turnsPerThread', 'unlimited'])
      expect(me).not.toHaveProperty(key);
  });

  test('rejects retired turn and spend controls without writing other fields', async () => {
    const { call, settingsStore } = await mount();
    for (const retired of [
      { maxTurnsPerThread: 1 },
      { maxTurnsPerDay: null },
      { profileLimits: { operator: { turnsPerThread: 1 } } },
      { apertureBudget: { dailyUsd: 1, alertPercent: 75 } },
    ]) {
      const res = await call('/api/admin/settings', {
        method: 'PATCH',
        body: { ...retired, voiceTranscripts: true },
      });
      expect(res.status).toBe(400);
    }
    expect((await settingsStore.readAll()).voiceTranscripts).toBeUndefined();
  });

  test('persists runtime settings to Postgres and updates live handlers', async () => {
    const { call, settingsStore, getVoiceTranscripts } = await mount();
    const res = await call('/api/admin/settings', {
      method: 'PATCH',
      body: {
        voiceTranscripts: true,
      },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      settings: VoicePolicy & {
        voiceTranscripts: boolean;
        discordVoiceName: string;
        voiceTuning: import('../src/voice-tuning.ts').VoiceTuning;
        voicePrompt: string;
        defaultVoicePrompt: string;
        spaces: string[];
        dreamMemory: string;
        sandboxShape: unknown;
        defaultSandboxShape: unknown;
        sandboxPool: string | null;
        turnCap: number | null;
        sandboxCap: number | null;
      };
    };
    expect(body.settings).toEqual({
      spaces: ['ops', 'household'],
      voiceTranscripts: true,
      discordVoiceName: '',
      voiceToolsDisabled: false,
      voiceSharedToolsDisabled: false,
      voiceMcpDisabled: false,
      voicePrivateLookupsDisabled: false,
      voiceDelegationDisabled: false,
      voiceConfirmTasks: false,
      voiceTuning: {
        interruptions: true,
        eagerness: 'default',
        pace: 'default',
        replyLength: 'default',
      },
      voicePrompt: DEFAULT_VOICE_PERSONA,
      defaultVoicePrompt: DEFAULT_VOICE_PERSONA,
      dreamMemory: '# Seed memory',
      sandboxShape: DEFAULT_SHAPE,
      defaultSandboxShape: DEFAULT_SHAPE,
      sandboxPool: null,
      turnCap: null,
      sandboxCap: null,
    });
    expect(getVoiceTranscripts()).toBe(true);
    expect(await settingsStore.readAll()).toMatchObject({
      voiceTranscripts: true,
    });
  });

  test('admins can persist and reset model overrides, but cannot choose unknown models', async () => {
    const { call, settingsStore } = await mount();
    const path = '/api/admin/settings';
    const overrides = {
      fallbackModel: 'aperture/gpt-6-luna',
      titleModel: 'off',
      voiceAssistantModel: FALLBACK,
      realtimeVoiceModel: 'eleven_realtime_v1_mini',
    } as const;
    expect(
      (await call(path, { method: 'PATCH', login: KID, body: overrides }))
        .status,
    ).toBe(403);
    for (const key of Object.keys(overrides)) {
      const invalid = await call(path, {
        method: 'PATCH',
        body: { [key]: 'unknown/model' },
      });
      expect(invalid.status).toBe(400);
    }
    const original = await settingsStore.readAll();
    expect(original).toEqual({ agentRoster: expect.any(Object) });
    const saved = await call(path, { method: 'PATCH', body: overrides });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({
      modelControls: {
        titles: { selected: 'off', effective: [] },
        fallback: {
          choices: [FALLBACK],
          selected: 'aperture/gpt-6-luna',
          effective: ['aperture/gpt-6-luna'],
        },
        voice: { selected: FALLBACK, effective: [FALLBACK] },
        realtime: {
          selected: 'eleven_realtime_v1_mini',
          effective: ['eleven_realtime_v1_mini'],
        },
      },
    });
    expect(await settingsStore.readAll()).toEqual({
      ...original,
      ...overrides,
    });
    const defaults = {
      fallbackModel: null,
      titleModel: null,
      voiceAssistantModel: null,
      realtimeVoiceModel: null,
    };
    expect((await call(path, { method: 'PATCH', body: defaults })).status).toBe(
      200,
    );
    expect(await settingsStore.readAll()).toEqual({ ...original, ...defaults });
  });

  test('the owner sets the sandbox shape and caps, and a bad shape is refused', async () => {
    const { call, settingsStore } = await mount();
    const shape = {
      runtime: 'runc',
      cpuRequest: '500m',
      cpuLimit: null,
      memoryRequest: '1Gi',
      memoryLimit: '2Gi',
      scratchLimit: '10Gi',
    };
    const saved = await call('/api/admin/settings', {
      method: 'PATCH',
      body: { sandboxShape: shape, turnCap: 8, sandboxCap: null },
    });
    expect(saved.status).toBe(200);
    const body = (await saved.json()) as {
      settings: { sandboxShape: unknown; turnCap: number | null };
      sandboxes: { runtimes: string[] };
    };
    expect(body.settings.sandboxShape).toEqual(shape);
    expect(body.settings.turnCap).toBe(8);
    expect(body.sandboxes.runtimes[0]).toBe('runc');
    expect(await settingsStore.readAll()).toMatchObject({
      sandboxShape: shape,
      turnCap: 8,
      sandboxCap: null,
    });
    const unknown = await call('/api/admin/settings', {
      method: 'PATCH',
      body: { sandboxShape: { ...shape, runtime: 'firecracker' } },
    });
    expect(unknown.status).toBe(400);
    const inverted = await call('/api/admin/settings', {
      method: 'PATCH',
      body: { sandboxShape: { ...shape, memoryRequest: '4Gi' } },
    });
    expect(inverted.status).toBe(400);
  });

  test('admins configure shared spaces for everyone without changing private visibility', async () => {
    const { call, settingsStore } = await mount();
    const patch = { method: 'PATCH', body: { spaces: ['garden', 'ops'] } };
    expect(
      (await call('/api/admin/settings', { ...patch, login: OTHER_OP })).status,
    ).toBe(403);
    expect((await call('/api/admin/settings', patch)).status).toBe(200);
    expect((await settingsStore.readAll()).spaces).toEqual(patch.body.spaces);
    expect(
      (await (await call('/api/me', { login: OTHER_OP })).json()).spaces,
    ).toEqual(patch.body.spaces);
    const created = await call('/api/threads', {
      method: 'POST',
      body: {
        text: 'garden plans',
        profile: 'investigator',
        spaceId: 'garden',
      },
    });
    expect(created.status).toBe(201);
    const { thread } = await created.json();
    expect(thread.spaceId).toBe('garden');
    expect(
      (
        await call(`/api/threads/${thread.id}`, {
          method: 'PATCH',
          body: { spaceId: 'missing' },
        })
      ).status,
    ).toBe(400);
    for (const spaces of [[], ['private'], ['bad name'], ['ops', 'ops']]) {
      expect(
        (
          await call('/api/admin/settings', {
            method: 'PATCH',
            body: { spaces },
          })
        ).ok,
      ).toBe(false);
    }
    expect(
      (
        await call('/api/threads', {
          method: 'POST',
          body: { text: 'test', spaceId: 'household' },
        })
      ).status,
    ).toBe(400);
  });

  const peoplePath = '/api/admin/people';
  const ownerLogin = 'owner@example.test';
  const grant = {
    expectedRevision: 0,
    superAdmin: false,
    agentGrants: ['source'],
  };

  test('only the signed-in owner can change individual access, never via shared settings', async () => {
    const { call, settings, settingsStore } = await mount({
      owner: true,
      fixtureAgents: true,
    });
    await settings.set('principalLimits', { alex: { superAdmin: true } });
    const save = (id: string, login: string, body: unknown = grant) =>
      call(`${peoplePath}/${id}`, { method: 'PUT', login, body });
    expect((await call(peoplePath, { login: KID })).status).toBe(403);
    for (const login of [ADMIN, OTHER_OP]) {
      const view = await call(peoplePath, { login });
      expect(view.headers.get('cache-control')).toBe('no-store');
      expect((await view.json()).canEdit).toBe(false);
      expect((await save('kid', login)).status).toBe(403);
    }
    for (const body of [
      { agentGrants: { kid: [] } },
      { principalLimits: { alex: { superAdmin: false } } },
      { personProfiles: { kid: 'operator' } },
      { accessHistory: {} },
    ]) {
      expect(
        (
          await call('/api/admin/settings', {
            method: 'PATCH',
            login: ownerLogin,
            body,
          })
        ).status,
      ).toBe(400);
    }
    expect((await save('jo', ownerLogin)).status).toBe(403);
    expect((await save('ghost', ownerLogin)).status).toBe(404);
    expect(
      (
        await call(`${peoplePath}/kid`, {
          method: 'PUT',
          body: grant,
          proxyLogin: ownerLogin,
          memberView: true,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call(`${peoplePath}/kid`, {
          method: 'PUT',
          body: grant,
          login: ownerLogin,
          origin: null,
        })
      ).status,
    ).toBe(403);
    for (const body of [
      { agentGrants: [], superAdmin: true },
      { ...grant, expectedRevision: -1 },
      { ...grant, superAdmin: 'true' },
      { ...grant, actor: 'alex' },
      { ...grant, profile: 'operator' },
      ...[
        ['source', 'source'],
        ['operator'],
        ['missing'],
        ['automation:new-job'],
      ].map((agentGrants) => ({ ...grant, agentGrants })),
    ])
      expect((await save('kid', ownerLogin, body)).status).toBe(400);
    expect((await settingsStore.readAll()).accessHistory).toBeUndefined();
    expect((await settingsStore.readAll()).principalLimits).toEqual({
      alex: { superAdmin: true },
    });
  });

  test('a revision changes grants and role together, preserving identities, other people and legacy jobs', async () => {
    const { call, settings, settingsStore } = await mount({
      owner: true,
      fixtureAgents: true,
    });
    await settings.initializeGrants({
      kid: ['automation:legacy-job'],
      alex: ['source'],
    });
    await settings.set('principalLimits', { alex: { superAdmin: false } });
    let updates = 0;
    settings.onChange(() => {
      updates++;
    });
    const save = (body: unknown) =>
      call(`${peoplePath}/kid`, {
        method: 'PUT',
        proxyLogin: ownerLogin,
        body,
      });
    const promoted = { ...grant, superAdmin: true };
    const response = await save(promoted);
    expect(response.status).toBe(200);
    const directory = (await response.json()) as PeopleDirectory;
    expect(directory.canEdit).toBe(true);
    const kid = directory.people.find((p) => p.id === 'kid')!;
    expect(kid).toMatchObject({
      profile: 'investigator',
      agentGrants: ['source'],
      revision: 1,
      superAdmin: true,
      superAdminSource: 'override',
      admin: true,
      canManageAgents: true,
      turnsToday: 0,
    });
    expect(kid.history).toEqual([
      {
        actor: 'jo',
        at: NOON_UTC,
        revision: 1,
        before: { superAdmin: false, agentGrants: [] },
        after: { superAdmin: true, agentGrants: ['source'] },
      },
    ]);
    expect(JSON.stringify(kid.history)).not.toContain('example');
    expect((await save(grant)).status).toBe(409);
    expect(updates).toBe(1);
    expect((await settingsStore.readAll()).agentGrants).toEqual({
      kid: ['source', 'automation:legacy-job'],
      alex: ['source'],
    });
    expect((await call(peoplePath, { login: KID })).status).toBe(200);
    expect(
      (await save({ ...grant, expectedRevision: 1, agentGrants: [] })).status,
    ).toBe(200);
    expect((await call(peoplePath, { login: KID })).status).toBe(403);
    expect(updates).toBe(2);
    const reloaded = await settings.load();
    expect(reloaded.principalLimits).toEqual({ alex: { superAdmin: false } });
    expect(reloaded.agentGrants).toEqual({
      kid: ['automation:legacy-job'],
      alex: ['source'],
    });
    expect(reloaded.accessHistory.kid?.map((h) => h.revision)).toEqual([2, 1]);
  });

  test('team grants use the exact live team and coordinator, not the agent or a former coordinator', async () => {
    const chat = new ChatTargets();
    const publish = (coordinator: string) =>
      chat.sync(PROFILES, [
        {
          id: 'ops',
          name: 'Ops',
          coordinator,
          members: [],
          description: '',
          delegationFlow: '',
        },
      ]);
    publish('investigator');
    const { call, settings } = await mount({
      owner: true,
      chatProfiles: chat.profiles,
    });
    const save = (key: string, expectedRevision = 0) =>
      call(`${peoplePath}/kid`, {
        login: ownerLogin,
        method: 'PUT',
        body: { ...grant, expectedRevision, agentGrants: [key] },
      });
    expect((await save('team_ops')).status).toBe(400);
    expect((await save('team_ops@investigator')).status).toBe(200);
    expect(settings.get().agentGrants?.kid).toEqual(['team_ops@investigator']);
    publish('builder');
    expect((await save('team_ops@investigator', 1)).status).toBe(400);
    const directory = (await (
      await call(peoplePath)
    ).json()) as PeopleDirectory;
    expect(directory.people.find((p) => p.id === 'kid')?.agentGrants).toEqual(
      [],
    );
    expect((await save('team_ops@builder', 1)).status).toBe(200);
    expect(settings.get().agentGrants?.kid).toEqual(['team_ops@builder']);
  });

  test('registry management alone does not grant chat targets or owner edits', async () => {
    const { call } = await mount({ fixtureAgents: true });
    const directory = (await (
      await call(peoplePath)
    ).json()) as PeopleDirectory;
    expect(directory.canEdit).toBe(false);
    expect(directory.people.find((p) => p.id === 'jo')).toMatchObject({
      admin: true,
      superAdmin: false,
      canManageAgents: true,
      agentGrants: [],
    });
    expect(
      (await call(`${peoplePath}/kid`, { method: 'PUT', body: grant })).status,
    ).toBe(403);
  });

  test('only admins can save shared memory and the store holds the new text', async () => {
    const { call, settingsStore } = await mount();
    const patch = {
      method: 'PATCH',
      body: { dreamMemory: '  # A reviewed fact  ' },
    };
    expect(
      (await call('/api/admin/settings', { ...patch, login: OTHER_OP })).status,
    ).toBe(403);
    const saved = await call('/api/admin/settings', patch);
    expect(saved.status).toBe(200);
    expect((await saved.json()).settings.dreamMemory).toBe('# A reviewed fact');
    expect((await settingsStore.readAll()).dreamMemory).toBe(
      '# A reviewed fact',
    );
    const oversized = await call('/api/admin/settings', {
      method: 'PATCH',
      body: { dreamMemory: 'x'.repeat(16_001) },
    });
    expect(oversized.ok).toBe(false);
    expect((await settingsStore.readAll()).dreamMemory).toBe(
      '# A reviewed fact',
    );

    const voiceTuning = {
      interruptions: false,
      eagerness: 'high',
      pace: 'slower',
      replyLength: 'brief',
    } as const;
    for (const invalid of [
      { pace: 'fastest' },
      { interruptions: 1 },
      { replyLength: 'infinite' },
      { eagerness: -1 },
      { tools: true },
    ]) {
      expect(
        (
          await call('/api/admin/settings', {
            method: 'PATCH',
            body: { voiceTuning: { ...voiceTuning, ...invalid } },
          })
        ).status,
      ).toBe(400);
    }
    const savedPrompt = await call('/api/admin/settings', {
      method: 'PATCH',
      body: {
        voiceTuning,
        discordVoiceName: ' Orbit ',
        voicePrompt: '  Custom voice persona.  ',
      },
    });
    expect(savedPrompt.status).toBe(200);
    expect((await settingsStore.readAll()).voiceTuning).toEqual(voiceTuning);
    expect((await settingsStore.readAll()).discordVoiceName).toBe('Orbit');
    expect((await savedPrompt.json()).settings.voicePrompt).toBe(
      'Custom voice persona.',
    );
    expect((await settingsStore.readAll()).voicePrompt).toBe(
      'Custom voice persona.',
    );

    const resetPrompt = await call('/api/admin/settings', {
      method: 'PATCH',
      body: { voicePrompt: '   ' },
    });
    expect(resetPrompt.status).toBe(200);
    expect((await resetPrompt.json()).settings.voicePrompt).toBe(
      DEFAULT_VOICE_PERSONA,
    );

    const agent = await call('/api/admin/agents/notes', {
      method: 'PUT',
      body: {
        prompt: '',
        tools: null,
        skills: null,
        repositories: [],
        setup: '',
      },
    });
    expect(agent.status).toBe(200);
    const savedLimits = await call('/api/admin/settings', {
      method: 'PATCH',
      body: {
        maxTurnsPerThread: null,
        maxTurnsPerDay: 500,
        profileLimits: {
          notes: { turnsPerThread: 40 },
        },
      },
    });
    expect(savedLimits.status).toBe(400);
    const persisted = await settingsStore.readAll();
    for (const key of ['profileLimits', 'maxTurnsPerDay', 'maxTurnsPerThread'])
      expect(persisted).not.toHaveProperty(key);
  });

  test('an admin can save and run a schedule, while other callers cannot edit it', async () => {
    const { call, rows } = await mount();
    const path = '/api/admin/automations';
    const input = {
      title: 'Weekly summary',
      prompt: 'Summarize notes.',
      profile: 'operator',
      model: FALLBACK,
      enabled: true,
      schedule: { time: '09:00', timezone: 'America/Halifax', weekday: 1 },
    } satisfies AutomationInput;
    expect(
      (await call(path, { method: 'POST', body: input, login: KID })).status,
    ).toBe(403);
    expect(
      (await call(path, { method: 'POST', body: input, origin: null })).status,
    ).toBe(403);
    expect(
      (
        await call(path, {
          method: 'POST',
          body: { ...input, profile: 'unknown' },
        })
      ).status,
    ).toBe(403);
    const invalid = await call(path, {
      method: 'POST',
      body: { ...input, model: 'unlisted/model' },
    });
    expect(invalid.status).toBe(400);
    expect((await (await call(path)).json()).models).toEqual([FALLBACK]);
    const created = await call(path, { method: 'POST', body: input });
    expect(created.status).toBe(201);
    const saved = await created.json();
    expect(saved).toMatchObject(input);
    const store = new PostgresAutomationStore(database().sql);
    expect(
      await store.save('somebody-else', input, saved.updatedAt, saved.id),
    ).toBeNull();
    const first = await store.claim(saved, '2026-12-14');
    expect(first).toEqual(expect.any(String));
    expect(await store.claim(saved, '2026-12-14')).toBe(first);
    await store.dispatched(saved.id, '2026-12-14');
    expect(await store.claim(saved, '2026-12-14')).toBeNull();
    const paused = await call(`${path}/${saved.id}`, {
      method: 'PUT',
      body: { ...input, enabled: false },
    });
    expect(paused.status).toBe(200);
    expect(await paused.json()).toMatchObject({ enabled: false });
    expect(await store.claim(saved, '2026-12-21')).toBeNull();
    const started = await call(`${path}/${saved.id}/run`, { method: 'POST' });
    expect(started.status).toBe(202);
    const { threadId } = await started.json();
    await clock.advance(5_000);
    const { threads } = await (await call('/api/threads')).json();
    expect(threads).toContainEqual(
      expect.objectContaining({
        id: threadId,
        title: input.title,
        profile: input.profile,
        automationId: saved.id,
        model: FALLBACK,
        turns: 1,
        state: 'closed',
      }),
    );
    expect(
      (await (await call('/api/threads', { login: KID })).json()).threads,
    ).toEqual([]);
    const legacy = crypto.randomUUID();
    await rows.create(webRef(legacy), 'custodian', saved.owner);
    const history = await (await call('/api/threads', { login: KID })).json();
    expect(history.threads).toEqual([
      expect.objectContaining({
        id: legacy,
        profile: 'custodian',
        canDrive: false,
      }),
    ]);
  });

  test('refuses settings updates while the database is unavailable', async () => {
    const { call } = await mount({ storeUp: false });
    const res = await call('/api/admin/settings', {
      method: 'PATCH',
      body: { voiceTranscripts: true },
    });
    expect(res.status).toBe(503);
  });

  test('lists discovered GitHub repositories only for operator admins', async () => {
    const { call } = await mount();
    expect(
      (await call('/api/admin/github/repositories', { login: OTHER_OP }))
        .status,
    ).toBe(403);
    const res = await call('/api/admin/github/repositories');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ceiling: [],
      configured: true,
      repositories: [
        {
          fullName: 'jonpulsifer/infra',
          owner: 'jonpulsifer',
          name: 'infra',
          installationId: 42,
          private: true,
          defaultBranch: 'main',
        },
      ],
    });
  });

  test('includes snapshot storage and persistence stats in admin overview', async () => {
    const { call } = await mount();
    const res = await call('/api/admin/overview');
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      sandboxes: {
        snapshots: {
          storageClass: string | null;
          homeSize: string;
          workspaceSize: string;
          s3Configured: boolean;
          count: number;
          totalBytes: number;
        };
      };
    };
    expect(body.sandboxes.snapshots).toMatchObject({
      storageClass: null,
      homeSize: '5Gi',
      workspaceSize: '15Gi',
      s3Configured: false,
      count: 0,
      totalBytes: 0,
    });
  });
});
