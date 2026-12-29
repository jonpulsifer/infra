import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { AgentRegistry } from '../src/agents.ts';
import { threadKey } from '../src/channel.ts';
import { readConfig } from '../src/config.ts';
import { discordCallRef } from '../src/discord-call.ts';
import { attachImageTool } from '../src/image-tool.ts';
import { PersonalInstructions } from '../src/instructions.ts';
import { PROFILE_CEILING, RUNS_AS } from '../src/notices.ts';
import { type People, parsePeople, WEB_ME } from '../src/people.ts';
import { rememberInspector } from '../src/private-inspector.ts';
import { DEFAULT_SHAPE } from '../src/sandbox-shape.ts';
import {
  SessionStreams,
  type SubagentStreamView,
} from '../src/session-stream.ts';
import { MemorySettingsStore, RuntimeSettings } from '../src/settings.ts';
import type { SnapshotRecord } from '../src/snapshot-store.ts';
import { MemoryThreadStore, MemoryTurnTraceStore } from '../src/store.ts';
import { ChatTargets } from '../src/team-chat.ts';
import { ThreadTopics } from '../src/thread-topic.ts';
import { Threads } from '../src/threads.ts';
import {
  BUS_IDLE_MS,
  EventBus,
  RING_SIZE,
  WebChannel,
  webRef,
} from '../src/web.ts';
import { createAdminControl } from '../src/web-admin.ts';
import {
  busy,
  PING_MS,
  PROXY_AUTH_HEADER,
  PROXY_LOGIN_HEADER,
  type ThreadSnapshotService,
  type ThreadSubagentService,
  WebApi,
  webSide,
} from '../src/web-api.ts';
import { OwnerArchive, type WebArchive } from '../src/web-archive.ts';
import { IMAGE_MAX_BYTES } from '../src/web-image.ts';
import { MemoryWebStore, type WebMessage } from '../src/web-store.ts';
import { FakeChannel } from './fake-channel.ts';
import { FIXTURE_PROFILES as PROFILES } from './fixtures-profiles.ts';
import { fixtureRoster } from './fixtures-roster.ts';
import { type Script, StubBrain } from './stub-brain.ts';
import {
  FakeClock,
  RecordingInstruments,
  RecordingLog,
  settle,
} from './support.ts';

const JO = 'jo@example.com';
const KID = 'kid@example.com';
const CODEX_MODEL = 'openai-codex/gpt-6-sol';
const SPRITE = {
  role: 'Coder',
  body: 'Claws',
  color: 'Mint',
  seed: 0,
} as const;

function registry(joProfile = 'operator'): People {
  return parsePeople({
    people: [
      {
        id: 'jo',
        name: 'Jo',
        logins: [JO],
        profile: joProfile,
        admin: true,
        voiceId: 'voice-jo',
        discordId: '123456789012345678',
      },
      {
        id: 'kid',
        name: 'Kid',
        logins: [KID],
        profile: 'investigator',
        voiceId: null,
        dailyTurns: 1,
      },
    ],
  });
}

interface Rig {
  readonly api: WebApi;
  readonly log: RecordingLog;
  readonly url: string;
  readonly channel: WebChannel;
  readonly threads: Threads;
  readonly brain: StubBrain;
  readonly rows: MemoryThreadStore;
  readonly messages: MemoryWebStore;
  readonly streams: SessionStreams;
  readonly traces: MemoryTurnTraceStore;
  readonly metrics: RecordingInstruments;
  readonly instructions: PersonalInstructions;
  fallback: boolean;
  call(
    path: string,
    init?: {
      method?: string;
      body?: unknown;
      login?: string | null;
      origin?: string | null;
      type?: string;
    },
  ): Promise<Response>;
  close(): void;
}

let clock: FakeClock;
const open: Rig[] = [];

beforeEach(() => {
  clock = new FakeClock();
});

afterEach(() => {
  for (const rig of open.splice(0)) rig.close();
});

interface RigOptions {
  people?: People;
  profiles?: typeof PROFILES;
  agents?: AgentRegistry;
  settingsStore?: MemorySettingsStore;
  script?: Script;
  trusted?: readonly string[];
  rows?: MemoryThreadStore;
  messages?: MemoryWebStore;
  defaultVoice?: boolean;
  archive?: WebArchive;
  discordCalls?: MemoryWebStore;
  topics?: ThreadTopics;
  models?: string[];
  modelEfforts?: { [model: string]: ('low' | 'high')[] };
  modelFor?: (profile: string) => string;
  pickerModels?: string[];
  modelDefaults?: Record<string, string>;
  discordVoice?: () => { inCall: boolean; voice: string | null };
  snapshots?: ThreadSnapshotService;
  subagents?: ThreadSubagentService;
}

async function rig(opts: RigOptions = {}): Promise<Rig> {
  const people = opts.people ?? registry();
  const log = new RecordingLog();
  const metrics = new RecordingInstruments();
  const prefs = new Map<string, string>();
  const instructions = new PersonalInstructions(
    {
      read: async (person) => prefs.get(person) ?? '',
      write: async (person, text) => {
        prefs.set(person, text);
      },
    },
    people,
    log,
  );
  const brain = new StubBrain({
    clock,
    script: opts.script ?? ((prompt) => [{ text: `heard: ${prompt}` }]),
  });
  const rows = opts.rows ?? new MemoryThreadStore(clock);
  const messages = opts.messages ?? new MemoryWebStore(clock);
  const streams = new SessionStreams({ clock });
  const traces = new MemoryTurnTraceStore(clock);
  const state = { fallback: false };
  const defaults: Record<string, string> = { ...(opts.modelDefaults ?? {}) };
  const voices = [
    { id: 'pvc', label: 'PVC', voiceId: 'WxSn1mAg3IRQM6KmJoAQ' },
    { id: 'spuds', label: 'Spuds Oxley', voiceId: 'NOpBlnGInO9m6vDvFkFC' },
    { id: 'vector', label: 'Vector', voiceId: 'NoiYxL9g25M4orC8Q0ls' },
  ];
  const config = readConfig({
    DISCORD_TOKEN: 'token',
    MATE_GUILD_ID: '1509024936717455381',
    MATE_ALLOWED_USER_IDS: '123456789012345678',
    MATE_ALLOWED_CHANNEL_IDS: '1509024937422356532',
    MATE_SANDBOX_IMAGE_FILE: '/var/run/mate/sandbox-image/image',
  });
  const settingsStore = opts.settingsStore ?? new MemorySettingsStore();
  const settings = new RuntimeSettings(
    settingsStore,
    {
      voiceTranscripts: false,
      discordVoiceName: '',
      voicePrompt: '',
      dreamMemory: '',
      chatgptPausedUntil: null,
      principalLimits: {},
      principalModels: {},
      sandboxShape: DEFAULT_SHAPE,
      turnCap: null,
      sandboxCap: null,
    },
    log,
  );
  if (opts.agents) {
    if (!(await settingsStore.readAll()).agentRoster)
      await settingsStore.write('agentRoster', fixtureRoster({}, []));
    const { agentRoster } = await settings.load(true);
    if (!agentRoster) throw new Error('agent roster did not load');
    opts.agents.loadRoster(agentRoster);
  }
  const profiles = opts.profiles ?? opts.agents?.profiles ?? PROFILES;
  const threads = new Threads({
    defaultProfile: () => 'operator',
    profiles,
    channels: [],
    brain,
    store: rows,
    clock,
    log,
    config: {
      quietMs: 30 * 60_000,
      maxConcurrent: 3,
    },
    editCadenceMs: 1_000,
    runGraceMs: 100,
    metrics,
    streams,
    traces,
    authorName: (_channel, authorId) =>
      people.onChannel('discord', authorId)?.name,
  });
  streams.setBusy((key) => busy(threads, key));
  const channel = new WebChannel({
    people,
    store: messages,
    clock,
    log,
    streams,
    busy: (id) => busy(threads, id),
  });
  await threads.add(channel);
  const admin = opts.agents
    ? createAdminControl({
        config,
        people,
        settings,
        agents: opts.agents,
        promptSections: (profile, channel, requester) => [
          ...(requester
            ? [
                {
                  title: 'Requester',
                  source: 'Dynamic' as const,
                  text: requester,
                },
              ]
            : []),
          { title: channel, source: 'Configured', text: profile.prompt ?? '' },
        ],
        chatgpt: null,
        storeUp: () => true,
        githubConfigured: false,
        voiceStatus: () => ({
          bridgeConnected: false,
          inCall: false,
          transcripts: false,
        }),
        setVoiceTranscripts: () => {},
      })
    : undefined;
  const api = new WebApi({
    profiles,
    admin,
    threads,
    rows,
    messages,
    streams,
    traces,
    fallback: () => state.fallback,
    instructions,
    models: opts.models,
    pickerModels: opts.pickerModels,
    modelEfforts: opts.modelEfforts,
    modelFor: opts.modelFor,
    modelDefaults: () => defaults,
    setModelDefault: async (person, model) => {
      if (model) defaults[person] = model;
      else delete defaults[person];
    },
    spriteDefaultFor: (person) => settings.defaultSpriteFor(person),
    setSpriteDefault: (person, sprite) =>
      settings.setDefaultSprite(person, sprite),
    channel,
    people,
    proxyAuth: { verify: async (token) => token === 'valid' },
    previewAvailable: () => opts.defaultVoice === true,
    defaultVoice: () => opts.defaultVoice ?? false,
    voices,
    defaultVoiceId: 'WxSn1mAg3IRQM6KmJoAQ',
    ...(opts.archive ? { archive: opts.archive } : {}),
    ...(opts.discordVoice ? { discordVoice: opts.discordVoice } : {}),
    discordCalls: opts.discordCalls,
    topics: opts.topics,
    clock,
    log,
    metrics,
    ...(opts.snapshots ? { snapshots: opts.snapshots } : {}),
    ...(opts.subagents ? { subagents: opts.subagents } : {}),
  });
  const server = Bun.serve({
    port: 0,
    fetch: (request, served) => api.fetch(request, served),
  });
  const url = `http://127.0.0.1:${server.port}`;
  const built: Rig = {
    api,
    log,
    url,
    instructions,
    channel,
    threads,
    brain,
    rows,
    messages,
    streams,
    traces,
    metrics,
    get fallback() {
      return state.fallback;
    },
    set fallback(value) {
      state.fallback = value;
    },
    call: (path, init = {}) => {
      const headers: Record<string, string> = {};
      const login = init.login === undefined ? JO : init.login;
      if (login !== null) {
        headers[PROXY_AUTH_HEADER] = 'Bearer valid';
        headers[PROXY_LOGIN_HEADER] = login;
      }
      if (init.body !== undefined)
        headers['content-type'] = init.type ?? 'application/json';
      const method = init.method ?? (init.body === undefined ? 'GET' : 'POST');
      const origin = init.origin === undefined ? url : init.origin;
      if (method !== 'GET' && origin !== null) headers.origin = origin;
      return fetch(`${url}${path}`, {
        method,
        headers,
        body:
          init.body === undefined
            ? undefined
            : typeof init.body === 'string'
              ? init.body
              : JSON.stringify(init.body),
      });
    },
    close: () => void server.stop(true),
  };
  open.push(built);
  return built;
}

async function opened(
  r: Rig,
  text: string,
  login = JO,
): Promise<{ id: string; profile: string; title: string; state: string }> {
  const res = await r.call('/api/threads', { body: { text }, login });
  expect(res.status).toBe(201);
  const { thread } = (await res.json()) as {
    thread: { id: string; profile: string; title: string; state: string };
  };
  await settle();
  return thread;
}

async function messagesOf(
  r: Rig,
  id: string,
  query = '',
  login = JO,
): Promise<WebMessage[]> {
  const res = await r.call(`/api/threads/${id}/messages${query}`, { login });
  expect(res.status).toBe(200);
  return ((await res.json()) as { messages: WebMessage[] }).messages;
}

interface Sse {
  id: number | null;
  event: string;
  data: unknown;
}

async function readEvents(res: Response, count: number): Promise<Sse[]> {
  const reader = res.body?.getReader();
  if (!reader) throw new Error('no body');
  const decoder = new TextDecoder();
  const seen: Sse[] = [];
  let buffer = '';
  while (seen.length < count) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let cut = buffer.indexOf('\n\n');
    while (cut >= 0 && seen.length < count) {
      const block = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      cut = buffer.indexOf('\n\n');
      const fields = new Map<string, string>();
      for (const line of block.split('\n')) {
        if (line.startsWith(':')) continue;
        const at = line.indexOf(': ');
        fields.set(line.slice(0, at), line.slice(at + 2));
      }
      if (!fields.has('event')) continue;
      seen.push({
        id: fields.has('id') ? Number(fields.get('id')) : null,
        event: fields.get('event') ?? '',
        data: JSON.parse(fields.get('data') ?? 'null'),
      });
    }
  }
  await reader.cancel();
  return seen;
}

