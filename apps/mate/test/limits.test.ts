import { afterEach, describe, expect, test } from 'bun:test';
import { AgentRegistry } from '../src/agents.ts';
import type { ChannelName } from '../src/channel.ts';
import { readConfig } from '../src/config.ts';
import {
  effectiveProfileTurnsPerDay,
  effectiveTurnsPerThread,
  isDefaultSuperAdmin,
  resolvePrincipalLimits,
} from '../src/limits.ts';
import { DAY_SPENT, PERSON_DAY_SPENT, THREAD_SPENT } from '../src/notices.ts';
import { type People, parsePeople } from '../src/people.ts';
import { DEFAULT_SHAPE } from '../src/sandbox-shape.ts';
import {
  DEFAULT_LIMIT_SETTINGS,
  MemorySettingsStore,
  RuntimeSettings,
} from '../src/settings.ts';
import { MemoryThreadStore } from '../src/store.ts';
import { Threads } from '../src/threads.ts';
import { DEFAULT_VOICE_PERSONA } from '../src/voice-lane.ts';
import { WebChannel } from '../src/web.ts';
import { createAdminControl } from '../src/web-admin.ts';
import { busy, LOGIN_HEADER, WebApi } from '../src/web-api.ts';
import { MemoryWebStore } from '../src/web-store.ts';
import { FakeChannel } from './fake-channel.ts';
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

const OWNER_LOGIN = 'jonathan@pulsifer.ca';
const MEMBER_LOGIN = 'alex@example.com';
const LOCAL = ['127.0.0.1/32', '::1'];

function createPeople(): People {
  return parsePeople(
    {
      people: [
        {
          id: 'jonathan',
          name: 'Jonathan',
          logins: [OWNER_LOGIN],
          profile: 'operator',
          voiceId: 'voice-jon',
          discordId: '308072071949320204',
          slackId: 'UAR78LSKC',
          admin: true,
          dailyTurns: 100,
        },
        {
          id: 'alex',
          name: 'Alex',
          logins: [MEMBER_LOGIN],
          profile: 'operator',
          voiceId: null,
          discordId: '999072071949320204',
          slackId: 'UOTHER',
          dailyTurns: 2,
        },
      ],
    },
    undefined,
    OWNER_LOGIN,
  );
}

class NamedChannel extends FakeChannel {
  override readonly name: ChannelName;

  constructor(
    name: ChannelName,
    me: string,
    allowedUserIds: ReadonlySet<string>,
    allowedChannelIds: ReadonlySet<string>,
  ) {
    super(me, allowedUserIds, allowedChannelIds);
    this.name = name;
  }
}

