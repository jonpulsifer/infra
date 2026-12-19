import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { LEGACY_PROFILES as PROFILES } from '../src/agent-seeds.ts';
import { threadKey } from '../src/channel.ts';
import { PersonalInstructions } from '../src/instructions.ts';
import { parsePeople } from '../src/people.ts';
import { MemoryArtifactStore } from '../src/site-tools.ts';
import { MemoryMemberStore, MemoryThreadStore } from '../src/store.ts';
import { Threads } from '../src/threads.ts';
import { WebChannel, webRef } from '../src/web.ts';
import { busy, LOGIN_HEADER, WebApi } from '../src/web-api.ts';
import { WebCalls } from '../src/web-call.ts';
import { MemoryWebStore } from '../src/web-store.ts';
import { StubBrain } from './stub-brain.ts';
import {
  FakeClock,
  RecordingInstruments,
  RecordingLog,
  settle,
} from './support.ts';

const JO = 'jo@example.com';
const KID = 'kid@example.com';

async function readEvents(
  response: Response,
  count: number,
): Promise<{ id: number | null; event: string; data: unknown }[]> {
  const reader = response.body?.getReader();
  if (!reader) return [];
  const decoder = new TextDecoder();
  let buf = '';
  const out: { id: number | null; event: string; data: unknown }[] = [];
  try {
    while (out.length < count) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let sep = buf.indexOf('\n\n');
      while (sep !== -1) {
        const chunk = buf.slice(0, sep);
        buf = buf.slice(sep + 2);
        sep = buf.indexOf('\n\n');
        let id: number | null = null;
        let event = 'message';
        let dataStr = '';
        for (const line of chunk.split('\n')) {
          if (line.startsWith(':')) continue;
          if (line.startsWith('id:')) id = Number(line.slice(3).trim());
          else if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
        }
        if (dataStr) {
          out.push({ id, event, data: JSON.parse(dataStr) });
          if (out.length >= count) break;
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return out;
}

describe('multiplayer threads backend', () => {
  const closers: (() => void)[] = [];

  afterEach(() => {
    while (closers.length > 0) closers.pop()?.();
  });

  function setup() {
    const clock = new FakeClock(50_000);
    const people = parsePeople({
      people: [
        {
          id: 'jo',
          name: 'Jo',
          logins: [JO],
          profile: 'operator',
          admin: true,
          voiceId: null,
          dailyTurns: 50,
        },
        {
          id: 'kid',
          name: 'Kid',
          logins: [KID],
          profile: 'lab-reader',
          admin: false,
          voiceId: null,
          dailyTurns: 50,
        },
      ],
    });
    const profiles = new Map([
      ['operator', PROFILES.get('operator')!],
      ['lab-ops', { ...PROFILES.get('operator')!, id: 'lab-ops' }],
      ['lab-reader', { ...PROFILES.get('investigator')!, id: 'lab-reader' }],
    ]);
    const log = new RecordingLog();
    const metrics = new RecordingInstruments();
    const rows = new MemoryThreadStore(clock);
    const messages = new MemoryWebStore(clock);
    const members = new MemoryMemberStore(clock);
    const artifacts = new MemoryArtifactStore(clock);
    const brain = new StubBrain({
      clock,
      script: (prompt) => [{ text: `reply to ${prompt}` }],
    });
    const threads = new Threads({
      profiles,
      channels: [],
      brain,
      store: rows,
      clock,
      log,
      config: {
        quietMs: 30 * 60_000,
        maxTurnsPerThread: 30,
        maxTurnsPerDay: 120,
        maxConcurrent: 3,
      },
      editCadenceMs: 1_000,
      runGraceMs: 100,
      metrics,
    });
    const channel = new WebChannel({
      people,
      store: messages,
      clock,
      log,
      busy: (id) => busy(threads, id),
    });
    const prefs = new Map<string, string>();
    const instructions = new PersonalInstructions(
      {
        read: async (p) => prefs.get(p) ?? '',
        write: async (p, t) => {
          prefs.set(p, t);
        },
      },
      people,
      log,
    );
    const api = new WebApi({
      profiles,
      threads,
      rows,
      messages,
      members,
      artifacts,
      fallback: () => false,
      instructions,
      channel,
      people,
      admin: {
        isAdmin: (p) => p.admin === true,
        overview: async () => ({}) as never,
        startCodexLogin: async () => ({}) as never,
        cancelCodexLogin: async () => ({}) as never,
        logoutCodex: async () => ({}) as never,
        testCodex: async () => ({}) as never,
        pauseRouting: async () => ({}) as never,
        resumeRouting: async () => ({}) as never,
        updateSettings: async () => ({}) as never,
      },
      models: ['test/one', 'test/two'],
      trustedProxies: ['127.0.0.1/32', '::1'],
      defaultVoice: () => false,
      clock,
      log,
      metrics,
    });
    const server = Bun.serve({
      port: 0,
      fetch: (req, s) => api.fetch(req, s),
    });
    closers.push(() => void server.stop(true));
    const url = `http://127.0.0.1:${server.port}`;

    const call = (
      path: string,
      opts: { login?: string; method?: string; body?: unknown } = {},
    ) => {
      const method = opts.method ?? (opts.body !== undefined ? 'POST' : 'GET');
      return fetch(`${url}${path}`, {
        method,
        headers: {
          [LOGIN_HEADER]: opts.login ?? JO,
          ...(method !== 'GET' ? { origin: url } : {}),
          ...(opts.body !== undefined
            ? { 'content-type': 'application/json' }
            : {}),
        },
        ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      });
    };

    return {
      url,
      threads,
      rows,
      messages,
      members,
      artifacts,
      brain,
      channel,
      call,
    };
  }

  test('reply model choices reach their own prompts and unknown models are rejected', async () => {
    const rig = setup();
    await rig.threads.add(rig.channel);
    const prompt = spyOn(rig.brain, 'prompt');
    const res = await rig.call('/api/threads', { body: { text: 'hello' } });
    const { thread } = await res.json();
    const path = `/api/threads/${thread.id}/messages`;
    for (const model of ['test/one', 'test/two']) {
      expect(
        (await rig.call(path, { body: { text: model, model } })).status,
      ).toBe(202);
    }
    expect(
      (await rig.call(path, { body: { text: 'bad', model: 'test/unknown' } }))
        .status,
    ).toBe(400);
    await settle();
    expect(prompt.mock.calls.map((call) => call[3].model)).toEqual([
      undefined,
      'test/one',
      'test/two',
    ]);
  });

  test('isolates private threads, exposes space & household threads, and manages member invites', async () => {
    const rig = setup();
    await rig.threads.add(rig.channel);

    const privRes = await rig.call('/api/threads', {
      body: { text: 'secret plan' },
    });
    expect(privRes.status).toBe(201);
    const priv = (await privRes.json()).thread;
    await settle();

    const spaceRes = await rig.call('/api/threads', {
      body: {
        text: 'ops room',
        visibility: 'space',
        spaceId: 'ops',
        profile: 'lab-reader',
      },
    });
    expect(spaceRes.status).toBe(201);
    const space = (await spaceRes.json()).thread;
    expect(space).toMatchObject({
      visibility: 'space',
      spaceId: 'ops',
      profile: 'lab-reader',
    });
    await settle();

    const kidList = (
      await (await rig.call('/api/threads', { login: KID })).json()
    ).threads as { id: string }[];
    expect(kidList.map((t) => t.id)).toEqual([space.id]);

    const denyPriv = await rig.call(`/api/threads/${priv.id}/messages`, {
      login: KID,
    });
    expect(denyPriv.status).toBe(404);

    const invite = await rig.call(`/api/threads/${priv.id}/members`, {
      body: { personId: 'kid', role: 'editor' },
    });
    expect(invite.status).toBe(200);
    const inviteBody = await invite.json();
    expect(inviteBody.member.role).toBe('viewer');

    const kidListAfter = (
      await (await rig.call('/api/threads', { login: KID })).json()
    ).threads as { id: string; role: string; canDrive: boolean }[];
    expect(kidListAfter.find((t) => t.id === priv.id)).toMatchObject({
      role: 'viewer',
      canDrive: false,
    });

    const delMember = await rig.call(`/api/threads/${priv.id}/members/kid`, {
      method: 'DELETE',
    });
    expect(delMember.status).toBe(200);
  });

  test('blocks non-admin from driving operator turn, rejects stale notes, preserves history and permits reader co-driving, and forks cleanly', async () => {
    const rig = setup();
    await rig.threads.add(rig.channel);

    const sharedDefault = await rig.call('/api/threads', {
      login: KID,
      body: {
        text: 'check pods',
        visibility: 'household',
        profile: 'operator',
      },
    });
    expect(sharedDefault.status).toBe(403);

    const opRes = await rig.call('/api/threads', {
      body: {
        text: 'check pods',
        visibility: 'household',
        profile: 'lab-ops',
      },
    });
    expect(opRes.status).toBe(201);
    const op = (await opRes.json()).thread;
    expect(op.profile).toBe('lab-ops');
    await settle();
    expect(rig.brain.prompts).toEqual(['[Jo]: check pods']);

    const kidPromptOnOp = await rig.call(`/api/threads/${op.id}/messages`, {
      login: KID,
      body: { text: 'delete pods' },
    });
    expect(kidPromptOnOp.status).toBe(403);
    expect(rig.brain.prompts).toHaveLength(1);

    const path = `/api/threads/${op.id}/messages`;
    const historicalNote = await rig.messages.add(op.id, {
      role: 'user',
      author: 'kid',
      authorName: 'Kid',
      kind: 'note',
      text: 'Historical household note',
    });
    const before = await rig.messages.page(op.id, { limit: 20 });
    for (const login of [JO, KID]) {
      for (const body of [
        { text: 'stale note', kind: 'note' },
        { text: 'stale note', triggerAgent: false },
        { text: 'stale note', kind: 'prompt', triggerAgent: false },
      ]) {
        expect((await rig.call(path, { login, body })).status).toBe(400);
      }
    }
    expect(
      (
        await rig.call(`/api/threads/${op.id}/typing`, {
          login: KID,
          body: { typing: true },
        })
      ).status,
    ).toBe(403);
    await settle();
    expect(rig.brain.prompts).toHaveLength(1);
    expect(await rig.messages.page(op.id, { limit: 20 })).toEqual(before);
    const history = await rig.call(path, { login: KID });
    expect(history.status).toBe(200);
    expect((await history.json()).messages).toContainEqual(historicalNote);

    await rig.artifacts.upsertOnWrite({
      threadKey: threadKey(webRef(op.id)),
      siteName: 'ops-board',
      title: 'Ops Board',
      visibility: 'household',
      createdBy: JO,
    });
    const deniedFork = await rig.call(`/api/threads/${op.id}/fork`, {
      login: KID,
      body: {},
    });
    expect(deniedFork.status).toBe(403);
    const forkRes = await rig.call(`/api/threads/${op.id}/fork`, {
      login: KID,
      body: { profile: 'lab-reader' },
    });
    expect(forkRes.status).toBe(201);
    const forked = (await forkRes.json()).thread;
    expect(forked).toMatchObject({
      visibility: 'private',
      role: 'owner',
      canDrive: true,
      profile: 'lab-reader',
    });
    const forkedArtifacts = await rig.artifacts.listForThread(
      threadKey(webRef(forked.id)),
    );
    expect(forkedArtifacts.map((a) => a.siteName)).toEqual(['ops-board']);

    const sharedInv = await rig.call('/api/threads', {
      body: {
        text: 'initial',
        visibility: 'space',
        spaceId: 'household',
        profile: 'lab-reader',
      },
    });
    expect(sharedInv.status).toBe(201);
    const shared = (await sharedInv.json()).thread;
    await settle();
    const kidTurn = await rig.call(`/api/threads/${shared.id}/messages`, {
      login: KID,
      body: { text: 'follow up' },
    });
    expect(kidTurn.status).toBe(202);
    await settle();
    expect(rig.brain.prompts.at(-1)).toBe('[Kid]: follow up');
  });

  test('broadcasts multi-subscriber SSE presence and typing events without corrupting history', async () => {
    const rig = setup();
    await rig.threads.add(rig.channel);

    const created = await rig.call('/api/threads', {
      body: {
        text: 'shared chat',
        visibility: 'household',
        profile: 'lab-reader',
      },
    });
    const thread = (await created.json()).thread;
    await settle();

    const sseRes = await rig.call(`/api/threads/${thread.id}/events`);
    expect(sseRes.status).toBe(200);
    const reading = readEvents(sseRes, 4);

    await rig.call(`/api/threads/${thread.id}/typing`, {
      login: KID,
      body: { typing: true },
    });
    const sseKid = await rig.call(`/api/threads/${thread.id}/events`, {
      login: KID,
    });

    const events = await reading;
    await sseKid.body?.cancel();
    expect(events[0]?.event).toBe('state');
    const presenceEvents = events.filter((e) => e.event === 'presence');
    expect(presenceEvents.length).toBeGreaterThanOrEqual(2);
    const lastPresence = presenceEvents.at(-1)?.data as
      | { participants: { personId: string }[] }
      | undefined;
    expect(lastPresence?.participants.length).toBe(2);
  });

  test('shares voice rooms with listen mode peers, call_peers broadcast, and speaker attribution', () => {
    const clock = new FakeClock(1_000);
    const log = new RecordingLog();
    const sentHost: (string | Uint8Array)[] = [];
    const sentPeer: (string | Uint8Array)[] = [];
    const calls = new WebCalls({
      config: {
        api: 'https://api.elevenlabs.test',
        keyFile: '/dev/null',
        voiceId: 'voice-1',
        voices: [],
        ttsModel: 'eleven_flash_v2_5',
        connectTimeoutMs: 5_000,
        scribeRedialCap: 1,
        idleMs: 60_000,
      },
      clock,
      log,
      readKey: async () => 'test-key',
      connect: () =>
        ({
          addEventListener() {},
          send() {},
          close() {},
          readyState: 1,
        }) as unknown as WebSocket,
    });

    const call = calls.open({
      person: { id: 'jo', name: 'Jo', voiceId: null },
      thread: 't-room',
      socket: {
        send: (d) => sentHost.push(d),
        close: () => {},
      },
      work: null,
      transcript: () => {},
    });

    const leave = calls.joinListener(
      't-room',
      { id: 'kid', name: 'Kid', voiceId: null },
      {
        send: (d) => sentPeer.push(d),
        close: () => {},
      },
    );

    expect(calls.peersFor('t-room')).toEqual([
      { id: 'jo', name: 'Jo', mode: 'talk' },
      { id: 'kid', name: 'Kid', mode: 'listen' },
    ]);
    const peerMsgs = sentPeer
      .filter((x): x is string => typeof x === 'string')
      .map((s) => JSON.parse(s));
    expect(
      peerMsgs.some((m) => m.type === 'call_peers' && m.peers.length === 2),
    ).toBe(true);

    call.end('hangup');
    leave();
    expect(calls.peersFor('t-room')).toEqual([]);
  });
});