describe('the trust rule', () => {
  test('only a verified owner can open a time-bound view of a non-admin on the same console', async () => {
    const owner = 'owner@example.test';
    const people = parsePeople(
      {
        people: [
          { ...registry().get('jo'), logins: [owner, JO] },
          { ...registry().get('kid'), profile: 'notes' },
          {
            ...registry().get('kid'),
            id: 'other',
            logins: ['other@example.test'],
            superAdmin: true,
          },
        ],
      },
      undefined,
      owner,
    );
    const agents = new AgentRegistry([], null);
    const r = await rig({ people, agents });
    const roster = fixtureRoster({}, []);
    const deployment = roster.entries.operator!;
    const notes = {
      ...deployment.definition,
      displayName: 'Notes',
      description: 'Summarizes meeting notes',
      tools: ['read'],
    };
    agents.loadRoster(fixtureRoster({ notes }, []));
    const call = (
      method: string,
      body?: unknown,
      extra: Record<string, string> = {},
      path = '/api/impersonations',
    ) =>
      fetch(r.url + path, {
        method,
        headers: {
          origin: new URL(r.url).origin,
          'content-type': 'application/json',
          'x-mate-proxy-auth': 'Bearer valid',
          'x-mate-login': owner,
          'x-mate-person': 'jo',
          'x-mate-person-name': 'Operator',
          ...extra,
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    const target = { target: 'kid' };
    expect(
      await (await call('GET', undefined, {}, '/api/me')).json(),
    ).toMatchObject({
      person: {
        id: 'jo',
        name: 'Operator',
        admin: true,
        superAdmin: true,
        owner: true,
      },
      canManageAgents: true,
    });
    expect((await call('GET', undefined, {}, '/api/admin/agents')).status).toBe(
      200,
    );
    expect(
      (
        await call(
          'GET',
          undefined,
          { 'x-mate-member-view': 'spoof' },
          '/api/me',
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${r.url}/api/impersonations`, {
          headers: { 'x-mate-login': owner },
        })
      ).status,
    ).toBe(403);
    expect(
      (await call('POST', target, { origin: 'https://other.example' })).status,
    ).toBe(403);
    expect((await call('POST', target, { 'x-mate-login': JO })).status).toBe(
      403,
    );
    expect(
      (await call('POST', target, { 'x-mate-proxy-auth': 'Bearer invalid' }))
        .status,
    ).toBe(403);
    expect(
      (
        await call('POST', target, {
          'x-mate-login': 'other@example.test',
          'x-mate-person': 'other',
        })
      ).status,
    ).toBe(403);
    expect(await (await call('GET')).json()).toEqual({
      members: [{ id: 'kid', name: 'Kid', profile: 'notes' }],
    });
    for (const id of ['jo', 'missing', 'other'])
      expect((await call('POST', { target: id })).status).toBe(403);
    const start = async () => {
      const result = await call('POST', target);
      expect(result.status).toBe(201);
      expect(result.headers.get('cache-control')).toBe('no-store');
      return (await result.json()).id;
    };
    const lookup = (id: string, headers = {}) =>
      call('GET', undefined, headers, '/api/internal/impersonations/' + id);
    const kidHeaders = (id: string) => ({
      'x-mate-login': KID,
      'x-mate-person': 'kid',
      'x-mate-person-name': 'Kid',
      'x-mate-member-view': id,
    });
    const meAsKid = (id: string) =>
      call('GET', undefined, kidHeaders(id), '/api/me');
    expect(
      (
        await r.call('/api/me/sprite', {
          login: KID,
          method: 'PUT',
          body: { sprite: SPRITE },
        })
      ).status,
    ).toBe(200);
    const first = await start();
    for (const path of [
      '/api/instructions',
      '/api/memories',
      '/api/chat-identity',
      '/api/admin/new-user-template',
    ]) {
      for (const method of ['GET', 'PUT', 'POST'])
        expect(
          (await call(method, undefined, kidHeaders(first), path)).status,
        ).toBe(403);
    }
    const memberMe = await (await meAsKid(first)).json();
    expect(memberMe).toMatchObject({
      person: { id: 'kid', admin: false, voice: false },
      personalProfile: { id: 'operator', personalChat: true },
      profiles: ['operator', 'notes'],
      profileDescriptions: { notes: 'Summarizes meeting notes' },
    });
    const direct: boolean[] = [];
    const prompt = r.brain.prompt.bind(r.brain);
    r.brain.prompt = (session, text, sink, turn) => {
      direct.push(!!turn.directPersonal);
      return prompt(session, text, sink, turn);
    };
    const started = await opened(r, 'Hello', KID);
    expect(started.profile).toBe('operator');
    expect(
      (await call('POST', { text: 'Hello' }, kidHeaders(first), '/api/threads'))
        .status,
    ).toBe(201);
    await settle();
    expect(direct).toEqual([true, false]);
    expect(await r.rows.get(threadKey(webRef(started.id)))).toMatchObject({
      person: 'kid',
      profile: 'operator',
    });
    expect(memberMe).not.toHaveProperty('defaultSprite');
    expect(
      (await call('PUT', { model: null }, kidHeaders(first), '/api/me/model'))
        .status,
    ).toBe(403);
    expect(
      (await call('PUT', { sprite: null }, kidHeaders(first), '/api/me/sprite'))
        .status,
    ).toBe(403);
    expect(
      await (await r.call('/api/me', { login: KID })).json(),
    ).toMatchObject({
      defaultSprite: SPRITE,
    });
    expect(await (await lookup(first)).json()).toMatchObject({
      id: 'kid',
      name: 'Kid',
      login: KID,
    });
    expect(
      (await lookup(first, { 'x-mate-login': KID, 'x-mate-person': 'kid' }))
        .status,
    ).toBe(403);
    expect((await lookup(first, { host: 'other.example' })).status).toBe(403);
    const second = await start();
    expect((await lookup(first)).status).toBe(403);
    expect((await meAsKid(first)).status).toBe(403);
    expect((await call('DELETE', { id: second })).status).toBe(204);
    expect((await lookup(second)).status).toBe(403);
    const third = await start();
    await clock.advance(15 * 60_000);
    expect((await lookup(third)).status).toBe(403);
    expect(r.log.of('console impersonation started')[0]?.fields).toMatchObject({
      actor: 'jo',
      target: 'kid',
      id: first,
    });
    expect(
      r.log.of('console impersonation ended').map((e) => e.fields?.reason),
    ).toEqual(['replaced', 'stopped', 'expired']);
  });

  test('uses the verified proxy name only for the matching person on that request', async () => {
    const r = await rig({ agents: new AgentRegistry([], null) });
    const name = 'Jo Büller';
    const me = (extra: Record<string, string>) =>
      fetch(r.url + '/api/me', {
        headers: {
          'x-mate-proxy-auth': 'Bearer valid',
          'x-mate-person': 'jo',
          'x-mate-login': JO,
          'x-mate-person-name': Buffer.from(name).toString('latin1'),
          ...extra,
        },
      });
    expect(await (await me({})).json()).toMatchObject({
      person: { id: 'jo', name },
      canManageAgents: true,
    });
    const roster = (id: string, login: string) =>
      fetch(r.url + '/api/admin/agents', {
        headers: {
          'x-mate-proxy-auth': 'Bearer valid',
          'x-mate-person': id,
          'x-mate-login': login,
          'x-mate-person-name': 'Jo',
        },
      });
    expect((await roster('jo', JO)).status).toBe(200);
    expect((await roster('kid', KID)).status).toBe(403);
    expect(
      (await me({ 'x-mate-login': 'different@example.test' })).status,
    ).toBe(403);
    expect((await me({ 'x-mate-proxy-auth': 'Bearer invalid' })).status).toBe(
      403,
    );
    expect(await (await r.call('/api/me')).json()).toMatchObject({
      person: { id: 'jo', name: 'Jo' },
    });
  });
  test('refuses unauthenticated requests even with tailscale-user-login or x-mate-login', async () => {
    const r = await rig();
    for (const headers of [
      { 'tailscale-user-login': JO },
      { [PROXY_LOGIN_HEADER]: JO },
      { [PROXY_AUTH_HEADER]: 'Bearer invalid', [PROXY_LOGIN_HEADER]: JO },
    ] as Record<string, string>[]) {
      const res = await fetch(`${r.url}/api/me`, { headers });
      expect(res.status).toBe(403);
    }
  });

  test('refuses a request with no login, and a login nobody holds, on every route', async () => {
    const r = await rig();
    for (const path of ['/api/me', '/api/threads']) {
      expect((await r.call(path, { login: null })).status).toBe(403);
      const res = await r.call(path, { login: 'stranger@example.com' });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({
        error: 'Crew does not know this person',
      });
    }
    const post = await r.call('/api/threads', {
      body: { text: 'hi' },
      login: 'stranger@example.com',
    });
    expect(post.status).toBe(403);
    expect(r.brain.prompts).toEqual([]);
  });

  test('believes the login trimmed and in any case', async () => {
    const r = await rig();
    const res = await r.call('/api/me', { login: '  JO@Example.com ' });
    expect(res.status).toBe(200);
  });
});

describe('personal instructions', () => {
  test('shares updates across linked identities while isolating household members', async () => {
    const r = await rig();
    const path = '/api/instructions';
    expect(await (await r.call(path)).json()).toEqual({ text: '' });
    const saved = await r.call(path, {
      method: 'PUT',
      body: { text: 'Use Atlantic time.' },
    });
    expect(saved.status).toBe(200);
    expect(
      await r.instructions.context('discord', '123456789012345678'),
    ).toContain('Use Atlantic time.');
    expect(
      await r.instructions.command(
        'discord',
        '123456789012345678',
        'Crew, instructions set, lead with the outcome.',
      ),
    ).toBe('Instructions saved.');
    expect(await (await r.call(path)).json()).toEqual({
      text: 'lead with the outcome.',
    });
    expect(await (await r.call(path, { login: KID })).json()).toEqual({
      text: '',
    });
    expect(
      (
        await r.call(path, {
          method: 'PUT',
          body: { text: 'No' },
          origin: 'https://elsewhere.example',
        })
      ).status,
    ).toBe(403);
    expect(
      (await r.call(path, { method: 'PUT', body: { text: 'x'.repeat(2001) } }))
        .status,
    ).toBe(400);
    expect(
      await r.instructions.command(
        'discord',
        '123456789012345678',
        'Mate, instructions clear.',
      ),
    ).toBe('Instructions cleared.');
    expect(await (await r.call(path)).json()).toEqual({ text: '' });
  });
});

describe('GET /api/me', () => {
  test('offers the configured fallback voice to a person without a voice id', async () => {
    const r = await rig({ defaultVoice: true });
    const me = await (await r.call('/api/me', { login: KID })).json();
    expect(me.person.voice).toBe(true);
    expect(me.voices).toEqual([
      { id: 'pvc', label: 'PVC' },
      { id: 'spuds', label: 'Spuds Oxley' },
      { id: 'vector', label: 'Vector' },
    ]);
    expect(me.defaultVoice).toBe('pvc');
  });

  test('names the person, the profiles under their ceiling, and their day', async () => {
    const r = await rig({ agents: new AgentRegistry([], null) });
    await opened(r, 'hello');
    r.fallback = true;
    const res = await r.call('/api/me');
    expect(await res.json()).toEqual({
      spaces: ['ops', 'household'],
      person: {
        id: 'jo',
        name: 'Jo',
        profile: 'operator',
        voice: true,
        admin: true,
      },
      canManageAgents: true,
      profiles: ['operator'],
      personalProfile: { id: 'operator', personalChat: true },
      profileNames: { operator: 'Personal chat' },
      profileDescriptions: { operator: 'Sites · Follow-ups' },
      profileSprites: { operator: 'inky' },
      models: [],
      textOnlyModels: [],
      modelEfforts: {},
      defaultModel: null,
      turnsToday: 1,
      fallback: true,
    });
    const kid = await (await r.call('/api/me', { login: KID })).json();
    expect(kid).toMatchObject({
      person: { id: 'kid', profile: 'investigator', voice: false },
      profiles: [],
      profileSprites: {},
      turnsToday: 0,
      fallback: true,
    });
  });
});

describe('PUT /api/me/model', () => {
  test('saves a default model for the person and clears it on null', async () => {
    const profileModel = 'aperture/gpt-6-luna';
    const r = await rig({
      models: [profileModel, CODEX_MODEL],
      modelFor: () => profileModel,
    });
    const saved = await r.call('/api/me/model', {
      method: 'PUT',
      body: { model: CODEX_MODEL },
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ defaultModel: CODEX_MODEL });
    expect((await (await r.call('/api/me')).json()).defaultModel).toBe(
      CODEX_MODEL,
    );
    expect(
      (await (await r.call('/api/me', { login: KID })).json()).defaultModel,
    ).toBeNull();

    const created = await opened(r, 'use my default');
    expect((await r.rows.get(threadKey(webRef(created.id))))?.model).toBe(
      CODEX_MODEL,
    );
    const override = await r.call('/api/threads', {
      body: { text: 'use another model', model: 'aperture/gpt-6-luna' },
    });
    expect((await override.json()).thread.model).toBe('aperture/gpt-6-luna');

    const cleared = await r.call('/api/me/model', {
      method: 'PUT',
      body: { model: null },
    });
    expect(await cleared.json()).toEqual({ defaultModel: null });
    expect((await (await r.call('/api/me')).json()).defaultModel).toBeNull();
    const inherited = await opened(r, 'use the profile default');
    expect((await r.rows.get(threadKey(webRef(inherited.id))))?.model).toBe(
      profileModel,
    );
  });

  test('refuses a model the picker does not offer, and a write from outside Crew', async () => {
    const r = await rig({
      models: ['aperture/gpt-6-luna', 'aperture/hidden'],
      pickerModels: ['aperture/gpt-6-luna'],
      modelDefaults: { jo: 'aperture/hidden' },
    });
    expect(await (await r.call('/api/me')).json()).toMatchObject({
      models: ['aperture/gpt-6-luna'],
      defaultModel: null,
    });
    const bad = await r.call('/api/me/model', {
      method: 'PUT',
      body: { model: 'aperture/hidden' },
    });
    expect(bad.status).toBe(400);
    const stray = await r.call('/api/me/model', {
      method: 'PUT',
      body: { model: 'aperture/gpt-6-luna' },
      origin: 'https://elsewhere.example',
    });
    expect(stray.status).toBe(403);
    const missing = await r.call('/api/me/model', {
      method: 'PUT',
      body: {},
    });
    expect(missing.status).toBe(400);
  });
});

describe('PUT /api/me/sprite', () => {
  test('saves, replaces, and clears only the signed-in person’s default sprite', async () => {
    const r = await rig({ agents: new AgentRegistry([], null) });
    const me = async (login: string) => {
      const response = await r.call('/api/me', { login });
      expect(response.headers.get('cache-control')).toBe('no-store');
      return response.json();
    };
    const save = (login: string, sprite: unknown) =>
      r.call('/api/me/sprite', { login, method: 'PUT', body: { sprite } });
    const originalJo = await me(JO);
    const originalKid = await me(KID);
    expect(originalJo).not.toHaveProperty('defaultSprite');
    const saved = await save(JO, SPRITE);
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ defaultSprite: SPRITE });
    expect(await me(JO)).toEqual({ ...originalJo, defaultSprite: SPRITE });
    expect(await me(KID)).toEqual(originalKid);

    const otherSprite = { ...SPRITE, color: 'Gold', seed: 0xffffffff };
    const other = await save(KID, otherSprite);
    expect(other.status).toBe(200);
    expect(await other.json()).toEqual({ defaultSprite: otherSprite });
    const replacement = { ...SPRITE, seed: 101 };
    expect(await (await save(JO, replacement)).json()).toEqual({
      defaultSprite: replacement,
    });
    expect(await me(JO)).toEqual({ ...originalJo, defaultSprite: replacement });

    const reset = await save(JO, null);
    expect(reset.status).toBe(200);
    expect(await reset.json()).toEqual({ defaultSprite: null });
    expect(await me(JO)).toEqual(originalJo);
    expect(await me(KID)).toEqual({
      ...originalKid,
      defaultSprite: otherSprite,
    });
  });

  test('rejects malformed or unauthorized writes without changing the preference', async () => {
    const r = await rig();
    const put = (
      body: unknown,
      context: { login?: null; origin?: string } = {},
    ) => r.call('/api/me/sprite', { method: 'PUT', body, ...context });
    expect((await put({ sprite: SPRITE })).status).toBe(200);
    for (const body of [
      {},
      { person: 'kid', sprite: null },
      { sprite: 'inky' },
      { sprite: { ...SPRITE, extra: true } },
      { sprite: { ...SPRITE, role: 'Other' } },
      { sprite: { ...SPRITE, body: 'Other' } },
      { sprite: { ...SPRITE, body: 'Cat' } },
      { sprite: { ...SPRITE, color: 'Other' } },
      { sprite: { ...SPRITE, seed: -1 } },
      { sprite: { ...SPRITE, seed: 0.5 } },
      { sprite: { ...SPRITE, seed: 0x100000000 } },
    ]) {
      expect((await put(body)).status).toBe(400);
    }
    expect((await put({ sprite: null }, { login: null })).status).toBe(403);
    expect(
      (await put({ sprite: null }, { origin: 'https://elsewhere.example' }))
        .status,
    ).toBe(403);
    expect(await (await r.call('/api/me')).json()).toMatchObject({
      defaultSprite: SPRITE,
    });
  });

  test('does not expose preferences in people lists or admin responses', async () => {
    const r = await rig({ agents: new AgentRegistry([], null) });
    const read = async () => {
      const responses = await Promise.all([
        r.call('/api/people'),
        r.call('/api/admin/agents'),
        r.call('/api/admin/overview'),
        fetch(`${r.url}/api/internal/people`, {
          headers: { 'x-mate-proxy-auth': 'Bearer valid' },
        }),
      ]);
      return Promise.all(
        responses.map((response) => {
          expect(response.status).toBe(200);
          return response.json();
        }),
      );
    };
    const initial = await read();
    expect(
      (
        await r.call('/api/me/sprite', {
          login: KID,
          method: 'PUT',
          body: { sprite: SPRITE },
        })
      ).status,
    ).toBe(200);
    expect(await read()).toEqual(initial);
    expect(
      (
        await r.call('/api/admin/settings', {
          method: 'PATCH',
          body: { principalSprites: { kid: { ...SPRITE, seed: 55 } } },
        })
      ).status,
    ).toBe(400);
  });
});

describe('GET /api/discord/voice', () => {
  test('reports no call when the voice bridge is unconfigured', async () => {
    const r = await rig();
    expect(await (await r.call('/api/discord/voice')).json()).toEqual({
      inCall: false,
      voice: null,
    });
  });

  test('reports the call and the voice in use', async () => {
    const r = await rig({
      discordVoice: () => ({ inCall: true, voice: 'spuds' }),
    });
    expect(await (await r.call('/api/discord/voice')).json()).toEqual({
      inCall: true,
      voice: 'spuds',
    });
  });
});

describe('threads', () => {
  test('shows each profile default and the chosen model on its thread', async () => {
    const r = await rig({
      models: ['openai-codex/gpt-6-sol'],
      modelFor: (profile) =>
        profile === 'operator'
          ? 'openai-codex/gpt-6.2-sol'
          : 'aperture/gpt-6-luna',
    });
    const me = await (await r.call('/api/me')).json();
    expect(me.profileModels).toMatchObject({
      operator: 'openai-codex/gpt-6.2-sol',
      default: 'aperture/gpt-6-luna',
    });
    const first = await opened(r, 'hello');
    const selected = await r.call('/api/threads', {
      body: { text: 'another', model: 'openai-codex/gpt-6-sol' },
    });
    expect((await selected.json()).thread.model).toBe('openai-codex/gpt-6-sol');
    const threads = (await (await r.call('/api/threads')).json()).threads;
    expect(
      threads.find((thread: { id: string }) => thread.id === first.id).model,
    ).toBe('openai-codex/gpt-6.2-sol');
  });

  test('a selected model is fixed at birth and unavailable models are refused', async () => {
    const r = await rig({ models: ['aperture/gpt-6-luna'] });
    const res = await r.call('/api/threads', {
      body: { text: 'hello', model: 'aperture/gpt-6-luna' },
    });
    expect(res.status).toBe(201);
    const { thread } = (await res.json()) as {
      thread: { id: string; model: string };
    };
    expect(thread.model).toBe('aperture/gpt-6-luna');
    expect((await r.rows.get(threadKey(webRef(thread.id))))?.model).toBe(
      thread.model,
    );
    const bad = await r.call('/api/threads', {
      body: { text: 'hello', model: 'unlisted/expensive' },
    });
    expect(bad.status).toBe(400);
    expect(r.brain.prompts).toEqual(['hello']);
    expect(r.brain.requesters).toEqual(['Jo']);
  });

  test('Default works implicitly and explicitly in household and space chats', async () => {
    const r = await rig({ agents: new AgentRegistry([], null) });
    for (const scope of [
      { visibility: 'household' },
      { visibility: 'space', spaceId: 'ops' },
    ]) {
      for (const profile of [undefined, 'operator']) {
        const res = await r.call('/api/threads', {
          body: { ...scope, profile, text: 'start a chat' },
        });
        expect(res.status).toBe(201);
        const { thread } = await res.json();
        expect(thread).toMatchObject({
          ...scope,
          profile: 'operator',
          canDrive: true,
        });
        await settle();
        expect(r.brain.prompts.at(-1)).toBe('[Jo]: start a chat');
        const reply = await r.call(`/api/threads/${thread.id}/messages`, {
          login: KID,
          body: { text: 'run as Default' },
        });
        expect(reply.status).toBe(403);
      }
    }
    expect(r.brain.prompts).toHaveLength(4);
  });

  test('a missing assignment never falls back to Default in private or shared chats', async () => {
    const r = await rig({ agents: new AgentRegistry([], null) });
    for (const visibility of ['private', 'household']) {
      const res = await r.call('/api/threads', {
        login: KID,
        body: { text: 'start a chat', visibility },
      });
      expect(res.status).toBe(403);
    }
    expect(
      (await r.call('/api/threads', { body: { text: 'private chat' } })).status,
    ).toBe(201);
    await settle();
    expect(r.brain.prompts).toEqual(['private chat']);
  });

  test('shared chats respect a narrower assignment and reject invalid selections before creation', async () => {
    const r = await rig();
    const body = { text: 'start a chat', spaceId: 'ops' };
    for (const profile of ['operator', 'unknown']) {
      const denied = await r.call('/api/threads', {
        login: KID,
        body: { ...body, profile },
      });
      expect(denied.status).toBe(403);
    }
    expect(await r.rows.list({})).toHaveLength(0);
    const created = await r.call('/api/threads', { login: KID, body });
    expect(created.status).toBe(201);
    expect((await created.json()).thread.profile).toBe('investigator');
  });

  test('a new thread queues its first message as a turn, and stores the answer', async () => {
    const r = await rig();
    const thread = await opened(r, 'check the nodes\nthen report');
    expect(thread).toMatchObject({
      title: 'check the nodes',
      profile: 'operator',
    });
    expect(r.brain.prompts).toEqual(['check the nodes\nthen report']);
    const messages = await messagesOf(r, thread.id);
    expect(messages.map((m) => [m.role, m.author, m.text, m.outcome])).toEqual([
      ['user', 'jo', 'check the nodes\nthen report', null],
      ['assistant', 'mate', 'heard: check the nodes\nthen report', 'done'],
    ]);
    expect((await r.rows.get(threadKey(webRef(thread.id))))?.person).toBe('jo');
    expect(r.metrics.webMessages).toEqual([{ person: 'jo', kind: 'thread' }]);
  });

  test('favourites are private to each person and require session access', async () => {
    const r = await rig();
    const thread = await opened(r, 'favourite this session');
    const path = `/api/threads/${thread.id}`;
    const set = (favourite: boolean, login = JO) =>
      r.call(`${path}/favourite`, {
        method: 'PUT',
        body: { favourite },
        login,
      });
    const list = async (login = JO) =>
      (await r.call('/api/threads?scope=web', { login })).json();

    expect((await set(true, KID)).status).toBe(404);
    expect(
      (
        await r.call(path, {
          method: 'PATCH',
          body: { visibility: 'household' },
        })
      ).status,
    ).toBe(200);
    expect(await (await set(true, KID)).json()).toEqual({ favourite: true });
    expect(await (await set(true, KID)).json()).toEqual({ favourite: true });
    expect(await list(KID)).toMatchObject({
      threads: [{ id: thread.id, favourite: true }],
    });
    expect(await list()).toMatchObject({
      threads: [{ id: thread.id, favourite: false }],
    });
    expect(await (await set(false, KID)).json()).toEqual({ favourite: false });
    expect(await list(KID)).toMatchObject({
      threads: [{ id: thread.id, favourite: false }],
    });
  });

  test('only the owner can rename a shared session with a nonempty title', async () => {
    const r = await rig();
    const thread = await opened(r, 'original');
    const patch = (body: object, login = JO) =>
      r.call(`/api/threads/${thread.id}`, { method: 'PATCH', body, login });
    expect((await patch({ visibility: 'household' })).status).toBe(200);
    expect((await patch({ title: 'Not mine' }, KID)).status).toBe(403);
    expect((await patch({ title: '   ' })).status).toBe(400);
    expect((await patch({ title: 'x'.repeat(121) })).status).toBe(400);
    expect(
      await (await patch({ title: '  New title  ' })).json(),
    ).toMatchObject({
      thread: { title: 'New title', visibility: 'household' },
    });
    expect(await (await r.call('/api/threads?scope=web')).json()).toMatchObject(
      { threads: [{ id: thread.id, title: 'New title' }] },
    );
  });

  test('archive refuses a running turn', async () => {
    const held = Promise.withResolvers<void>();
    const r = await rig({
      script: () => [{ until: held.promise }, { text: 'done' }],
    });
    const thread = await opened(r, 'busy');
    try {
      expect(
        (
          await r.call(`/api/threads/${thread.id}`, {
            method: 'PATCH',
            body: { archived: true },
          })
        ).status,
      ).toBe(409);
    } finally {
      held.resolve();
      await settle(80);
    }
  });

  test('an owner can archive and restore a shared web session without changing access or history', async () => {
    const suspended: string[] = [];
    const r = await rig({
      snapshots: {
        list: async () => [],
        capture: async () => {
          throw new Error('unexpected capture');
        },
        restore: async () => {
          throw new Error('unexpected restore');
        },
        remove: async () => false,
        suspend: async (ref) => {
          suspended.push(ref.thread);
          return 'suspended';
        },
      },
    });
    const thread = await opened(r, 'keep this history');
    const path = `/api/threads/${thread.id}`;
    const patch = (body: object, login = JO) =>
      r.call(path, { method: 'PATCH', body, login });
    expect((await patch({ visibility: 'household' })).status).toBe(200);
    expect((await patch({ archived: true }, KID)).status).toBe(403);
    expect(await (await patch({ archived: true })).json()).toMatchObject({
      thread: {
        archived: true,
        visibility: 'household',
        state: 'idle',
        canReply: false,
        canStop: false,
      },
    });
    expect(await (await r.call('/api/threads?scope=web')).json()).toMatchObject(
      {
        threads: [
          { id: thread.id, archived: true, canReply: false, canStop: false },
        ],
      },
    );
    expect((await messagesOf(r, thread.id)).map((m) => m.text)).toContain(
      'keep this history',
    );
    expect(
      (
        await r.call(`${path}/messages`, {
          method: 'POST',
          body: { text: 'reply' },
        })
      ).status,
    ).toBe(409);
    expect((await r.call(`${path}/stop`, { body: {} })).status).toBe(403);
    expect(await (await patch({ archived: false })).json()).toMatchObject({
      thread: {
        archived: false,
        visibility: 'household',
        canReply: true,
        canStop: true,
      },
    });
    expect(suspended).toEqual([thread.id]);
  });

  test('archiving a suspended workspace does not bump its session in the list', async () => {
    const r = await rig();
    const older = await opened(r, 'older conversation');
    const key = threadKey(webRef(older.id));
    await r.rows.patch(key, { state: 'closed', sandboxState: 'suspended' });
    await clock.advance(1_000);
    const newer = await opened(r, 'newer conversation');
    await clock.advance(1_000);
    await r.rows.patch(key, { sandboxState: 'snapshotted' });
    await r.rows.archiveIdleWeb(clock.now(), key);

    expect(await (await r.call('/api/threads?scope=web')).json()).toMatchObject(
      {
        threads: [
          { id: newer.id, archived: false },
          { id: older.id, archived: true, sandboxState: 'snapshotted' },
        ],
      },
    );
  });

  test("lists a person's own threads, newest first, and never another's", async () => {
    const r = await rig();
    const first = await opened(r, 'first');
    await clock.advance(60_000);
    const second = await opened(
      r,
      'a much longer title that runs well past the sixty characters a title may hold',
    );
    await opened(r, 'not yours', KID);
    const res = await r.call('/api/threads');
    const { threads } = (await res.json()) as {
      threads: { id: string; title: string; state: string }[];
    };
    expect(threads.map((t) => t.id)).toEqual([second.id, first.id]);
    expect(threads[0]?.title).toHaveLength(60);
    expect(threads[0]?.title.endsWith('…')).toBe(true);
    expect(threads.every((t) => t.state === 'idle')).toBe(true);
  });

  test('a reply runs in the thread and answers 202 with the stored message', async () => {
    const r = await rig();
    const thread = await opened(r, 'one');
    const res = await r.call(`/api/threads/${thread.id}/messages`, {
      body: { text: 'two' },
    });
    expect(res.status).toBe(202);
    const { message } = (await res.json()) as { message: WebMessage };
    expect(message).toMatchObject({ role: 'user', author: 'jo', text: 'two' });
    await settle();
    expect(r.brain.prompts).toEqual(['one', 'two']);
    expect(r.metrics.webMessages.map((m) => m.kind)).toEqual([
      'thread',
      'reply',
    ]);
  });

  test('the quiet notice only reports a sandbox release after confirmation', async () => {
    const r = await rig();
    const released = await opened(r, 'release');
    const held = await opened(r, 'still held');
    for (const { id } of [released, held])
      r.streams.setSandbox(threadKey(webRef(id)), `sb-${id}`);
    const release = r.brain.release.bind(r.brain);
    r.brain.release = async (ref, reason) => {
      await release(ref, reason);
      if (ref.thread === released.id)
        r.streams.setSandbox(threadKey(ref), null);
    };
    await clock.advance(30 * 60_000 + 1);
    expect((await messagesOf(r, released.id)).at(-1)?.text).toBe(
      '💤 Sandbox released after 30 min idle',
    );
    expect((await messagesOf(r, held.id)).at(-1)?.text).toBe(
      '💤 Session paused after 30 min idle',
    );
  });

  test('a reply reopens a quiet web thread without changing its model', async () => {
    const model = 'aperture/gpt-6-luna';
    const r = await rig({
      models: [model],
      modelEfforts: { [model]: ['high', 'low'] },
    });
    const rejected = await r.call('/api/threads', {
      body: { text: 'unsupported', model, effort: 'medium' },
    });
    expect(rejected.status).toBe(400);
    const created = await r.call('/api/threads', {
      body: { text: 'one', model, effort: 'high' },
    });
    const { thread } = await created.json();
    await settle();
    await clock.advance(30 * 60_000 + 1);
    expect((await messagesOf(r, thread.id)).at(-1)?.text).toBe(
      '💤 Session paused after 30 min idle',
    );
    expect((await r.rows.list({ channel: 'web' }))[0]?.effort).toBe('high');
    expect(thread.effort).toBe('high');
    expect(
      (
        await r.call(`/api/threads/${thread.id}/messages`, {
          body: { text: 'invalid', effort: 'medium' },
        })
      ).status,
    ).toBe(400);
    const list = async () =>
      (await (await r.call('/api/threads')).json()).threads;
    expect(await list()).toMatchObject([
      { id: thread.id, state: 'closed', model, turns: 1, canReply: true },
    ]);
    const reply = await r.call(`/api/threads/${thread.id}/messages`, {
      body: { text: 'two', effort: 'low' },
    });
    expect(reply.status).toBe(202);
    await settle();
    expect(r.brain.prompts).toEqual(['one', 'two']);
    expect(r.brain.efforts.at(-1)).toBe('low');
    expect(await list()).toMatchObject([
      { id: thread.id, state: 'idle', model, turns: 2 },
    ]);
  });

  test("another person's thread is not found on any thread route", async () => {
    const r = await rig();
    const thread = await opened(r, 'mine');
    const base = `/api/threads/${thread.id}`;
    for (const [path, body] of [
      [`${base}/messages`, undefined],
      [`${base}/messages`, { text: 'hijack' }],
      [`${base}/stop`, {}],
      [`${base}/events`, undefined],
    ] as const) {
      const res = await r.call(path, { body, login: KID });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'no such thread' });
    }
    expect(r.brain.prompts).toEqual(['mine']);
  });

  test('messages page backwards by id, oldest first within a page', async () => {
    const r = await rig();
    const thread = await opened(r, 'm0');
    for (let n = 1; n <= 4; n += 1) {
      await r.channel.post(webRef(thread.id), `note ${n}`);
    }
    const all = await messagesOf(r, thread.id);
    expect(all.map((m) => m.text)).toEqual([
      'm0',
      'heard: m0',
      'note 1',
      'note 2',
      'note 3',
      'note 4',
    ]);
    const last = await messagesOf(r, thread.id, '?limit=2');
    expect(last.map((m) => m.text)).toEqual(['note 3', 'note 4']);
    const earlier = await messagesOf(
      r,
      thread.id,
      `?limit=3&before=${last[0]?.id}`,
    );
    expect(earlier.map((m) => m.text)).toEqual([
      'heard: m0',
      'note 1',
      'note 2',
    ]);
    for (const bad of ['?limit=0', '?limit=500', '?before=abc']) {
      const res = await r.call(`/api/threads/${thread.id}/messages${bad}`);
      expect(res.status).toBe(400);
    }
  });

  test('stop cancels the running turn, which ends stopped', async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const r = await rig({
      script: () => [{ text: 'working on it' }, { until: held }],
    });
    const thread = await opened(r, 'long job');
    const res = await r.call(`/api/threads/${thread.id}/stop`, { body: {} });
    expect(res.status).toBe(202);
    await settle();
    release();
    await settle();
    const messages = await messagesOf(r, thread.id);
    expect(messages.at(-1)).toMatchObject({
      role: 'assistant',
      outcome: 'stopped',
    });
  });

  test('a text attachment is fenced under its name, and a binary one is refused', async () => {
    const r = await rig();
    const code = 'def f():\n    return "```"\n';
    const thread = await r.call('/api/threads', {
      body: {
        text: 'look at this',
        attachments: [{ name: 'f.py', type: 'text/x-python', text: code }],
      },
    });
    expect(thread.status).toBe(201);
    await settle();
    expect(r.brain.prompts).toEqual([
      `look at this\n\nf.py:\n\`\`\`\`\n${code}\n\`\`\`\``,
    ]);
    const binary = await r.call('/api/threads', {
      body: {
        text: 'and this',
        attachments: [{ name: 'a.png', type: 'image/png', text: 'x' }],
      },
    });
    expect(binary.status).toBe(400);
    expect(await binary.json()).toEqual({ error: 'a.png is not a text file' });
    const many = await r.call('/api/threads', {
      body: {
        text: 'five',
        attachments: Array.from({ length: 5 }, (_, n) => ({
          name: `${n}.txt`,
          type: 'text/plain',
          text: 'x',
        })),
      },
    });
    expect(many.status).toBe(400);
    expect((await r.call('/api/threads', { body: '{' })).status).toBe(400);
    expect(
      (await r.call('/api/threads', { body: { text: '   ' } })).status,
    ).toBe(400);
    expect(r.brain.prompts).toHaveLength(1);
  });
});

describe('agent access', () => {
  test('the picker distinguishes workspace roles until an editor supplies a description', async () => {
    const people = registry();
    const agents = new AgentRegistry([], null);
    const r = await rig({ people, agents });
    const definition = fixtureRoster({}, []).entries.operator!.definition;
    agents.loadRoster(
      fixtureRoster(
        {
          janitor: { ...definition, displayName: 'PR Janitor' },
          studio: { ...definition, displayName: 'Disco Studio' },
        },
        [],
      ),
    );
    people.applyAccess(
      new Map([['jo', { all: false, ids: ['janitor', 'studio'] }]]),
    );
    expect(
      (await (await r.call('/api/me')).json()).profileDescriptions,
    ).toMatchObject({
      janitor: 'Triages pull requests and follows up on failing checks',
      studio: 'Creates music and audio clips',
    });
  });
  test('the picker and existing sessions follow explicit grants after a roster change', async () => {
    const people = registry();
    const agents = new AgentRegistry([], null);
    const r = await rig({ people, agents });
    const definition = fixtureRoster({}, []).entries.operator!.definition;
    const notes = { ...definition, tools: ['read'] };
    agents.loadRoster(fixtureRoster({ notes }, []));
    const set = (ids: string[]) =>
      people.applyAccess(new Map([['jo', { all: false, ids }]]));
    const picker = async () =>
      (await (await r.call('/api/me')).json()).profiles;
    set(['notes']);
    expect(await picker()).toEqual(['operator', 'notes']);
    const thread = await opened(r, '+notes hello');
    expect(thread.profile).toBe('notes');
    agents.loadRoster(fixtureRoster({ notes, future: notes }, []));
    expect(await picker()).not.toContain('future');
    set([]);
    expect(await picker()).toEqual(['operator']);
    expect(
      (
        await r.call(`/api/threads/${thread.id}/messages`, {
          body: { text: 'again' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await r.call('/api/threads', {
          body: { text: 'again', profile: 'notes' },
        })
      ).status,
    ).toBe(403);
    await settle();
    expect(r.brain.prompts).toEqual(['hello']);
  });
  test('a +id within the ceiling opens the thread as that profile', async () => {
    const r = await rig();
    const thread = await opened(r, '+investigator look around');
    expect(thread.profile).toBe('investigator');
    expect(r.brain.prompts).toEqual(['look around']);
    const texts = (await messagesOf(r, thread.id)).map((m) => m.text);
    expect(texts).toContain(`${RUNS_AS} investigator`);
  });

  test('a +id wider than the ceiling is refused in the thread and runs nothing', async () => {
    const r = await rig();
    const thread = await opened(r, '+operator delete everything', KID);
    expect(thread.profile).toBe('investigator');
    const messages = await messagesOf(r, thread.id, '', KID);
    expect(messages.map((m) => m.role)).toEqual(['user', 'notice']);
    expect(messages[1]?.text.startsWith(`${PROFILE_CEILING} +operator`)).toBe(
      true,
    );
    expect(r.brain.prompts).toEqual([]);
    const asked = await r.call('/api/threads', {
      body: { text: 'hi', profile: 'operator' },
      login: KID,
    });
    expect(asked.status).toBe(201);
    await settle();
    expect(r.brain.prompts).toEqual([]);
  });

  test('an unavailable assignment blocks creation and forks before model selection without logging request data', async () => {
    const r = await rig({
      agents: new AgentRegistry([], null),
      models: [CODEX_MODEL],
    });
    const id = crypto.randomUUID();
    await r.rows.create(webRef(id), 'investigator', 'kid');
    for (const model of [CODEX_MODEL, 'untrusted model']) {
      const res = await r.call('/api/threads', {
        login: KID,
        body: { text: 'private text', model, profile: 'operator' },
      });
      expect(res.status).toBe(403);
      expect(await res.text()).toContain('Ask an admin');
    }
    const fork = await r.call(`/api/threads/${id}/fork`, {
      login: KID,
      body: {},
    });
    expect(fork.status).toBe(403);
    expect(
      r.log
        .of('web chat refused: assigned agent unavailable')
        .map((e) => e.fields),
    ).toEqual(
      ['create', 'create', 'fork'].map((operation) => ({
        person: 'kid',
        profile: 'investigator',
        mode: 'missing',
        operation,
      })),
    );
    expect(await r.rows.list({ person: 'kid' })).toHaveLength(1);
    expect(r.brain.prompts).toEqual([]);
  });

  test('a registry that narrows a person refuses their wider thread at its next turn', async () => {
    const rows = new MemoryThreadStore(clock);
    const messages = new MemoryWebStore(clock);
    const before = await rig({ rows, messages });
    const thread = await opened(before, 'as operator');
    expect(thread.profile).toBe('operator');
    before.close();

    const after = await rig({
      rows,
      messages,
      people: registry('investigator'),
    });
    const res = await after.call(`/api/threads/${thread.id}/messages`, {
      body: { text: 'again' },
    });
    expect(res.status).toBe(403);
    await settle();
    expect(after.brain.prompts).toEqual([]);
    expect(
      (await messagesOf(after, thread.id)).map((m) => m.text),
    ).not.toContain('again');
  });
});

test('a Personal thread is readable but not drivable by another person with the same grants', async () => {
  const people = registry();
  people.applyProfileOverrides({ kid: 'operator' });
  const profiles = new Map(PROFILES).set('operator', {
    ...PROFILES.get('operator')!,
    personalChat: true,
  });
  const r = await rig({ people, profiles });
  const { thread } = await (
    await r.call('/api/threads', {
      body: { text: 'personal', visibility: 'household' },
    })
  ).json();
  const path = `/api/threads/${thread.id}`;
  expect(thread).toMatchObject({
    role: 'owner',
    canDrive: true,
    canReply: true,
    canStop: true,
  });
  expect(
    await (await r.call('/api/threads', { login: KID })).json(),
  ).toMatchObject({
    threads: [
      { role: 'viewer', canDrive: false, canReply: false, canStop: false },
    ],
  });
  expect((await r.call(`${path}/messages`, { login: KID })).status).toBe(200);
  for (const action of ['stop', 'messages'])
    expect(
      (await r.call(`${path}/${action}`, { login: KID, body: { text: 'no' } }))
        .status,
    ).toBe(403);
});

test('an automation requires both the owning person and an admin session, even on a shared thread', async () => {
  const people = parsePeople({
    people: [
      ...registry()
        .list()
        .map((person) =>
          person.id === 'jo'
            ? { ...person, profile: 'operator', admin: true }
            : { ...person, profile: 'operator', admin: false },
        ),
      {
        id: 'other-admin',
        name: 'Other Admin',
        logins: ['other-admin@example.com'],
        profile: 'operator',
        voiceId: null,
        admin: true,
        dailyTurns: 50,
      },
    ],
  });
  const r = await rig({
    people,
    profiles: PROFILES,
    agents: new AgentRegistry([], null),
  });
  const id = crypto.randomUUID();
  const row = await r.rows.open(webRef(id), 'investigator', 'jo', {
    id: 'weekly',
    title: 'Report',
  });
  await r.rows.patch(row.key, { visibility: 'household', state: 'closed' });
  const path = `/api/threads/${id}`;
  expect(await (await r.call('/api/threads')).json()).toMatchObject({
    threads: [{ id, canDrive: true, canReply: true, canStop: true }],
  });
  for (const read of [
    await r.call('/api/threads', { login: 'other-admin@example.com' }),
    await r.call('/api/threads', { login: KID }),
  ])
    expect(await read.json()).toMatchObject({
      threads: [{ id, canDrive: false, canReply: false, canStop: false }],
    });
  for (const action of ['messages', 'stop']) {
    const body = { text: 'refused' };
    expect(
      (
        await r.call(`${path}/${action}`, {
          login: 'other-admin@example.com',
          body,
        })
      ).status,
    ).toBe(403);
    expect(
      (await r.call(`${path}/${action}`, { login: KID, body })).status,
    ).toBe(403);
  }
  expect(
    (await r.call(`${path}/messages`, { body: { text: 'approved' } })).status,
  ).toBe(202);
  await settle();
  expect(r.brain.prompts).toEqual(['[Jo]: approved']);
});

test.each([
  'narrower',
  'non-interactive',
  'archived',
  'replacement',
  'viewer',
  'revoked grant',
  'demotion',
])('a queued follow-up cannot run after a %s change', async (change) => {
  const held = Promise.withResolvers<void>();
  const people = registry();
  const revoke = change === 'revoked grant' || change === 'demotion';
  if (revoke)
    people.applyAccess(
      new Map([
        [
          'kid',
          {
            all: change === 'demotion',
            ids: change === 'revoked grant' ? ['operator'] : [],
          },
        ],
      ]),
    );
  else people.applyProfileOverrides({ kid: 'operator' });
  const profiles = new Map(PROFILES).set('same-job', {
    ...PROFILES.get('operator')!,
    id: 'same-job',
    mode: 'job',
  });
  const r = await rig({
    people,
    profiles,
    script: () => [{ until: held.promise }, { text: 'done' }],
  });
  const thread = await opened(r, 'first');
  const path = `/api/threads/${thread.id}`;
  const key = threadKey(webRef(thread.id));
  const invite = (role: string) =>
    r.call(`${path}/members`, { body: { personId: 'kid', role } });
  expect((await invite('editor')).status).toBe(200);
  expect(
    (
      await r.call(`${path}/messages`, {
        login: KID,
        body: { text: 'second' },
      })
    ).status,
  ).toBe(202);
  if (revoke) people.applyAccess(new Map([['kid', { all: false, ids: [] }]]));
  else if (change === 'viewer')
    expect((await invite('viewer')).status).toBe(200);
  else if (change === 'archived') await r.rows.patch(key, { archived: true });
  else if (change === 'replacement')
    await r.rows.patch(key, { sessionId: 'new-session' });
  else
    people.applyProfileOverrides({
      kid: change === 'narrower' ? 'investigator' : 'same-job',
    });
  held.resolve();
  await settle(80);
  expect(r.threads.stateOf(key)).toBe('idle');
  expect(r.brain.prompts).toEqual(['first']);
});

test('legacy daily turns neither block messages nor appear on /me', async () => {
  const r = await rig();
  const thread = await opened(r, 'one', KID);
  const res = await r.call(`/api/threads/${thread.id}/messages`, {
    body: { text: 'two' },
    login: KID,
  });
  expect(res.status).toBe(202);
  await settle();
  expect(r.brain.prompts).toEqual(['one', 'two']);
  expect((await messagesOf(r, thread.id, '', KID)).at(-1)).toMatchObject({
    role: 'assistant',
    text: 'heard: two',
  });
  const me = await (await r.call('/api/me', { login: KID })).json();
  expect(me.turnsToday).toBe(2);
  for (const key of ['dailyTurns', 'turnsPerThread', 'unlimited'])
    expect(me).not.toHaveProperty(key);
  await clock.advance(24 * 60 * 60_000);
  expect(
    (await (await r.call('/api/me', { login: KID })).json()).turnsToday,
  ).toBe(0);
});

test('accepts follow-ups while busy and processes them in order after the current turn', async () => {
  const held = Promise.withResolvers<void>();
  const r = await rig({
    script: (prompt) =>
      prompt === 'first'
        ? [{ until: held.promise }, { text: 'done first' }]
        : [{ text: `done ${prompt}` }],
  });
  const thread = await opened(r, 'first');
  const path = `/api/threads/${thread.id}`;
  expect(await readEvents(await r.call(`${path}/events`), 1)).toEqual([
    { id: null, event: 'state', data: { busy: true } },
  ]);
  for (const text of ['second', 'third']) {
    expect((await r.call(`${path}/messages`, { body: { text } })).status).toBe(
      202,
    );
  }
  expect(r.brain.prompts).toEqual(['first']);
  held.resolve();
  await settle(40);
  expect(r.brain.prompts).toEqual(['first', 'second', 'third']);
  expect(
    (await messagesOf(r, thread.id))
      .filter((line) => line.role === 'assistant')
      .map((line) => line.text),
  ).toEqual(['done first', 'done second', 'done third']);
});

function teamProfile(coordinator: string, coordinatorName: string) {
  const chat = new ChatTargets();
  const agents = new Map(PROFILES);
  agents.set(coordinator, {
    ...agents.get(coordinator)!,
    displayName: coordinatorName,
  });
  chat.sync(agents, [
    {
      id: 'bridge',
      name: 'Bridge',
      description: '',
      coordinator,
      members: [],
      delegationFlow: '',
    },
  ]);
  const profile = chat.profiles.get('team_bridge')!;
  return { ...profile, team: { ...profile.team! } };
}

describe('Team reply attribution', () => {
  test('freezes the coordinator per turn, even if renamed or replaced while answering', async () => {
    const first = teamProfile('operator', 'Harbour Master');
    const profiles = new Map(PROFILES).set(first.id, first);
    const held = Promise.withResolvers<void>();
    const r = await rig({
      profiles,
      script: () => [{ until: held.promise }, { text: 'Ready' }],
    });
    const response = await r.call('/api/threads', {
      body: { text: 'first', profile: first.id },
    });
    const { thread } = await response.json();
    expect(thread.profile).toBe(first.id);
    await settle();
    const ref = webRef(thread.id);
    const original = { authorId: 'operator', authorName: 'Harbour Master' };
    expect(r.streams.replyAuthor(threadKey(ref))).toEqual(original);
    first.team.coordinatorName = 'Renamed';
    profiles.set(first.id, teamProfile('investigator', 'Scout'));
    held.resolve();
    await settle();
    expect(r.streams.replyAuthor(threadKey(ref))).toBeUndefined();
    const path = `/api/threads/${thread.id}/messages`;
    expect((await r.call(path, { body: { text: 'second' } })).status).toBe(202);
    await settle();
    const replies = (await messagesOf(r, thread.id)).filter(
      (m) => m.role === 'assistant',
    );
    expect(replies).toHaveLength(2);
    expect(replies[0]).toMatchObject({ author: WEB_ME, ...original });
    expect(replies[1]).toMatchObject({
      author: WEB_ME,
      authorId: 'investigator',
      authorName: 'Scout',
    });
    const history = await r.channel.history(ref, { limit: 10 });
    expect(
      history
        .filter((line) => line.authorIsBot)
        .map((line) => [line.authorId, line.authorName]),
    ).toEqual([
      [WEB_ME, 'Scout'],
      [WEB_ME, 'Harbour Master'],
    ]);
  });

  test('keeps the name but not an inaccessible coordinator ID on pages, live events and reconnect', async () => {
    const r = await rig();
    const ref = webRef(crypto.randomUUID());
    await r.rows.create(ref, 'operator', 'jo', undefined, {
      visibility: 'household',
    });
    const path = `/api/threads/${ref.thread}/events`;
    const live = await r.call(path, { login: KID });
    const reading = readEvents(live, 4);
    const last = r.channel.bus(ref.thread).last;
    await r.channel.store(ref.thread, {
      role: 'assistant',
      author: WEB_ME,
      authorId: 'operator',
      authorName: 'operator',
      text: 'Earlier reply',
    });
    const author = { authorName: 'Skipper', authorId: 'operator' };
    await r.channel.canvas(ref, 'jo', author).final('All clear', 'done');
    const reconnect = await fetch(r.url + path, {
      headers: {
        [PROXY_AUTH_HEADER]: 'Bearer valid',
        [PROXY_LOGIN_HEADER]: KID,
        'last-event-id': String(last),
      },
    });
    const events = (await reading).filter((e) => e.id !== null);
    expect(await readEvents(reconnect, 2)).toEqual(events);
    const [earlier, visible] = await messagesOf(r, ref.thread, '', KID);
    expect(earlier).not.toHaveProperty('authorName');
    expect(earlier).not.toHaveProperty('authorId');
    expect(visible).toMatchObject({ authorName: 'Skipper', role: 'assistant' });
    expect(visible).not.toHaveProperty('authorId');
    expect(events.map((event) => event.data)).toEqual([earlier, visible]);
    expect((await messagesOf(r, ref.thread))[1]).toMatchObject(author);
  });

  test('a platform mirror uses the saved coordinator, not the current profile', async () => {
    const profile = teamProfile('operator', 'Skipper');
    const profiles = new Map(PROFILES).set(profile.id, profile);
    const ref = {
      channel: 'discord' as const,
      chat: 'C1',
      thread: '1509024937422356780',
    };
    const key = threadKey(ref);
    const id = '1509024937422356782';
    const r = await rig({
      profiles,
      archive: {
        owns: async (_row, person) => person === 'jo',
        title: async () => 'Discord',
        page: async () => ({
          messages: [
            {
              id,
              author: WEB_ME,
              role: 'assistant',
              text: 'heard: check',
              steps: [],
              tools: [],
              outcome: null,
              createdAt: new Date(0).toISOString(),
            },
          ],
          hasEarlier: false,
        }),
      },
    });
    const discord = new FakeChannel(
      'BOT',
      new Set(['123456789012345678']),
      new Set(['C1']),
    );
    (discord as { name: string }).name = 'discord';
    const canvas = discord.canvas.bind(discord);
    discord.canvas = (thread, asker) =>
      Object.assign(canvas(thread, asker), { lastMessageId: () => id });
    await r.rows.create(ref, profile.id, 'jo');
    await r.threads.add(discord);
    const finals: unknown[] = [];
    const stop = r.streams.bus(key).listen((e) => {
      if (e.event === 'final') finals.push(e.data);
    });
    await r.threads.onMessage({
      channel: 'discord',
      chat: ref.chat,
      threadId: ref.thread,
      id: '1509024937422356781',
      authorId: '123456789012345678',
      authorIsBot: false,
      content: 'check',
      mentionsMe: false,
    });
    await settle();
    stop();
    profiles.set(profile.id, teamProfile('investigator', 'Scout'));
    const expected = {
      id,
      author: WEB_ME,
      authorName: 'Skipper',
      authorId: 'operator',
    };
    expect(finals[0]).toMatchObject(expected);
    expect((await messagesOf(r, encodeURIComponent(key)))[0]).toMatchObject(
      expected,
    );
  });

  test('ordinary agent and personal chat replies remain unattributed', async () => {
    const profiles = new Map(PROFILES);
    profiles.set('personal', {
      ...profiles.get('operator')!,
      id: 'personal',
      personalChat: true,
    });
    const r = await rig({ profiles });
    for (const profile of ['personal', 'investigator']) {
      const response = await r.call('/api/threads', {
        body: { text: 'hi', profile },
      });
      const { thread } = await response.json();
      expect(thread.profile).toBe(profile);
      await settle();
      const reply = (await messagesOf(r, thread.id)).at(-1);
      expect(reply).toMatchObject({ author: WEB_ME, role: 'assistant' });
      expect(reply).not.toHaveProperty('authorName');
      expect(reply).not.toHaveProperty('authorId');
    }
  });
});

describe('the event stream', () => {
  test.each(['private', 'household', 'share'] as const)(
    'only live private owners see snapshot details (%s)',
    async (visibility) => {
      const r = await rig();
      const ref = webRef(crypto.randomUUID());
      await r.rows.create(ref, 'operator', 'jo', undefined, {
        visibility: visibility === 'share' ? 'private' : visibility,
      });
      const path = `/api/threads/${ref.thread}/events`;
      const stream = await r.call(path);
      const reading = readEvents(stream, visibility === 'household' ? 4 : 3);
      if (visibility === 'share')
        expect(
          (
            await r.call(`/api/threads/${ref.thread}`, {
              method: 'PATCH',
              body: { visibility: 'household' },
            })
          ).status,
        ).toBe(200);
      const last = r.channel.bus(ref.thread).last;
      const inspector = {
        tiers: [1],
        skills: 0,
        repositoryInstructions: 0,
        repositorySkills: 0,
        agentMemory: false,
        sharedMemory: false,
        customPersona: false,
        agentInstructions: false,
        tools: 0,
        shell: false,
        delegation: false,
      };
      rememberInspector(inspector, {
        owner: 'jo',
        memory: 'included',
        excluded: ['bash'],
      });
      const canvas = r.channel.canvas(ref, 'jo');
      await canvas.tool!({
        id: 'context',
        state: 'complete',
        title: 'Context',
        context: { used: 1, limit: 2, inspector },
      });
      await canvas.final('OK', 'done');
      const events = await reading;
      const snapshots = events.filter(
        (e) => e.event === 'tool' || e.event === 'final',
      );
      expect(snapshots).toHaveLength(2);
      for (const e of snapshots)
        expect(JSON.stringify(e).includes('snapshotDetails')).toBe(
          visibility === 'private',
        );
      const replay = await fetch(r.url + path, {
        headers: {
          [PROXY_AUTH_HEADER]: 'Bearer valid',
          [PROXY_LOGIN_HEADER]: JO,
          'last-event-id': String(last),
        },
      });
      expect(JSON.stringify(await readEvents(replay, 2))).not.toContain(
        'snapshotDetails',
      );
      expect(JSON.stringify(await messagesOf(r, ref.thread))).not.toContain(
        'snapshotDetails',
      );
    },
  );
  test('reasserts idle after the heartbeat in case the end of a turn was missed', async () => {
    const r = await rig();
    const thread = await opened(r, 'warm up');
    const res = await r.call(`/api/threads/${thread.id}/events`);
    const reading = readEvents(res, 3);
    await clock.advance(PING_MS);
    expect((await reading).slice(1)).toEqual([
      { id: null, event: 'ping', data: {} },
      { id: null, event: 'state', data: { busy: false } },
    ]);
  });

  test('shows writing instead of draft text and stays active across heartbeats', async () => {
    const held = Promise.withResolvers<void>();
    const r = await rig({
      script: () => [{ text: 'First words' }, { until: held.promise }],
    });
    const thread = await opened(r, 'brief answer');
    const res = await r.call(`/api/threads/${thread.id}/events`);
    const reading = readEvents(res, 5);
    await clock.advance(PING_MS * 2);
    expect(await reading).toEqual([
      { id: null, event: 'state', data: { busy: true } },
      { id: null, event: 'working', data: {} },
      { id: null, event: 'live', data: { text: '', status: 'Writing...' } },
      { id: null, event: 'ping', data: {} },
      { id: null, event: 'ping', data: {} },
    ]);
    held.resolve();
    await settle();
    expect((await messagesOf(r, thread.id)).at(-1)?.text).toBe('First words');
  });

  test('an idle reconnect preserves notices without reopening a stale turn', async () => {
    const r = await rig();
    const thread = await opened(r, 'warm up');
    const key = threadKey(webRef(thread.id));
    r.streams.working(key);
    r.streams.tool(key, { id: 'old', title: 'read', state: 'in_progress' });
    r.streams.step(key, 'Old step');
    r.streams.liveUpdate(key, 'old text', 'thinking…');
    r.streams.notice(key, 'Check your connection');
    const res = await r.call(`/api/threads/${thread.id}/events`);
    expect(await readEvents(res, 2)).toEqual([
      { id: null, event: 'state', data: { busy: false } },
      { id: null, event: 'notice', data: { text: 'Check your connection' } },
    ]);
  });

  test('reads only the requested frames from a coalesced chunk', async () => {
    const response = new Response(
      'event: state\ndata: {"busy":false}\n\nevent: presence\ndata: {}\n\n',
    );
    expect(await readEvents(response, 1)).toEqual([
      { id: null, event: 'state', data: { busy: false } },
    ]);
  });

  test('shows model changes as they happen and keeps them with the reply', async () => {
    const r = await rig();
    const thread = await opened(r, 'warm up');
    const res = await r.call(`/api/threads/${thread.id}/events`);
    const reading = readEvents(res, 4);
    const canvas = r.channel.canvas(webRef(thread.id));
    const models = ['openai-codex/gpt-6-sol', 'aperture/gpt-6-luna'];
    for (const model of models) await canvas.model?.(model);
    await canvas.final('done', 'done');
    const steps = models.map((model) => `Model: ${model}`);
    const events = await reading;
    expect(events.slice(1, 3).map(({ data }) => data)).toEqual(
      steps.map((text) => ({ text })),
    );
    expect((await messagesOf(r, thread.id)).at(-1)?.steps).toEqual(steps);
  });

  test("carries a turn's events in order, each with a rising id", async () => {
    const r = await rig();
    const thread = await opened(r, 'warm up');
    const res = await r.call(`/api/threads/${thread.id}/events`);
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    const reading = readEvents(res, 9);
    const canvas = r.channel.canvas(webRef(thread.id));
    const call = {
      id: 't1',
      title: 'kubectl get nodes',
      state: 'in_progress',
    } as const;
    await canvas.working?.();
    await canvas.working?.();
    await canvas.live('a', 'thinking');
    await canvas.tool?.(call);
    await canvas.step?.('looked at the nodes');
    await canvas.tool?.({ ...call, state: 'complete' });
    const followUp = { id: 't2', title: 'wake', state: 'complete' } as const;
    await canvas.tool?.(followUp);
    await canvas.live('all good', null);
    await canvas.final('all good', 'done');
    const [state, ...events] = await reading;
    expect(state).toEqual({ id: null, event: 'state', data: { busy: false } });
    expect(events.map((e) => e.event)).toEqual([
      'working',
      'live',
      'tool',
      'step',
      'tool',
      'tool',
      'live',
      'final',
    ]);
    const ids = events.map((e) => e.id ?? 0);
    expect(ids).toEqual(ids.map((_, n) => (ids[0] ?? 0) + n));
    const tools = [
      { ...call, state: 'complete' as const, afterSteps: 0 },
      { ...followUp, afterSteps: 1 },
    ];
    expect(events[2]?.data).toEqual({ ...call, afterSteps: 0 });
    expect(events[4]?.data).toEqual(tools[0]);
    expect(events.at(-1)?.data).toMatchObject({
      role: 'assistant',
      text: 'all good',
      outcome: 'done',
      tools,
      steps: ['looked at the nodes'],
    });
    expect((await messagesOf(r, thread.id)).at(-1)?.tools).toEqual(tools);
  });

  test('Last-Event-ID resumes from the ring, and an id it no longer holds gets a reset', async () => {
    const r = await rig();
    const thread = await opened(r, 'warm up');
    const ref = webRef(thread.id);
    const bus = r.channel.bus(thread.id);
    await r.channel.post(ref, 'one');
    const mark = bus.last;
    await r.channel.post(ref, 'two');
    await r.channel.post(ref, 'three');
    const events = (lastId: string) =>
      fetch(`${r.url}/api/threads/${thread.id}/events`, {
        headers: {
          [PROXY_AUTH_HEADER]: 'Bearer valid',
          [PROXY_LOGIN_HEADER]: JO,
          'last-event-id': lastId,
        },
      });

    const resumed = await readEvents(await events(String(mark)), 3);
    expect(resumed.slice(0, 2).map((e) => (e.data as WebMessage).text)).toEqual(
      ['two', 'three'],
    );
    expect(resumed[2]).toEqual({
      id: null,
      event: 'state',
      data: { busy: false },
    });
    expect(resumed[0]?.id).toBe(mark + 1);

    for (const lost of ['1', 'garbage', String(bus.last + 10)]) {
      const reset = await readEvents(await events(lost), 2);
      expect(reset).toEqual([
        { id: bus.last, event: 'reset', data: {} },
        { id: null, event: 'state', data: { busy: false } },
      ]);
    }
  });
});

describe('an idle event bus', () => {
  function channelWith(running: Set<string> = new Set()) {
    return new WebChannel({
      people: registry(),
      store: new MemoryWebStore(clock),
      clock,
      log: new RecordingLog(),
      busy: (id) => running.has(id),
    });
  }

  test('is dropped once it has had no listener and no event for a while', async () => {
    const channel = channelWith();
    const bus = channel.bus('t');
    bus.emit('step', { text: 'one' });
    await clock.advance(BUS_IDLE_MS - 1_000);
    bus.emit('step', { text: 'two' });
    await clock.advance(BUS_IDLE_MS - 1_000);
    expect(channel.holds('t')).toBe(true);
    await clock.advance(2_000);
    expect(channel.holds('t')).toBe(false);
  });

  test('stays while someone listens, and goes a while after they leave', async () => {
    const channel = channelWith();
    const unlisten = channel.bus('t').listen(() => {});
    await clock.advance(3 * BUS_IDLE_MS);
    expect(channel.holds('t')).toBe(true);
    unlisten();
    await clock.advance(BUS_IDLE_MS - 1_000);
    expect(channel.holds('t')).toBe(true);
    await clock.advance(1_000);
    expect(channel.holds('t')).toBe(false);
  });

  test('stays while its thread has a turn under way', async () => {
    const running = new Set(['t']);
    const channel = channelWith(running);
    channel.bus('t');
    await clock.advance(3 * BUS_IDLE_MS);
    expect(channel.holds('t')).toBe(true);
    running.delete('t');
    await clock.advance(BUS_IDLE_MS);
    expect(channel.holds('t')).toBe(false);
  });

  test('a reconnect after the bus is dropped gets a reset, and later ids keep rising', async () => {
    const r = await rig();
    const thread = await opened(r, 'warm up');
    await r.channel.post(webRef(thread.id), 'before');
    const seen = r.channel.bus(thread.id).last;
    await clock.advance(BUS_IDLE_MS + 1_000);
    expect(r.channel.holds(thread.id)).toBe(false);
    const res = await fetch(`${r.url}/api/threads/${thread.id}/events`, {
      headers: {
        [PROXY_AUTH_HEADER]: 'Bearer valid',
        [PROXY_LOGIN_HEADER]: JO,
        'last-event-id': String(seen),
      },
    });
    const [reset] = await readEvents(res, 1);
    expect(reset?.event).toBe('reset');
    expect(reset?.id ?? 0).toBeGreaterThan(seen);
  });
});

describe('EventBus', () => {
  test('keeps the last events, and a reconnect older than the ring is reset', () => {
    const bus = new EventBus(1_000);
    for (let n = 0; n < RING_SIZE + 100; n += 1) bus.emit('step', { n });
    expect(bus.last).toBe(1_000 + RING_SIZE + 100);
    expect(bus.since(bus.last - 3)).toMatchObject({ reset: false });
    const caught = bus.since(bus.last - 3);
    expect(caught.reset ? [] : caught.events.map((e) => e.id)).toEqual([
      bus.last - 2,
      bus.last - 1,
      bus.last,
    ]);
    expect(bus.since(1_050)).toEqual({ reset: true, head: bus.last });
    expect(bus.since(bus.last)).toEqual({ reset: false, events: [] });
  });

  test('a live frame replaces the one before it in the ring, never what listeners heard', () => {
    const bus = new EventBus(0);
    const heard: string[] = [];
    bus.listen((event) => heard.push(event.event));
    bus.emit('working', {});
    bus.emit('live', { text: 'a' });
    bus.emit('live', { text: 'ab' });
    bus.emit('final', {});
    expect(heard).toEqual(['working', 'live', 'live', 'final']);
    const caught = bus.since(0);
    expect(
      caught.reset ? [] : caught.events.map((e) => [e.id, e.event]),
    ).toEqual([
      [1, 'working'],
      [3, 'live'],
      [4, 'final'],
    ]);
  });
});

test('passes an image-only turn through and serves bytes only to the owning browser', async () => {
  const r = await rig({ script: () => [{ text: 'I see it' }] });
  const image = {
    name: 'Clipboard.png',
    mimeType: 'image/png',
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/9uoAAAAASUVORK5CYII=',
  };
  const original = r.brain.prompt.bind(r.brain);
  const captured: unknown[] = [];
  r.brain.prompt = (...params) => {
    captured.push(params[3].image);
    return original(...params);
  };
  const path = '/api/threads';
  expect(
    (
      await r.call(path, {
        body: { text: '', image: { ...image, mimeType: 'image/jpeg' } },
      })
    ).status,
  ).toBe(400);
  const response = await r.call(path, { body: { text: '', image } });
  expect(response.status).toBe(201);
  const { thread } = await response.json();
  await settle();
  expect(captured).toEqual([
    { type: 'image', mimeType: image.mimeType, data: image.data },
  ]);
  const { messages } = await (
    await r.call(`${path}/${thread.id}/messages`)
  ).json();
  expect(messages[0]).toMatchObject({ imageName: image.name, role: 'user' });
  expect(JSON.stringify(messages)).not.toContain(image.data);
  const url = `${path}/${thread.id}/images/${messages[0].id}`;
  expect((await r.call(url, { login: KID })).status).toBe(404);
  const bytes = await r.call(url);
  expect(bytes.headers.get('content-type')).toBe('image/png');
  expect(bytes.headers.get('x-content-type-options')).toBe('nosniff');
  expect(Buffer.from(await bytes.arrayBuffer()).toString('base64')).toBe(
    image.data,
  );
});

test('delivers multiple screenshots in order and serves each by index', async () => {
  const r = await rig({ script: () => [{ text: 'I see both' }] });
  const image = {
    name: 'Clipboard.png',
    mimeType: 'image/png',
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/9uoAAAAASUVORK5CYII=',
  };
  const second = {
    ...image,
    name: 'Second.png',
    data: Buffer.concat([
      Buffer.from(image.data, 'base64'),
      Buffer.from([0]),
    ]).toString('base64'),
  };
  const images = [image, second];
  const original = r.brain.prompt.bind(r.brain);
  const captured: unknown[] = [];
  r.brain.prompt = (...params) => {
    captured.push(params[3].images);
    return original(...params);
  };
  const path = '/api/threads';
  const response = await r.call(path, { body: { text: '', images } });
  expect(response.status).toBe(201);
  const { thread } = await response.json();
  await settle();
  expect(captured).toEqual([
    images.map(({ mimeType, data }) => ({ type: 'image', mimeType, data })),
  ]);
  const { messages } = await (
    await r.call(`${path}/${thread.id}/messages`)
  ).json();
  expect(messages[0].imageNames).toEqual(images.map(({ name }) => name));
  expect(JSON.stringify(messages)).not.toContain(image.data);
  const url = `${path}/${thread.id}/images/${messages[0].id}?index=1`;
  expect((await r.call(url, { login: KID })).status).toBe(404);
  const bytes = await r.call(url);
  expect(bytes.status).toBe(200);
  expect(Buffer.from(await bytes.arrayBuffer()).toString('base64')).toBe(
    second.data,
  );
  const tooMany = await r.call(path, {
    body: {
      text: '',
      images,
      attachments: Array.from({ length: 3 }, () => ({
        name: 'log.txt',
        type: 'text/plain',
        text: 'log',
      })),
    },
  });
  expect(tooMany.status).toBe(400);
  const padded = Buffer.alloc(IMAGE_MAX_BYTES / 2 + 1);
  Buffer.from(image.data, 'base64').copy(padded);
  const large = { ...image, data: padded.toString('base64') };
  const oversized = await r.call(path, {
    body: { text: '', images: [large, large] },
  });
  expect(oversized.status).toBe(400);
  expect(await oversized.text()).toContain('4 MiB combined');
});

test('attaches worker screenshots to the current web thread without exposing image bytes in message history', async () => {
  const r = await rig({ script: () => [{ text: 'Preview' }] });
  const response = await r.call('/api/threads', { body: { text: 'Preview' } });
  const { thread } = await response.json();
  await settle();
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/9uoAAAAASUVORK5CYII=',
    'base64',
  );
  const worker = {
    readBinaryFile: async (path: string) => ({
      ok: true as const,
      value: path.endsWith('large.png')
        ? Buffer.alloc(IMAGE_MAX_BYTES + 1)
        : path.endsWith('invalid.png')
          ? Buffer.from('not a PNG')
          : png,
    }),
  };
  const tool = attachImageTool(
    () => worker,
    async (image) => {
      await r.channel.store(thread.id, {
        role: 'assistant',
        author: WEB_ME,
        text: '',
        image,
      });
    },
  );
  for (const path of ['/tmp/invalid.png', '/tmp/large.png']) {
    expect(
      (await tool.execute({ path }, {} as never, BACKGROUND_CONTEXT)).isError,
    ).toBe(true);
  }
  expect(
    (
      await tool.execute(
        { path: '/tmp/preview.png' },
        {} as never,
        BACKGROUND_CONTEXT,
      )
    ).isError,
  ).toBeUndefined();
  const { messages } = await (
    await r.call(`/api/threads/${thread.id}/messages`)
  ).json();
  const attachments = messages.filter(
    (message: WebMessage) => message.imageName,
  );
  expect(attachments).toEqual([
    expect.objectContaining({ role: 'assistant', imageName: 'preview.png' }),
  ]);
  expect(JSON.stringify(attachments)).not.toContain(png.toString('base64'));
  const url = `/api/threads/${thread.id}/images/${attachments[0].id}`;
  expect((await r.call(url, { login: KID })).status).toBe(404);
  const bytes = await r.call(url);
  expect(bytes.headers.get('cache-control')).toBe('private, no-store');
  expect(Buffer.from(await bytes.arrayBuffer())).toEqual(png);
});

describe('platform threads', () => {
  test('historical Slack rows stay stored without a live archive route', async () => {
    const r = await rig({
      archive: {
        owns: async () => true,
        title: async () => 'Legacy',
        page: async () => ({ messages: [], hasEarlier: false }),
      },
    });
    const { key } = await r.rows.open(
      { channel: 'slack', chat: 'C1', thread: '1760000000.000001' },
      'operator',
      'jo',
    );
    expect(key).toBe('slack:C1:1760000000.000001');
    expect(await (await r.call('/api/threads?scope=external')).json()).toEqual({
      threads: [],
    });
    const path = `/api/threads/${encodeURIComponent(key)}/messages`;
    expect((await r.call(path)).status).toBe(404);
    expect((await r.call(path, { body: { text: 'no' } })).status).toBe(404);
    expect(await r.rows.get(key)).not.toBeNull();
  });

  test('an owned Discord reply posts once and runs in the existing Discord thread', async () => {
    const posted: { person: string; text: string }[] = [];
    const id = '1509024937422356781';
    let owner = 'jo';
    const r = await rig({
      script: (prompt) => [{ text: `answer: ${prompt}` }],
      archive: {
        owns: async (_row, person) => person === owner,
        title: async () => 'Discord',
        page: async () => ({ messages: [], hasEarlier: false }),
        sendDiscord: async (_row, person, text) => {
          posted.push({ person, text });
          return { id, authorId: '123456789012345678' };
        },
      },
    });
    const ref = {
      channel: 'discord' as const,
      chat: 'C1',
      thread: '1509024937422356780',
    };
    await r.rows.create(ref, 'operator', 'jo');
    const discord = new FakeChannel(
      'UBOT',
      new Set(['123456789012345678']),
      new Set(['C1']),
    );
    (discord as { name: string }).name = 'discord';
    await r.threads.add(discord);
    const path = `/api/threads/${encodeURIComponent(threadKey(ref))}/messages`;
    expect(
      (await r.call(path, { login: KID, body: { text: 'no' } })).status,
    ).toBe(404);
    expect(
      (
        await r.call(path, {
          origin: 'https://elsewhere.example',
          body: { text: 'no' },
        })
      ).status,
    ).toBe(403);
    const response = await r.call(path, { body: { text: 'hello Discord' } });
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({
      message: { id, role: 'user', text: 'hello Discord' },
    });
    await settle();
    expect(discord.canvases.get(ref.thread)?.outcome).toBe('done');
    expect(discord.askers).toEqual(['123456789012345678']);
    expect(r.brain.prompts).toEqual(['hello Discord']);
    expect(await r.messages.page(ref.thread, { limit: 10 })).toEqual([]);
    const job = { ...ref, thread: '1509024937422356782' };
    await r.rows.create(job, 'dreamer', 'jo');
    expect(
      (
        await r.call(
          `/api/threads/${encodeURIComponent(threadKey(job))}/messages`,
          {
            body: { text: 'not an interactive thread' },
          },
        )
      ).status,
    ).toBe(403);
    owner = 'someone-else';
    expect(
      (await r.call(path, { body: { text: 'no longer mine' } })).status,
    ).toBe(404);
    expect(posted).toEqual([{ person: 'jo', text: 'hello Discord' }]);
  });
  test('a missing or mismatched platform account cannot dispatch as another person', async () => {
    const r = await rig({
      archive: {
        owns: async () => true,
        page: async () => ({ messages: [], hasEarlier: false }),
        title: async () => 'Discord',
        sendDiscord: async () => ({
          id: '1509024937422356781',
          authorId: 'UOTHER',
        }),
      },
    });
    const ref = {
      channel: 'discord' as const,
      chat: 'C1',
      thread: '1509024937422356780',
    };
    await r.threads.add(
      Object.assign(
        new FakeChannel(
          'BOT',
          new Set(['123456789012345678', 'UOTHER']),
          new Set([ref.chat]),
        ),
        { name: 'discord' as const },
      ),
    );
    const { key } = await r.rows.open(ref, 'investigator', 'jo');
    const path = `/api/threads/${encodeURIComponent(key)}`;
    expect(
      await (await r.call('/api/threads', { login: KID })).json(),
    ).toMatchObject({
      threads: [{ canDrive: false, canReply: false, canStop: false }],
    });
    expect(
      (await r.call(`${path}/stop`, { login: KID, body: {} })).status,
    ).toBe(403);
    for (const login of [KID, JO])
      expect(
        (await r.call(`${path}/messages`, { login, body: { text: 'no' } }))
          .status,
      ).toBe(403);
    await settle();
    expect(r.brain.prompts).toEqual([]);
  });

  test('lists and pages private Discord calls without a Discord archive source', async () => {
    const discordCalls = new MemoryWebStore();
    const r = await rig({ discordCalls });
    const ref = discordCallRef(crypto.randomUUID());
    const key = threadKey(ref);
    await r.rows.create(ref, 'operator', 'jo');
    await discordCalls.add(ref.thread, {
      role: 'user',
      author: 'jo',
      text: 'hello',
    });
    const reply = await discordCalls.add(ref.thread, {
      role: 'assistant',
      author: 'mate',
      text: 'hi',
    });
    const read = `/api/threads/${encodeURIComponent(key)}/messages`;
    expect(
      (await (await r.call('/api/threads')).json()).threads,
    ).toContainEqual(
      expect.objectContaining({
        id: key,
        source: 'discord',
        title: 'hello',
        canDrive: false,
        canReply: false,
        canStop: false,
      }),
    );
    expect(
      await (await r.call(`${read}?before=${reply.id}`)).json(),
    ).toMatchObject({
      messages: [{ text: 'hello' }],
      hasEarlier: false,
    });
    expect((await r.call(read, { body: { text: 'no' } })).status).toBe(404);
    for (const action of ['stop', 'subagents/worker/stop', 'sandbox/suspend']) {
      expect(
        (
          await r.call(`/api/threads/${encodeURIComponent(key)}/${action}`, {
            body: {},
          })
        ).status,
      ).toBe(404);
    }
    await r.rows.delete(key);
    await r.rows.create(ref, 'operator', 'someone-else');
    expect((await r.call(read)).status).toBe(404);
    expect((await (await r.call('/api/threads')).json()).threads).toEqual([]);
  });
  test('verifies owner for list, read, SSE, and stop, and refuses write without send handler', async () => {
    let owner = 'jo';
    const archive: WebArchive = {
      owns: async (_row, person) => person === owner,
      title: async () => 'My Discord conversation',
      page: async () => ({
        messages: [
          {
            id: '1509024937422356780',
            role: 'user',
            author: 'jo',
            text: 'hello',
            tools: [],
            steps: [],
            outcome: null,
            createdAt: new Date(0).toISOString(),
          },
        ],
        hasEarlier: false,
      }),
    };
    const r = await rig({ archive });
    const ref = {
      channel: 'discord' as const,
      chat: 'C1',
      thread: '1509024937422356780',
    };
    await r.rows.open(ref, 'operator');
    const key = encodeURIComponent(threadKey(ref));
    const listed = await (await r.call('/api/threads')).json();
    expect(listed.threads).toContainEqual(
      expect.objectContaining({
        source: 'discord',
        id: threadKey(ref),
        canDrive: false,
        canReply: false,
        canStop: true,
      }),
    );
    expect(
      (await (await r.call(`/api/threads/${key}/messages`)).json()).messages[0]
        .text,
    ).toBe('hello');
    expect(
      (
        await r.call(`/api/threads/${key}/messages`, {
          method: 'POST',
          body: { text: 'no' },
        })
      ).status,
    ).toBe(404);
    expect((await r.call(`/api/threads/${key}/events`)).status).toBe(200);
    expect(
      (await r.call(`/api/threads/${key}/stop`, { method: 'POST' })).status,
    ).toBe(202);
    owner = 'nobody';
    expect((await r.call(`/api/threads/${key}/messages`)).status).toBe(404);
    expect((await r.call(`/api/threads/${key}/events`)).status).toBe(404);
    expect(
      (await r.call(`/api/threads/${key}/stop`, { method: 'POST' })).status,
    ).toBe(404);
    expect((await (await r.call('/api/threads')).json()).threads).toEqual([]);
  });

  test('streams a Discord-started turn natively and over SSE, and hydrates traces on later reads', async () => {
    const ref = {
      channel: 'discord' as const,
      chat: 'C1',
      thread: '1509024937422356777',
    };
    const key = threadKey(ref);
    const botMsgId = '1509024937422356888';
    const r = await rig({
      script: () => [
        { tool: { id: 't1', title: '$ ls', state: 'in_progress' } },
        { tool: { id: 't1', title: '$ ls', state: 'complete' } },
        { text: 'all clear' },
      ],
      archive: {
        owns: async (_row, person) => person === 'jo',
        title: async () => 'Discord check',
        page: async () => ({
          messages: [
            {
              id: botMsgId,
              role: 'assistant',
              author: 'mate',
              text: 'all clear',
              tools: [],
              steps: [],
              outcome: null,
              createdAt: new Date(0).toISOString(),
            },
          ],
          hasEarlier: false,
        }),
      },
    });
    const discord = new FakeChannel(
      'BOT',
      new Set(['123456789012345678']),
      new Set(['C1']),
    );
    (discord as { name: string }).name = 'discord';
    const origCanvas = discord.canvas.bind(discord);
    discord.canvas = (t, asker) => {
      const c = origCanvas(t, asker);
      c.lastMessageId = () => botMsgId;
      return c;
    };
    await r.threads.add(discord);
    await r.rows.open(ref, 'operator', 'jo');

    const res = await r.call(`/api/threads/${encodeURIComponent(key)}/events`);
    expect(res.status).toBe(200);
    const reading = readEvents(res, 7);

    await r.threads.onMessage({
      channel: 'discord',
      id: '1509024937422356778',
      chat: 'C1',
      threadId: ref.thread,
      authorId: '123456789012345678',
      authorIsBot: false,
      content: 'check cluster',
      mentionsMe: false,
    });
    await settle();

    const events = await reading;
    const kinds = events.map((e) => e.event);
    expect(kinds).toContain('working');
    expect(kinds.filter((k) => k === 'tool')).toHaveLength(2);
    expect(kinds).toContain('final');
    const finalEvent = events.find((e) => e.event === 'final');
    expect(finalEvent?.data).toMatchObject({
      id: botMsgId,
      role: 'assistant',
      text: 'all clear',
      outcome: 'done',
      tools: [{ id: 't1', title: '$ ls', state: 'complete', afterSteps: 0 }],
    });
    expect(discord.canvases.get(ref.thread)?.answer).toBe('all clear');

    const paged = await messagesOf(r, encodeURIComponent(key));
    expect(paged[0]).toMatchObject({
      id: botMsgId,
      tools: [{ id: 't1', title: '$ ls', state: 'complete', afterSteps: 0 }],
      outcome: 'done',
    });
  });

  test('replays an in-progress LiveTurnSnapshot and sandbox when joining mid-turn', async () => {
    const ref = {
      channel: 'discord' as const,
      chat: 'C1',
      thread: '1509024937422356779',
    };
    const key = threadKey(ref);
    const held = Promise.withResolvers<void>();
    const r = await rig({
      script: () => [{ until: held.promise }, { text: 'done' }],
      archive: {
        owns: async (_row, person) => person === 'jo',
        title: async () => 'Live check',
        page: async () => ({ messages: [], hasEarlier: false }),
      },
    });
    const discord = new FakeChannel(
      'BOT',
      new Set(['123456789012345678']),
      new Set(['C1']),
    );
    (discord as { name: string }).name = 'discord';
    await r.threads.add(discord);
    await r.rows.open(ref, 'operator', 'jo');
    await r.threads.onMessage({
      channel: 'discord',
      id: '1509024937422356780',
      chat: ref.chat,
      threadId: ref.thread,
      authorId: '123456789012345678',
      authorIsBot: false,
      content: 'check cluster',
      mentionsMe: false,
    });
    await settle();
    const workerMetricsUrl = 'https://grafana.example/d/pod?var-pod=worker-1';
    r.streams.setSandbox(key, 'sb-live-1', workerMetricsUrl);
    r.streams.tool(key, { id: 'c1', title: '$ ls', state: 'in_progress' });
    r.streams.step(key, 'Model: openai-codex/gpt-6-sol');
    r.streams.liveUpdate(key, 'partial answer', 'running');

    const res = await r.call(`/api/threads/${encodeURIComponent(key)}/events`);
    expect(res.status).toBe(200);
    const events = await readEvents(res, 5);
    held.resolve();
    await settle();
    expect(events).toEqual([
      {
        id: null,
        event: 'state',
        data: { busy: true, sandbox: 'sb-live-1', workerMetricsUrl },
      },
      { id: null, event: 'working', data: {} },
      {
        id: null,
        event: 'tool',
        data: { id: 'c1', title: '$ ls', state: 'in_progress', afterSteps: 0 },
      },
      {
        id: null,
        event: 'step',
        data: { text: 'Model: openai-codex/gpt-6-sol' },
      },
      {
        id: null,
        event: 'live',
        data: { text: 'partial answer', status: 'running' },
      },
    ]);
  });

  test('stops a running Discord turn from the web and posts web-to-Discord replies', async () => {
    const held = Promise.withResolvers<void>();
    const posted: string[] = [];
    let serial = 0;
    const ref = {
      channel: 'discord' as const,
      chat: 'C1',
      thread: '1509024937422356780',
    };
    const key = threadKey(ref);
    const encoded = encodeURIComponent(key);
    const callRef = discordCallRef(crypto.randomUUID());
    const callKey = encodeURIComponent(threadKey(callRef));
    const r = await rig({
      script: () => [{ until: held.promise }, { text: 'done' }],
      archive: {
        owns: async (_row, person) => person === 'jo',
        title: async () => 'Discord thread',
        page: async () => ({ messages: [], hasEarlier: false }),
        sendDiscord: async (_row, _person, text) => {
          posted.push(text);
          return {
            id: String(1509024937422356900n + BigInt(++serial)),
            authorId: '123456789012345678',
          };
        },
      },
    });
    const discord = new FakeChannel(
      'BOT',
      new Set(['123456789012345678']),
      new Set(['C1']),
    );
    (discord as { name: string }).name = 'discord';
    await r.threads.add(discord);
    await r.rows.open(ref, 'operator', 'jo');
    await r.rows.create(callRef, 'operator', 'jo');

    expect(
      await (await r.call('/api/threads?scope=external')).json(),
    ).toMatchObject({
      threads: [{ id: key, canDrive: true, canReply: true, canStop: true }],
    });
    const sent = await r.call(`/api/threads/${encoded}/messages`, {
      body: { text: 'hello Discord' },
    });
    expect(sent.status).toBe(202);
    expect(posted).toEqual(['hello Discord']);
    await settle();

    expect(
      (await r.call(`/api/threads/${encoded}/stop`, { login: KID, body: {} }))
        .status,
    ).toBe(404);
    expect(
      (await r.call(`/api/threads/${encoded}/stop`, { body: {} })).status,
    ).toBe(202);
    held.resolve();
    await settle();
    expect(discord.canvases.get(ref.thread)?.outcome).toBe('stopped');

    expect(
      (
        await r.call(`/api/threads/${callKey}/messages`, {
          body: { text: 'no' },
        })
      ).status,
    ).toBe(404);
    expect(
      (await r.call(`/api/threads/${callKey}/stop`, { body: {} })).status,
    ).toBe(404);
    expect((await r.call(`/api/threads/${callKey}/events`)).status).toBe(404);
  });
});

test('archive listing bounds platform lookups to the newest interactive rows', async () => {
  let checked = 0;
  const r = await rig({
    archive: {
      owns: async () => {
        checked += 1;
        return true;
      },
      title: async () => 'History',
      page: async () => ({ messages: [], hasEarlier: false }),
    },
  });
  for (let i = 0; i < 30; i++)
    await r.rows.open(
      { channel: 'discord', chat: 'C1', thread: `${1760000000 + i}000000001` },
      'operator',
    );
  const web = await opened(r, 'hello');
  const local = await (await r.call('/api/threads?scope=web')).json();
  expect(local.threads.map((thread: { id: string }) => thread.id)).toEqual([
    web.id,
  ]);
  expect(checked).toBe(0);
  const listed = await (await r.call('/api/threads?scope=external')).json();
  expect(checked).toBe(25);
  expect(listed.threads).toHaveLength(25);
});

describe('cross-site requests', () => {
  test('a change from another origin is refused and runs nothing', async () => {
    const r = await rig();
    for (const origin of ['https://evil.example', null]) {
      const res = await r.call('/api/threads', {
        body: JSON.stringify({ text: 'rm -rf the lab' }),
        type: 'text/plain;charset=UTF-8',
        origin,
      });
      expect(res.status).toBe(403);
    }
    const thread = await opened(r, 'hello');
    const stop = await r.call(`/api/threads/${thread.id}/stop`, {
      method: 'POST',
      origin: 'https://evil.example',
    });
    expect(stop.status).toBe(403);
    const listed = await (await r.call('/api/threads')).json();
    expect(listed.threads).toHaveLength(1);
  });
});

describe('browser calls', () => {
  test('authenticates the proxy, origin and owner before binding a call', async () => {
    const r = await rig();
    const api = new WebApi({
      profiles: PROFILES,
      threads: r.threads,
      rows: r.rows,
      messages: r.messages,
      fallback: () => false,
      channel: r.channel,
      people: registry(),
      proxyAuth: { verify: async (token) => token === 'valid' },
      voices: [
        { id: 'pvc', label: 'PVC', voiceId: 'WxSn1mAg3IRQM6KmJoAQ' },
        { id: 'spuds', label: 'Spuds Oxley', voiceId: 'NOpBlnGInO9m6vDvFkFC' },
        { id: 'vector', label: 'Vector', voiceId: 'NoiYxL9g25M4orC8Q0ls' },
      ],
      defaultVoiceId: 'WxSn1mAg3IRQM6KmJoAQ',
      clock,
      log: new RecordingLog(),
      metrics: r.metrics,
    });
    const server = {
      requestIP: () => ({ address: '127.0.0.1' }),
    } as unknown as Bun.Server<unknown>;
    const upgrade = (_person: unknown, thread: string, voice: string | null) =>
      Response.json({ thread, voice });
    const request = (
      thread: string,
      origin = r.url,
      login = JO,
      voice?: string,
    ) => {
      const url = new URL('/talk', r.url);
      if (thread) url.searchParams.set('thread', thread);
      if (voice !== undefined) url.searchParams.set('voice', voice);
      return new Request(url, {
        headers: {
          [PROXY_AUTH_HEADER]: 'Bearer valid',
          [PROXY_LOGIN_HEADER]: login,
          origin,
          upgrade: 'websocket',
        },
      });
    };
    const bad = await api.call(
      request('', r.url, JO, 'constructor'),
      server,
      upgrade,
    );
    expect(bad?.status).toBe(400);
    expect((await (await r.call('/api/threads')).json()).threads).toEqual([]);
    const created = await api.call(
      request('', r.url, JO, 'spuds'),
      server,
      upgrade,
    );
    if (!created) throw new Error('call did not answer');
    expect(created.status).toBe(200);
    const { thread: id, voice } = (await created.json()) as {
      thread: string;
      voice: string;
    };
    expect(voice).toBe('spuds');
    expect((await r.rows.get(threadKey(webRef(id))))?.person).toBe('jo');
    await r.messages.add(id, {
      role: 'user',
      author: 'jo',
      text: 'Check the backups.',
    });
    await r.messages.add(id, {
      role: 'assistant',
      author: 'mate',
      text: 'The backups are current.',
    });
    const defaultCall = await api.call(
      request(id),
      server,
      (_who, thread, selectedVoice, history) =>
        Response.json({ thread, voice: selectedVoice, history }),
    );
    expect(defaultCall?.status).toBe(200);
    expect(await defaultCall?.json()).toEqual({
      thread: id,
      voice: null,
      history: [
        { role: 'user', content: 'Check the backups.' },
        { role: 'agent', content: 'The backups are current.' },
      ],
    });
    const proxied = (origin: string) =>
      new Request(`http://mate.example:8081/talk?thread=${id}`, {
        headers: {
          [PROXY_AUTH_HEADER]: 'Bearer valid',
          [PROXY_LOGIN_HEADER]: JO,
          origin,
          upgrade: 'websocket',
        },
      });
    expect(
      (await api.call(proxied('https://mate.example'), server, upgrade))
        ?.status,
    ).toBe(200);
    expect(
      (await api.call(proxied('http://mate.example'), server, upgrade))?.status,
    ).toBe(403);
    expect(
      (await api.call(proxied('https://mate.example:8443'), server, upgrade))
        ?.status,
    ).toBe(403);
    expect(
      (await api.call(request(id, r.url, KID), server, upgrade))?.status,
    ).toBe(404);
    expect(
      (await api.call(request(id, 'https://other.example'), server, upgrade))
        ?.status,
    ).toBe(403);
    expect(
      (
        await api.call(
          request(id, r.url, 'stranger@example.com'),
          server,
          upgrade,
        )
      )?.status,
    ).toBe(403);
    expect(
      (await api.call(request('not-a-uuid'), server, upgrade))?.status,
    ).toBe(400);
    const plain = new Request(`${r.url}/talk`, {
      headers: {
        [PROXY_AUTH_HEADER]: 'Bearer valid',
        [PROXY_LOGIN_HEADER]: JO,
        origin: r.url,
      },
    });
    expect((await api.call(plain, server, upgrade))?.status).toBe(426);
  });
});

describe('the web listener', () => {
  test('adds its surface to the threads and serves on its own port', async () => {
    const people = registry();
    const rows = new MemoryThreadStore(clock);
    const log = new RecordingLog();
    const threads = new Threads({
      defaultProfile: () => 'operator',
      profiles: PROFILES,
      channels: [],
      brain: new StubBrain({ clock, script: () => [{ text: 'ok' }] }),
      store: rows,
      clock,
      log,
      config: {
        quietMs: 60_000,
        maxConcurrent: 3,
      },
    });
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-384' },
      true,
      ['sign', 'verify'],
    );
    const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
    const jwksDir = await mkdtemp(join(tmpdir(), 'mate-web-jwks-'));
    const jwksFile = join(jwksDir, 'jwks.json');
    await writeFile(
      jwksFile,
      JSON.stringify({
        keys: [{ ...jwk, kid: 'k1', alg: 'ES384', use: 'sig' }],
      }),
    );
    const head = Buffer.from(
      JSON.stringify({ alg: 'ES384', typ: 'JWT', kid: 'k1' }),
    ).toString('base64url');
    const body = Buffer.from(
      JSON.stringify({
        iss: 'https://oidc.example.test',
        aud: 'mate',
        sub: 'system:serviceaccount:kthx-engine:kthx-engine',
        exp: Math.floor(Date.now() / 1000) + 300,
      }),
    ).toString('base64url');
    const sig = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-384' },
      pair.privateKey,
      new TextEncoder().encode(`${head}.${body}`),
    );
    const proxyToken = `${head}.${body}.${Buffer.from(sig).toString('base64url')}`;
    const listener = webSide({
      config: {
        port: 0,
        peopleFile: '/unused',
        proxyAuth: {
          issuer: 'https://oidc.example.test',
          audience: 'mate',
          subject: 'system:serviceaccount:kthx-engine:kthx-engine',
          jwksFile,
        },
      },
      people,
      clock,
      log,
      metrics: new RecordingInstruments(),
    }).open({
      profiles: PROFILES,
      threads,
      rows,
      messages: new MemoryWebStore(clock),
      fallback: () => false,
    });
    await listener.start(threads);
    try {
      expect(threads.channelNames).toEqual(['web']);
      const res = await fetch(`http://127.0.0.1:${listener.port}/api/threads`, {
        method: 'POST',
        headers: {
          [PROXY_AUTH_HEADER]: `Bearer ${proxyToken}`,
          [PROXY_LOGIN_HEADER]: JO,
          'content-type': 'application/json',
          origin: `http://127.0.0.1:${listener.port}`,
        },
        body: JSON.stringify({ text: 'hi' }),
      });
      expect(res.status).toBe(201);
      listener.stop();
      const refused = await fetch(
        `http://127.0.0.1:${listener.port}/api/threads`,
        {
          method: 'POST',
          headers: {
            [PROXY_AUTH_HEADER]: `Bearer ${proxyToken}`,
            [PROXY_LOGIN_HEADER]: JO,
            'content-type': 'application/json',
            origin: `http://127.0.0.1:${listener.port}`,
          },
          body: JSON.stringify({ text: 'again' }),
        },
      );
      expect(refused.status).toBe(503);
    } finally {
      await listener.close();
      await rm(jwksDir, { recursive: true, force: true });
    }
  });
});

test('queues a summary from the opening prompt without a thread-list read', async () => {
  const rows = new MemoryThreadStore(clock);
  const sampled = Promise.withResolvers<readonly string[]>();
  const release = Promise.withResolvers<void>();
  const topics = new ThreadTopics(
    rows,
    async (lines) => {
      sampled.resolve(lines);
      await release.promise;
      return { title: 'DNS incident', summary: 'Trace lookup failures.' };
    },
    new RecordingLog(),
  );
  const r = await rig({ rows, topics });
  try {
    const res = await r.call('/api/threads', {
      body: { text: 'Investigate DNS' },
    });
    expect(res.status).toBe(201);
    expect((await res.json()).thread.topicPending).toBe(true);
    expect(await sampled.promise).toEqual(['Investigate DNS']);
  } finally {
    release.resolve();
  }
});

test('an operator admin can save an agent and select it after a restart', async () => {
  const settingsStore = new MemorySettingsStore();
  const agents = new AgentRegistry([], null, [CODEX_MODEL]);
  const first = await rig({ agents, settingsStore });
  const directory = '/api/admin/site-principals';
  expect((await first.call(directory, { login: KID })).status).toBe(403);
  const items = (await (await first.call(directory)).json()).items;
  expect(items).toContainEqual(
    expect.objectContaining({ value: JO, meta: 'Person' }),
  );
  expect(items).toContainEqual(
    expect.objectContaining({ value: 'operator-agent@kthx.dev' }),
  );
  const path = '/api/admin/agents';
  const sprite = {
    role: 'Designer',
    body: 'Cat',
    color: 'Mint',
    seed: 4294967295,
  };
  const body = {
    sprite,
    defaultModel: CODEX_MODEL,
    prompt: 'Review documentation',
    communication: {
      verbosity: 'detailed',
      progress: 'milestones',
      toolLabels: false,
      decisionMarker: false,
      completionSummary: true,
      instructions: 'Lead with the result.',
    },
    tools: ['read'],
    skills: [],
    setup: '',
    repositories: [],
  };
  const save = (id: string, definition: unknown, login = JO) =>
    first.call(`${path}/${id}`, { method: 'PUT', body: definition, login });
  expect((await save('docs', body, KID)).status).toBe(403);
  for (const bad of [
    { seed: -1 },
    { seed: 1.5 },
    { seed: 4294967296 },
    { role: 'other' },
    { body: 'other' },
    { color: 'red' },
    { tools: ['write'] },
  ]) {
    expect(
      (await save('docs', { ...body, sprite: { ...sprite, ...bad } })).status,
    ).toBe(400);
  }
  expect((await first.call(path, { login: KID })).status).toBe(403);
  expect((await save('operator', { ...body, setup: 'exit 0' })).status).toBe(
    400,
  );
  expect(
    (await save('docs', { ...body, grants: { kube: 'admin' } })).status,
  ).toBe(400);
  expect(
    (await save('operator', { ...body, defaultModel: 'unlisted/model' }))
      .status,
  ).toBe(400);
  const preview = (
    login: string,
    channel = 'web',
    mockRequester?: string | null,
  ) =>
    first.call(`${path}/docs/preview`, {
      login,
      method: 'POST',
      body: { definition: body, channel, mockRequester },
    });
  expect((await preview(KID)).status).toBe(403);
  expect((await preview(JO, 'other')).status).toBe(400);
  expect((await preview(JO, 'web', 'Name\n# Bad')).status).toBe(400);
  expect((await (await preview(JO)).json())[0].text).toBe('Jo');
  expect((await (await preview(JO, 'web', 'Example')).json())[0].text).toBe(
    'Example',
  );
  const previewResponse = await preview(JO, 'discord', null);
  expect(previewResponse.headers.get('cache-control')).toBe('no-store');
  expect(await previewResponse.json()).toEqual([
    { title: 'discord', source: 'Configured', text: body.prompt },
  ]);
  expect((await (await first.call('/api/me')).json()).profiles).not.toContain(
    'docs',
  );
  expect((await save('docs', body)).status).toBe(200);
  expect((await (await first.call('/api/me')).json()).profiles).toContain(
    'docs',
  );
  expect(
    (await (await first.call('/api/me', { login: KID })).json()).profiles,
  ).not.toContain('docs');

  const restored = new AgentRegistry([], null, [CODEX_MODEL]);
  const second = await rig({
    agents: restored,
    settingsStore,
  });
  const after = await (await second.call(path)).json();
  expect(after.models).toEqual([CODEX_MODEL]);
  expect(restored.profiles.get('docs')).toMatchObject({
    defaultModel: CODEX_MODEL,
    communication: body.communication,
  });
  expect((await (await second.call('/api/me')).json()).profileSprites).toEqual({
    operator: 'inky',
    docs: sprite,
  });
  expect(
    (await (await second.call('/api/me', { login: KID })).json())
      .profileSprites,
  ).not.toHaveProperty('docs');
  expect(
    after.agents.find((entry: { id: string }) => entry.id === 'docs')
      ?.definition,
  ).toEqual(body);
  const response = await second.call('/api/threads', {
    body: { profile: 'docs', text: 'Review this' },
  });
  expect(response.status).toBe(201);
  expect((await response.json()).thread).toMatchObject({
    profile: 'docs',
    sprite,
  });
});

describe('thread snapshot and suspend routes', () => {
  test('enforces access and busy checks, creates/restores/deletes checkpoints, and suspends active sandboxes', async () => {
    const records: SnapshotRecord[] = [];
    const state = {
      sandboxState: 'active' as 'active' | 'suspended' | 'snapshotted' | 'none',
    };
    const r = await rig({
      snapshots: {
        list: async (key) => records.filter((item) => item.threadKey === key),
        capture: async (ref, label) => {
          const item: SnapshotRecord = {
            id: `snap-${records.length + 1}`,
            threadKey: threadKey(ref),
            kind: 'checkpoint',
            trigger: 'manual',
            label: label ?? null,
            sandboxName: `crew-web-${ref.thread}`,
            s3Key: `threads/${ref.thread}/snap.tar.zst`,
            sizeBytes: 2048,
            sha256: 'cc'.repeat(32),
            codec: 'tar.zst',
            gitBranch: 'main',
            gitSha: '1234567890abcdef',
            gitDirty: false,
            shapeKey: 'default',
            createdAt: 10_000,
            expiresAt: 90_000,
          };
          records.unshift(item);
          return item;
        },
        restore: async (_ref, snapshotId) => {
          const found = records.find((item) => item.id === snapshotId);
          if (!found) throw new Error('missing snapshot');
          state.sandboxState = 'snapshotted';
          return found;
        },
        remove: async (_ref, snapshotId) => {
          const index = records.findIndex((item) => item.id === snapshotId);
          if (index < 0) return false;
          records.splice(index, 1);
          return true;
        },
        suspend: async () => {
          state.sandboxState = 'suspended';
          return 'suspended';
        },
      },
    });
    const thread = await opened(r, 'hello snapshots');
    const id = thread.id;

    const listEmpty = await r.call(`/api/threads/${id}/snapshots`);
    expect(listEmpty.status).toBe(200);
    expect(await listEmpty.json()).toEqual({ snapshots: [] });

    expect(
      (
        await r.call(`/api/threads/${id}/snapshots`, {
          login: KID,
          body: {},
        })
      ).status,
    ).toBe(404);

    const created = await r.call(`/api/threads/${id}/snapshots`, {
      body: { label: 'before edits' },
    });
    expect(created.status).toBe(201);
    const createdJson = (await created.json()) as {
      snapshot: { id: string; label: string | null; sizeBytes: number };
    };
    expect(createdJson.snapshot.label).toBe('before edits');
    expect(createdJson.snapshot.sizeBytes).toBe(2048);

    const suspended = await r.call(`/api/threads/${id}/sandbox/suspend`, {
      method: 'POST',
    });
    expect(suspended.status).toBe(200);
    expect(await suspended.json()).toEqual({ sandboxState: 'suspended' });
    expect(state.sandboxState).toBe('suspended');

    const restored = await r.call(
      `/api/threads/${id}/snapshots/${createdJson.snapshot.id}/restore`,
      { method: 'POST' },
    );
    expect(restored.status).toBe(200);
    expect(state.sandboxState).toBe('snapshotted');

    const removed = await r.call(
      `/api/threads/${id}/snapshots/${createdJson.snapshot.id}`,
      { method: 'DELETE' },
    );
    expect(removed.status).toBe(200);
    expect(records).toHaveLength(0);
  });

  test('returns SnapshotError status and message instead of STORE_DOWN on suspend failure', async () => {
    const { SnapshotError } = await import('../src/sandboxes.ts');
    const r = await rig({
      snapshots: {
        list: async () => [],
        capture: async () => {
          throw new SnapshotError(
            413,
            'snapshot archive exceeded limit of 268435456 bytes',
          );
        },
        restore: async () => {
          throw new SnapshotError(404, 'no such snapshot');
        },
        remove: async () => false,
        suspend: async () => {
          throw new SnapshotError(
            413,
            'snapshot archive exceeded limit of 268435456 bytes',
          );
        },
      },
    });
    const thread = await opened(r, 'suspend failure');
    const archive = await r.call(`/api/threads/${thread.id}`, {
      method: 'PATCH',
      body: { archived: true },
    });
    expect(archive.status).toBe(413);
    const suspendRes = await r.call(
      `/api/threads/${thread.id}/sandbox/suspend`,
      {
        method: 'POST',
      },
    );
    expect(suspendRes.status).toBe(413);
    expect(await suspendRes.json()).toEqual({
      error: 'snapshot archive exceeded limit of 268435456 bytes',
    });

    const captureRes = await r.call(`/api/threads/${thread.id}/snapshots`, {
      body: {},
    });
    expect(captureRes.status).toBe(413);
    expect(await captureRes.json()).toEqual({
      error: 'snapshot archive exceeded limit of 268435456 bytes',
    });
  });
});

describe('thread subagent routes and SSE replay', () => {
  const subView: SubagentStreamView = {
    id: '1-alpha',
    parentId: null,
    role: 'implementer',
    title: 'Fix auth',
    model: 'openai-codex/gpt-6-sol',
    isolation: 'worktree',
    mode: 'background',
    status: 'running',
    branch: 'mate/sub/1-alpha',
    worktreePath: '/workspace/.mate-worktrees/1-alpha',
    currentTool: 'edit src/auth.ts',
    toolCount: 2,
    turns: 1,
    costUsd: 0.015,
    createdAt: '2026-12-14T00:00:00.000Z',
    updatedAt: '2026-12-14T00:00:05.000Z',
    finishedAt: null,
    handoff: null,
    error: null,
  };
  test('an owned Discord chat without a sender permits Stop, not worker edits or private review', async () => {
    const channel = 'discord' as const;
    const people = registry();
    const authorId = people.get('jo')!.discordId!;
    const ref = {
      channel,
      chat: 'C1',
      thread: '1509024937422356780',
    };
    const archive = new OwnerArchive(
      'jo',
      new Map([[channel, authorId]]),
      new Map([
        [
          channel,
          {
            rootAuthor: async () => authorId,
            messages: async () => [],
            botId: 'BOT',
          },
        ],
      ]),
      clock,
    );
    const held = Promise.withResolvers<void>();
    const review = (include: boolean) =>
      include ? { ...subView, pendingReview: ['private draft'] } : subView;
    let revoke = false;
    const r = await rig({
      people,
      archive,
      script: () => [{ until: held.promise }],
      subagents: {
        list: async (_row, include) => [review(include)],
        transcript: async (_row, _id, include) => ({
          subagent: review(include),
          transcript: [],
        }),
        message: async () => true,
        setGate: async () => true,
        stop: async (_row, _id, authorize) => {
          if (revoke) people.applyProfileOverrides({ jo: 'investigator' });
          return authorize();
        },
      },
    });
    const native = Object.assign(
      new FakeChannel('BOT', new Set([authorId]), new Set([ref.chat])),
      { name: channel },
    );
    await r.threads.add(native);
    const { key } = await r.rows.open(ref, 'operator', 'jo');
    await r.threads.onMessage({
      channel,
      id: ref.thread,
      chat: ref.chat,
      threadId: ref.thread,
      authorId,
      authorIsBot: false,
      content: 'check',
      mentionsMe: false,
    });
    await settle();
    expect(r.brain.prompts).toEqual(['check']);
    const path = `/api/threads/${encodeURIComponent(key)}`;
    const worker = `${path}/subagents/${subView.id}`;
    const list = async () =>
      (await r.call('/api/threads?scope=external')).json();
    expect(await list()).toMatchObject({
      threads: [{ id: key, canDrive: false, canReply: false, canStop: true }],
    });
    expect((await r.call(`${path}/messages`)).status).toBe(200);
    expect(
      (await r.call(`${path}/messages`, { body: { text: 'not posted' } }))
        .status,
    ).toBe(404);
    for (const url of [`${path}/subagents`, worker]) {
      const response = await r.call(url);
      expect(response.status).toBe(200);
      expect(await response.text()).not.toContain('private draft');
    }
    for (const [url, body] of [
      [`${worker}/message`, { text: 'new instructions' }],
      [
        `${worker}/message`,
        {
          text: 'steer',
          steer: true,
          steerRun: 1,
          steerCreatedAt: subView.createdAt,
        },
      ],
      [
        `${worker}/message`,
        { text: 'retry', retryRun: 1, retryCreatedAt: subView.createdAt },
      ],
      [
        `${worker}/tool-gate`,
        { createdAt: subView.createdAt, run: 1, revision: 0, held: true },
      ],
      [`${path}/sandbox/suspend`, {}],
    ] as const)
      expect((await r.call(url, { body })).status).toBe(403);
    expect((await r.call(`${worker}/stop`, { body: {} })).status).toBe(200);
    expect((await r.call(`${path}/stop`, { body: {} })).status).toBe(202);
    held.resolve();
    await settle();
    expect(native.canvases.get(ref.thread)?.outcome).toBe('stopped');
    revoke = true;
    expect((await r.call(`${worker}/stop`, { body: {} })).status).toBe(404);
    expect(await list()).toMatchObject({
      threads: [{ id: key, canReply: false, canStop: false }],
    });
    for (const base of [path, worker])
      expect((await r.call(`${base}/stop`, { body: {} })).status).toBe(403);
  });

  test('lists, inspects, stops, messages, enforces viewer 403, and replays SSE subagent events', async () => {
    const stopped: string[] = [];
    const messaged: { id: string; text: string; steer?: boolean }[] = [];

    const r = await rig({
      subagents: {
        setGate: async (_row, id, target) =>
          id === subView.id && target.revision === 0,
        list: async (_row, canReview) => [
          canReview
            ? { ...subView, pendingReview: ['private draft'] }
            : subView,
        ],
        transcript: async (_row, id, canReview) =>
          id === subView.id
            ? {
                subagent: canReview
                  ? { ...subView, pendingReview: ['private draft'] }
                  : subView,
                transcript: [
                  { id: 't1', role: 'user', text: 'Fix auth bug' },
                  { id: 't2', role: 'assistant', text: 'Working on it' },
                ],
              }
            : null,
        stop: async (_row, id) => {
          if (id !== subView.id) return false;
          stopped.push(id);
          return stopped.length === 1 ? true : 'stopping';
        },
        message: async (
          _row,
          id,
          text,
          steer,
          retryRun,
          retryCreatedAt,
          steerRun,
          steerCreatedAt,
        ) => {
          if (steer && (steerRun !== 1 || steerCreatedAt !== subView.createdAt))
            return false;
          if (id !== subView.id) return false;
          if (retryRun !== undefined)
            return retryRun === 1 && retryCreatedAt === subView.createdAt;
          messaged.push({ id, text, steer });
          return true;
        },
      },
    });
    const thread = await opened(r, 'subagents api');
    await r.call(`/api/threads/${thread.id}`, {
      method: 'PATCH',
      body: { visibility: 'household' },
    });

    const listRes = await r.call(`/api/threads/${thread.id}/subagents`);
    expect(listRes.status).toBe(200);
    expect(await listRes.json()).toEqual({
      subagents: [{ ...subView, pendingReview: ['private draft'] }],
    });
    const base = `/api/threads/${thread.id}/subagents`;
    for (const path of [base, `${base}/${subView.id}`]) {
      const viewer = await r.call(path, { login: KID });
      expect(viewer.status).toBe(200);
      expect(await viewer.text()).not.toContain('private draft');
    }

    const detailRes = await r.call(
      `/api/threads/${thread.id}/subagents/${subView.id}`,
    );
    expect(detailRes.status).toBe(200);
    expect((await detailRes.json()).transcript).toHaveLength(2);

    expect(
      (await r.call(`/api/threads/${thread.id}/subagents/missing`)).status,
    ).toBe(404);

    expect(
      (
        await r.call(`/api/threads/${thread.id}/subagents/${subView.id}/stop`, {
          method: 'POST',
          login: KID,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await r.call(
          `/api/threads/${thread.id}/subagents/${subView.id}/message`,
          {
            method: 'POST',
            login: KID,
            body: { text: 'steer' },
          },
        )
      ).status,
    ).toBe(403);

    expect(
      (
        await r.call(
          `/api/threads/${thread.id}/subagents/${subView.id}/message`,
          {
            method: 'POST',
            body: { text: '   ' },
          },
        )
      ).status,
    ).toBe(400);

    const gatePath = `/api/threads/${thread.id}/subagents/${subView.id}/tool-gate`;
    const gate = {
      createdAt: subView.createdAt,
      run: 1,
      revision: 0,
      held: true,
    };
    expect(
      (await r.call(gatePath, { method: 'POST', login: KID, body: gate }))
        .status,
    ).toBe(403);
    expect(
      (await r.call(gatePath, { method: 'POST', body: { ...gate, run: 0 } }))
        .status,
    ).toBe(400);
    expect(
      (
        await r.call(gatePath, {
          method: 'POST',
          body: { ...gate, revision: 1 },
        })
      ).status,
    ).toBe(409);
    expect(
      (await r.call(gatePath, { method: 'POST', body: gate })).status,
    ).toBe(200);
    const msgRes = await r.call(
      `/api/threads/${thread.id}/subagents/${subView.id}/message`,
      {
        method: 'POST',
        body: {
          text: 'check tests too',
          steer: true,
          steerRun: 1,
          steerCreatedAt: subView.createdAt,
        },
      },
    );
    expect(msgRes.status).toBe(202);
    expect(messaged).toEqual([
      { id: '1-alpha', text: 'check tests too', steer: true },
    ]);

    for (const [body, status] of [
      [{ text: 'Review', steer: true }, 400],
      [{ text: 'Review', steer: true, steerRun: 1 }, 400],
      [
        {
          text: 'Review',
          steer: true,
          steerRun: 2,
          steerCreatedAt: subView.createdAt,
        },
        409,
      ],
      [{ text: 'Review', steerRun: 1, steerCreatedAt: subView.createdAt }, 400],
      [{ text: 'Review', retryRun: 1 }, 400],
      [{ text: 'Review', retryCreatedAt: subView.createdAt, retryRun: 1 }, 202],
      [{ text: 'Review', retryCreatedAt: subView.createdAt, retryRun: 2 }, 409],
      [{ text: 'Review', retryCreatedAt: subView.createdAt, retryRun: 0 }, 400],
      [
        {
          text: 'Review',
          retryCreatedAt: subView.createdAt,
          retryRun: 1,
          steer: true,
        },
        400,
      ],
    ] as const) {
      expect(
        (
          await r.call(
            `/api/threads/${thread.id}/subagents/${subView.id}/message`,
            { method: 'POST', body },
          )
        ).status,
      ).toBe(status);
    }
    const stopRes = await r.call(
      `/api/threads/${thread.id}/subagents/${subView.id}/stop`,
      { method: 'POST' },
    );
    expect(stopRes.status).toBe(200);
    expect(stopped).toEqual(['1-alpha']);
    const stopping = await r.call(`${base}/${subView.id}/stop`, {
      method: 'POST',
    });
    expect(stopping.status).toBe(202);
    expect(await stopping.json()).toEqual({ stopping: true });

    r.streams.subagent(threadKey(webRef(thread.id)), subView);
    const abort = new AbortController();
    const sseRes = await fetch(`${r.url}/api/threads/${thread.id}/events`, {
      headers: {
        [PROXY_AUTH_HEADER]: 'Bearer valid',
        [PROXY_LOGIN_HEADER]: JO,
      },
      signal: abort.signal,
    });
    expect(sseRes.status).toBe(200);
    const reader = sseRes.body!.getReader();
    const firstChunk = new TextDecoder().decode((await reader.read()).value);
    abort.abort();
    expect(firstChunk).toContain('event: subagent');
    expect(firstChunk).toContain('1-alpha');
  });
});

test('Deckhand pairing requires a Crew admin and never embeds session data or allows framing', async () => {
  const r = await rig({ agents: new AgentRegistry([], null) });
  const session = await opened(r, 'a private session');
  await r.rows.create(webRef(crypto.randomUUID()), 'investigator', 'kid');
  expect((await r.call('/api/deckhand?owner=kid')).status).toBe(403);
  expect((await r.call('/api/deckhand?owner=jo', { login: KID })).status).toBe(
    403,
  );
  const feed = await r.call('/api/deckhand?owner=jo');
  expect(await feed.json()).toEqual([
    {
      id: session.id,
      title: `Session ${session.id.slice(0, 8)}`,
      onCall: false,
      state: expect.any(String),
    },
  ]);
  expect((await r.call('/api/deckhand', { login: KID })).status).toBe(403);
  expect((await r.call('/api/deckhand', { login: null })).status).toBe(403);
  const response = await r.call('/api/deckhand');
  expect(response.status).toBe(200);
  expect(response.headers.get('content-security-policy')).toContain(
    "frame-ancestors 'none'",
  );
  expect(response.headers.get('cache-control')).toBe('no-store');
  const html = await response.text();
  expect(html).not.toContain('a private session');
  expect(html).toContain("'https://deckhand.lolwtf.dev'");
});

test('only the signed-in person can write their own identity; template requires superadmin', async () => {
  const r = await rig({ agents: new AgentRegistry([], null) });
  const values = new Map<string | null, { name: string; soul: string }>();
  r.instructions.store.identity = async (key) =>
    values.get(key) ?? { name: 'Crew', soul: 'Starter' };
  r.instructions.store.saveIdentity = async (key, value) => {
    values.set(key, value);
    return true;
  };
  const path = '/api/chat-identity';
  const { revision } = await (await r.call(path)).json();
  const body = { name: 'Skipper', soul: 'Prefer short answers.', revision };
  expect(
    (
      await r.call('/api/admin/new-user-template', {
        login: KID,
        method: 'PUT',
        body,
      })
    ).status,
  ).toBe(403);
  expect(
    (await r.call(path, { method: 'PUT', body: { ...body, person: 'other' } }))
      .status,
  ).toBe(400);
  expect((await r.call(path, { method: 'PUT', body })).status).toBe(200);
  expect(
    await r.instructions.persona('discord', '123456789012345678'),
  ).toContain(body.name);
  const current = await (await r.call(path)).json();
  expect(current).toMatchObject({ name: body.name, soul: body.soul });
  expect(current.revision).not.toBe(revision);
  expect(
    (
      await r.call(path, {
        method: 'PUT',
        body: { name: body.name, soul: body.soul },
      })
    ).status,
  ).toBe(400);
  r.instructions.store.saveIdentity = async () => false;
  expect((await r.call(path, { method: 'PUT', body })).status).toBe(409);
  expect(await (await r.call('/api/me')).json()).toMatchObject({
    personalProfile: { name: 'Skipper' },
  });
  expect(values.has(null)).toBe(false);
});

test('Team chat selects a published target, filters by grants and refuses cross-Team forks', async () => {
  const chat = new ChatTargets();
  const team = {
    id: 'ops',
    name: 'Lab',
    description: 'Maintenance',
    coordinator: 'operator',
    members: [],
    delegationFlow: '',
  };
  chat.sync(PROFILES, [team, { ...team, id: 'east' }]);
  const r = await rig({ profiles: chat.profiles });
  const me = await (await r.call('/api/me')).json();
  expect(me.profiles).toContain('team_ops');
  expect(me.teamTargets.team_ops).toMatchObject({
    coordinator: 'operator',
    description: 'Maintenance',
  });
  const kid = await (await r.call('/api/me', { login: KID })).json();
  expect(kid.profiles).not.toContain('team_ops');
  expect(kid.teamTargets?.team_ops).toBeUndefined();
  expect(
    (
      await r.call('/api/threads', {
        login: KID,
        body: { text: 'hi', profile: 'team_ops' },
      })
    ).status,
  ).toBe(403);
  expect(
    (await r.call('/api/threads', { body: { text: '+team:unknown hi' } }))
      .status,
  ).toBe(403);
  const thread = await opened(r, '+team:ops hi');
  expect(thread.profile).toBe('team_ops');
  expect(
    (
      await r.call(`/api/threads/${thread.id}/fork`, {
        body: { profile: 'team_east' },
      })
    ).status,
  ).toBe(403);
  expect((await r.call('/api/admin/teams', { login: KID })).status).toBe(403);
});

test.each(['legacy', 'explicit'])(
  'sharing a Team with a new Coordinator never grants control over the previous Coordinator’s active work (%s)',
  async (policy) => {
    const chat = new ChatTargets();
    const team = {
      id: 'ops',
      name: 'Ops',
      description: '',
      coordinator: 'operator',
      members: [],
      delegationFlow: '',
    };
    chat.sync(PROFILES, [team]);
    let active = chat.profiles.get('team_ops');
    const people = registry();
    if (policy === 'explicit')
      people.applyAccess(
        new Map([
          ['jo', { all: true, ids: [] }],
          ['kid', { all: false, ids: ['team_ops@investigator'] }],
        ]),
      );
    const r = await rig({
      people,
      profiles: chat.profiles,
      subagents: {
        activeTeamProfile: () => active,
        list: async () => [],
        transcript: async () => null,
        setGate: async () => false,
        stop: async () => false,
        message: async (
          _row,
          _id,
          _text,
          _steer,
          _retryRun,
          _retryTime,
          _run,
          _time,
          authorize,
        ) => authorize?.() === true,
      },
    });
    const thread = await opened(r, '+team:ops hello');
    const path = `/api/threads/${thread.id}`;
    expect(
      (
        await r.call(path, {
          method: 'PATCH',
          body: { visibility: 'household' },
        })
      ).ok,
    ).toBe(true);
    chat.sync(PROFILES, [{ ...team, coordinator: 'investigator' }]);
    const send = async (login: string) =>
      (
        await r.call(`${path}/subagents/1-reader/message`, {
          login,
          body: { text: 'Review' },
        })
      ).status;
    const actions = async () =>
      (await r.call('/api/threads', { login: KID })).json();
    expect(await actions()).toMatchObject({
      threads: [{ canReply: false, canStop: false }],
    });
    expect(
      (await r.call(`${path}/stop`, { login: KID, body: {} })).status,
    ).toBe(403);
    expect(await send(KID)).toBe(403);
    expect(await send(JO)).toBe(202);
    active = undefined;
    expect(await actions()).toMatchObject({
      threads: [{ canReply: true, canStop: true }],
    });
    expect(await send(KID)).toBe(202);
    active = chat.profiles.get('team_ops');
    chat.sync(PROFILES, [team]);
    expect(await actions()).toMatchObject({
      threads: [{ canReply: false, canStop: false }],
    });
    expect(await send(KID)).toBe(403);
  },
);

test('preview requires admin and voice availability and bypasses thread creation', async () => {
  const server = {
    requestIP: () => ({ address: '127.0.0.1' }),
  } as unknown as Bun.Server<unknown>;
  for (const defaultVoice of [false, true]) {
    const r = await rig({ agents: new AgentRegistry([], null), defaultVoice });
    const preview = (login: string, query = 'mode=preview&thread=preview') =>
      r.api.call(
        new Request(`${r.url}/talk?${query}`, {
          headers: {
            [PROXY_AUTH_HEADER]: 'Bearer valid',
            [PROXY_LOGIN_HEADER]: login,
            origin: r.url,
            upgrade: 'websocket',
          },
        }),
        server,
        (_, thread, voice, history, mode) =>
          Response.json({ thread, voice, history, mode }),
      );
    expect((await preview(KID))?.status).toBe(403);
    const res = await preview(JO);
    if (defaultVoice) {
      expect(await res?.json()).toEqual({
        thread: '',
        voice: null,
        history: [],
        mode: 'preview',
      });
      for (const query of [
        'mode=preview',
        'mode=preview&thread=abc',
        'mode=preview&thread=preview&thread=preview',
        'mode=preview&thread=preview&mode=talk',
      ])
        expect((await preview(JO, query))?.status).toBe(400);
      expect((await preview(JO, 'thread=preview'))?.status).toBe(400);
    } else expect(res?.status).toBe(403);
    expect((await (await r.call('/api/threads')).json()).threads).toEqual([]);
  }
});