describe('limits and super-admin resolution', () => {
  test('treats jonathan@pulsifer.ca as default super-admin with no turn limits', () => {
    const people = createPeople();
    const owner = people.get('jonathan')!;
    const alex = people.get('alex')!;

    expect(isDefaultSuperAdmin(owner)).toBe(true);
    expect(isDefaultSuperAdmin(alex)).toBe(false);

    const settings = {
      ...DEFAULT_LIMIT_SETTINGS,
      maxTurnsPerThread: 30,
      maxTurnsPerDay: 120,
    };
    expect(resolvePrincipalLimits(owner, settings)).toEqual({
      superAdmin: true,
      defaultSuperAdmin: true,
      unlimited: true,
      dailyTurns: null,
      turnsPerThread: null,
      override: null,
    });
    expect(resolvePrincipalLimits(alex, settings)).toEqual({
      superAdmin: false,
      defaultSuperAdmin: false,
      unlimited: false,
      dailyTurns: 2,
      turnsPerThread: 30,
      override: null,
    });

    expect(
      effectiveTurnsPerThread(PROFILES.get('investigator')!, owner, settings),
    ).toBeNull();
    expect(
      effectiveProfileTurnsPerDay(
        PROFILES.get('investigator')!,
        owner,
        settings,
      ),
    ).toBeNull();
    expect(
      effectiveTurnsPerThread(PROFILES.get('investigator')!, alex, settings),
    ).toBe(10);
  });

  test('bypasses thread, profile, and daily limits for super-admin across web, Discord, and Slack', async () => {
    const clock = new FakeClock(NOON_UTC);
    const log = new RecordingLog();
    const metrics = new RecordingInstruments();
    const people = createPeople();
    const rows = new MemoryThreadStore(clock);
    const webMessages = new MemoryWebStore(clock);
    const brain = new StubBrain({
      clock,
      script: (prompt) => [{ text: `reply: ${prompt}` }],
    });
    const settings = new RuntimeSettings(
      new MemorySettingsStore(),
      {
        voiceTranscripts: false,
        discordVoiceName: '',
        voicePrompt: DEFAULT_VOICE_PERSONA,
        dreamMemory: '',
        chatgptPausedUntil: null,
        maxTurnsPerThread: 2,
        maxTurnsPerDay: 2,
        principalLimits: {},
        principalModels: {},
        profileLimits: {},
        sandboxShape: DEFAULT_SHAPE,
        turnCap: null,
        sandboxCap: null,
      },
      log,
    );
    const discord = new NamedChannel(
      'discord',
      'mate-bot',
      new Set(['308072071949320204']),
      new Set(['C1']),
    );
    const slack = new NamedChannel(
      'slack',
      'U-BOT',
      new Set(['UAR78LSKC']),
      new Set(['C2']),
    );
    const web = new WebChannel({
      people,
      store: webMessages,
      clock,
      log,
    });
    const threads = new Threads({
      defaultProfile: () => 'operator',
      profiles: PROFILES,
      channels: [discord, slack],
      brain,
      store: rows,
      clock,
      log,
      config: {
        quietMs: 30 * 60_000,
        maxTurnsPerThread: 2,
        maxTurnsPerDay: 2,
        maxConcurrent: 4,
      },
      metrics,
      resolveAuthor: (channel, authorId) => people.onChannel(channel, authorId),
      limits: () => settings.get(),
    });
    await threads.add(web);

    for (let i = 1; i <= 5; i += 1) {
      await threads.onMessage({
        channel: 'discord',
        id: `d-${i}`,
        chat: 'C1',
        threadId: i === 1 ? null : 'd-1',
        authorId: '308072071949320204',
        authorIsBot: false,
        content: `discord turn ${i}`,
        mentionsMe: true,
      });
      await settle();
    }

    for (let i = 1; i <= 4; i += 1) {
      await threads.onMessage({
        channel: 'slack',
        id: `s-${i}`,
        chat: 'C2',
        threadId: i === 1 ? null : 's-1',
        authorId: 'UAR78LSKC',
        authorIsBot: false,
        content: `slack turn ${i}`,
        mentionsMe: true,
      });
      await settle();
    }

    const webRef = await web.openThread({
      channel: 'web',
      id: 'w-0',
      chat: 'web',
      threadId: null,
      authorId: 'jonathan',
      authorIsBot: false,
      content: '+investigator start',
      mentionsMe: true,
    });
    for (let i = 1; i <= 12; i += 1) {
      await threads.onMessage({
        channel: 'web',
        id: `w-${i}`,
        chat: 'web',
        threadId: webRef.thread,
        authorId: 'jonathan',
        authorIsBot: false,
        content: `+investigator web turn ${i}`,
        mentionsMe: true,
      });
      await settle();
    }

    expect(brain.prompts).toHaveLength(21);
    expect(discord.posted.every((p) => !p.content.includes(THREAD_SPENT))).toBe(
      true,
    );
    expect(slack.posted.every((p) => !p.content.includes(THREAD_SPENT))).toBe(
      true,
    );

    const day = new Date(NOON_UTC).toISOString().slice(0, 10);
    expect(await rows.personTurns('jonathan', day)).toBe(21);
  });

  test('enforces live runtime session, principal, and profile limits without restarting', async () => {
    const clock = new FakeClock(NOON_UTC);
    const log = new RecordingLog();
    const metrics = new RecordingInstruments();
    const people = createPeople();
    const rows = new MemoryThreadStore(clock);
    const brain = new StubBrain({
      clock,
      script: (prompt) => [{ text: `reply: ${prompt}` }],
    });
    const settings = new RuntimeSettings(
      new MemorySettingsStore(),
      {
        voiceTranscripts: false,
        discordVoiceName: '',
        voicePrompt: DEFAULT_VOICE_PERSONA,
        dreamMemory: '',
        chatgptPausedUntil: null,
        maxTurnsPerThread: 2,
        maxTurnsPerDay: 5,
        principalLimits: {},
        principalModels: {},
        profileLimits: {},
        sandboxShape: DEFAULT_SHAPE,
        turnCap: null,
        sandboxCap: null,
      },
      log,
    );
    const discord = new NamedChannel(
      'discord',
      'mate-bot',
      new Set(['999072071949320204']),
      new Set(['C1']),
    );
    const threads = new Threads({
      defaultProfile: () => 'operator',
      profiles: PROFILES,
      channels: [discord],
      brain,
      store: rows,
      clock,
      log,
      config: {
        quietMs: 30 * 60_000,
        maxTurnsPerThread: 2,
        maxTurnsPerDay: 5,
        maxConcurrent: 4,
      },
      metrics,
      resolveAuthor: (channel, authorId) => people.onChannel(channel, authorId),
      limits: () => settings.get(),
    });

    for (let i = 1; i <= 3; i += 1) {
      await threads.onMessage({
        channel: 'discord',
        id: `a-${i}`,
        chat: 'C1',
        threadId: i === 1 ? null : 'a-1',
        authorId: '999072071949320204',
        authorIsBot: false,
        content: `alex ${i}`,
        mentionsMe: true,
      });
      await settle();
    }
    expect(brain.prompts).toEqual(['alex 1', 'alex 2']);
    expect(discord.posted.at(-1)?.content).toBe(
      `${THREAD_SPENT} 2 turns — start a new thread`,
    );

    await settings.update({
      maxTurnsPerThread: null,
      principalLimits: {
        alex: { unlimited: true },
      },
    });

    await threads.onMessage({
      channel: 'discord',
      id: 'a-4',
      chat: 'C1',
      threadId: 'a-1',
      authorId: '999072071949320204',
      authorIsBot: false,
      content: 'alex 4 unlimited',
      mentionsMe: true,
    });
    await settle();
    expect(brain.prompts).toEqual(['alex 1', 'alex 2', 'alex 4 unlimited']);

    await settings.update({
      maxTurnsPerThread: 10,
      maxTurnsPerDay: 10,
      principalLimits: {
        alex: { dailyTurns: 3 },
      },
      profileLimits: {
        investigator: { turnsPerThread: 1 },
      },
    });

    await threads.onMessage({
      channel: 'discord',
      id: 'a-5',
      chat: 'C1',
      threadId: 'a-1',
      authorId: '999072071949320204',
      authorIsBot: false,
      content: 'alex 5 hits daily cap',
      mentionsMe: true,
    });
    await settle();
    expect(discord.posted.at(-1)?.content).toBe(
      `${PERSON_DAY_SPENT} 3 turns is spent — it resets at 00:00 UTC`,
    );

    await settings.update({
      maxTurnsPerDay: 1,
      principalLimits: {},
    });
    await threads.onMessage({
      channel: 'discord',
      id: 'a-6',
      chat: 'C1',
      threadId: null,
      authorId: '999072071949320204',
      authorIsBot: false,
      content: 'alex 6 hits global cap',
      mentionsMe: true,
    });
    await settle();
    expect(discord.posted.at(-1)?.content).toBe(
      `${DAY_SPENT} 1 turns is spent — try again later`,
    );
  });
});

describe('web admin limits API (in-memory store)', () => {
  let server: Bun.Server<unknown> | null = null;

  afterEach(() => {
    server?.stop(true);
    server = null;
  });

  test('exposes limits in admin overview, rejects unknown IDs, and reflects updates on /api/me', async () => {
    const clock = new FakeClock(NOON_UTC);
    const log = new RecordingLog();
    const metrics = new RecordingInstruments();
    const people = createPeople();
    const config = readConfig({
      DISCORD_TOKEN: 'token',
      MATE_GUILD_ID: '1509024936717455381',
      MATE_ALLOWED_USER_IDS: '308072071949320204',
      MATE_ALLOWED_CHANNEL_IDS: '1509024937422356532',
      MATE_SANDBOX_IMAGE_FILE: '/var/run/mate/sandbox-image/image',
    });
    const settings = new RuntimeSettings(
      new MemorySettingsStore(),
      {
        voiceTranscripts: false,
        discordVoiceName: '',
        voicePrompt: DEFAULT_VOICE_PERSONA,
        dreamMemory: '',
        chatgptPausedUntil: null,
        maxTurnsPerThread: 30,
        maxTurnsPerDay: 120,
        principalLimits: {},
        principalModels: {},
        profileLimits: {},
        sandboxShape: DEFAULT_SHAPE,
        turnCap: null,
        sandboxCap: null,
      },
      log,
    );
    const agents = new AgentRegistry([], null);
    agents.loadRoster(
      fixtureRoster(
        {
          notes: {
            prompt: '',
            tools: null,
            skills: null,
            repositories: [],
            setup: '',
          },
        },
        [],
      ),
    );
    const rows = new MemoryThreadStore(clock);
    const messages = new MemoryWebStore(clock);
    const threads = new Threads({
      defaultProfile: () => 'operator',
      profiles: agents.profiles,
      channels: [],
      brain: new StubBrain({ clock, script: () => [{ text: 'ok' }] }),
      store: rows,
      clock,
      log,
      config: {
        quietMs: 30 * 60_000,
        maxTurnsPerThread: 30,
        maxTurnsPerDay: 120,
        maxConcurrent: 3,
      },
      metrics,
      resolveAuthor: (channel, authorId) => people.onChannel(channel, authorId),
      limits: () => settings.get(),
    });
    const channel = new WebChannel({
      people,
      store: messages,
      clock,
      log,
      busy: (id) => busy(threads, id),
    });
    await threads.add(channel);
    const admin = createAdminControl({
      agents,
      config,
      people,
      settings,
      rows,
      clock,
      chatgpt: null,
      storeUp: () => true,
      slackConnected: () => false,
      githubConfigured: true,
      voiceStatus: () => ({
        bridgeConnected: false,
        inCall: false,
        transcripts: false,
      }),
      setVoiceTranscripts: () => {},
    });
    const api = new WebApi({
      profiles: agents.profiles,
      threads,
      rows,
      messages,
      admin,
      channel,
      people,
      trustedProxies: LOCAL,
      fallback: () => false,
      clock,
      log,
      metrics,
      limits: () => settings.get(),
    });
    server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (req, srv) => api.fetch(req, srv),
    });
    const origin = `http://127.0.0.1:${server.port}`;

    const ownerMe = (await (
      await fetch(`${origin}/api/me`, {
        headers: { [LOGIN_HEADER]: OWNER_LOGIN },
      })
    ).json()) as {
      person: { admin: boolean; superAdmin?: boolean };
      dailyTurns: number | null;
      turnsPerThread: number | null;
      unlimited?: boolean;
    };
    expect(ownerMe.person.admin).toBe(true);
    expect(ownerMe.person.superAdmin).toBe(true);
    expect(ownerMe.unlimited).toBe(true);
    expect(ownerMe.dailyTurns).toBeNull();
    expect(ownerMe.turnsPerThread).toBeNull();

    const badPerson = await fetch(`${origin}/api/admin/settings`, {
      method: 'PATCH',
      headers: {
        [LOGIN_HEADER]: OWNER_LOGIN,
        origin,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        principalLimits: { ghost: { unlimited: true } },
      }),
    });
    expect(badPerson.status).toBe(400);

    const badProfile = await fetch(`${origin}/api/admin/settings`, {
      method: 'PATCH',
      headers: {
        [LOGIN_HEADER]: OWNER_LOGIN,
        origin,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        profileLimits: { wizard: { turnsPerThread: 5 } },
      }),
    });
    expect(badProfile.status).toBe(400);

    const savedRes = await fetch(`${origin}/api/admin/settings`, {
      method: 'PATCH',
      headers: {
        [LOGIN_HEADER]: OWNER_LOGIN,
        origin,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        maxTurnsPerThread: 75,
        maxTurnsPerDay: null,
        principalLimits: {
          alex: { superAdmin: true, unlimited: true },
        },
        profileLimits: {
          notes: { turnsPerThread: 25 },
        },
      }),
    });
    expect(savedRes.status).toBe(200);
    const overview = (await savedRes.json()) as {
      settings: {
        maxTurnsPerThread: number | null;
        maxTurnsPerDay: number | null;
      };
      limits: {
        principals: {
          id: string;
          superAdmin: boolean;
          unlimited: boolean;
          dailyTurns: number | null;
        }[];
        profiles: { id: string; turnsPerThread: number | null }[];
      };
    };
    expect(overview.settings.maxTurnsPerThread).toBe(75);
    expect(overview.settings.maxTurnsPerDay).toBeNull();
    const alexRow = overview.limits.principals.find((p) => p.id === 'alex');
    expect(alexRow).toMatchObject({
      superAdmin: true,
      unlimited: true,
      dailyTurns: null,
    });
    const notesRow = overview.limits.profiles.find((p) => p.id === 'notes');
    expect(notesRow?.turnsPerThread).toBe(25);

    const alexMe = (await (
      await fetch(`${origin}/api/me`, {
        headers: { [LOGIN_HEADER]: MEMBER_LOGIN },
      })
    ).json()) as {
      person: { admin: boolean; superAdmin?: boolean };
      unlimited?: boolean;
      dailyTurns: number | null;
    };
    expect(alexMe.person.admin).toBe(true);
    expect(alexMe.person.superAdmin).toBe(true);
    expect(alexMe.unlimited).toBe(true);
    expect(alexMe.dailyTurns).toBeNull();

    const alexOverview = await fetch(`${origin}/api/admin/overview`, {
      headers: { [LOGIN_HEADER]: MEMBER_LOGIN },
    });
    expect(alexOverview.status).toBe(200);
    const replace = (login: string, principalLimits: unknown) =>
      fetch(`${origin}/api/admin/settings`, {
        method: 'PATCH',
        headers: {
          [LOGIN_HEADER]: login,
          origin,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ principalLimits }),
      });
    expect((await replace(MEMBER_LOGIN, {})).status).toBe(403);
    expect(
      (await replace(OWNER_LOGIN, { jonathan: { superAdmin: false } })).status,
    ).toBe(403);
    expect((await replace(OWNER_LOGIN, {})).status).toBe(200);
    expect(
      (
        await fetch(`${origin}/api/admin/overview`, {
          headers: { [LOGIN_HEADER]: MEMBER_LOGIN },
        })
      ).status,
    ).toBe(403);
  });
});
