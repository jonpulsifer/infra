import { describe, expect, test } from 'bun:test';
import type { SpeechSocket } from '@repo/mate-voice-speech';
import type { GatewaySendPayload } from 'discord-api-types/v10';
import { Type } from 'typebox';
import { voiceDefaults } from '../src/settings.ts';
import {
  CLOSE_PROTOCOL,
  CLOSE_QUIET,
  CLOSE_REPLACED,
  CLOSE_RESTARTING,
  HEARTBEAT_MS,
  type LinkSocket,
  QUIET_BEATS,
  REALTIME_RECONNECT_CAP,
  Voice,
  voiceCommand,
} from '../src/voice.ts';
import { FakeClock, RecordingLog } from './support.ts';

const GUILD = '1509024936717455381';
const TEXT = '1509024937422356532';
const VOICE = '1509024937422356999';
const OTHER_VOICE = '1509024937422356998';
const OWNER = '308072071949320204';
const FRIEND = '308072071949320205';
const BOT = '1509024936717455000';

class FakeSocket implements LinkSocket {
  readonly frames: Record<string, unknown>[] = [];
  sendBinary?: (pcm: Buffer | Uint8Array) => void;
  closed: { code: number; reason: string } | null = null;
  send(text: string): void {
    this.frames.push(JSON.parse(text));
  }
  close(code: number, reason: string): void {
    this.closed = { code, reason };
  }
  types(): string[] {
    return this.frames.map((frame) => frame.type as string);
  }
}

function harness(
  overrides: {
    allowedChannels?: string[];
    voiceChannelOf?: (userId: string) => Promise<string | null>;
  } = {},
) {
  const clock = new FakeClock();
  const log = new RecordingLog();
  const sends: GatewaySendPayload[] = [];
  const posts: { channelId: string; line: string }[] = [];
  const voice = new Voice({
    guildId: GUILD,
    transcripts: true,
    allowedUserIds: new Set([OWNER]),
    allowedChannelIds: new Set(overrides.allowedChannels ?? [TEXT, VOICE]),
    gateway: {
      send: async (payload) => {
        sends.push(payload);
      },
    },
    clock,
    log,
    post: async (channelId, line) => {
      posts.push({ channelId, line });
    },
    voiceChannelOf: overrides.voiceChannelOf,
  });
  const link = async () => {
    const socket = new FakeSocket();
    voice.attach(socket);
    await voice.receive(
      socket,
      JSON.stringify({ type: 'ready', protocol: 1, version: '0.1.0' }),
    );
    return socket;
  };
  const from = (socket: FakeSocket, message: Record<string, unknown>) =>
    voice.receive(socket, JSON.stringify(message));
  const state = (
    status: string,
    channelId = VOICE,
    extra: Record<string, unknown> = {},
  ) => ({
    type: 'state',
    call: {
      guildId: GUILD,
      channelId,
      ownerId: OWNER,
      status,
      ownerFrames: 0,
      resubscribes: 0,
      rejoins: 0,
      ...extra,
    },
  });
  return { clock, log, sends, posts, voice, link, from, state };
}

const op4 = (channelId: string | null) => ({
  op: 4,
  d: {
    guild_id: GUILD,
    channel_id: channelId,
    self_mute: false,
    self_deaf: false,
  },
});

describe('the voice link', () => {
  test('greets a bridge with hello, and a second bridge replaces the first', async () => {
    const { voice, link } = harness();
    const first = await link();
    expect(first.types()).toEqual(['hello']);
    expect(voice.ready).toBe(true);
    const second = new FakeSocket();
    voice.attach(second);
    expect(first.closed?.code).toBe(CLOSE_REPLACED);
    expect(voice.ready).toBe(false);
    expect(second.types()).toEqual(['hello']);
  });

  test('closes a bridge that speaks another protocol', async () => {
    const { voice, from, log } = harness();
    const socket = new FakeSocket();
    voice.attach(socket);
    await from(socket, { type: 'ready', protocol: 2, version: 'x' });
    expect(socket.closed?.code).toBe(CLOSE_PROTOCOL);
    expect(voice.ready).toBe(false);
    expect(log.of('voice: the bridge speaks another protocol')).toHaveLength(1);
  });

  test('beats on the cadence and ends a quiet link', async () => {
    const { voice, clock, link, from } = harness();
    const socket = await link();
    await clock.advance(HEARTBEAT_MS);
    await from(socket, { type: 'heartbeat' });
    await clock.advance(HEARTBEAT_MS);
    expect(socket.types()).toEqual(['hello', 'heartbeat', 'heartbeat']);
    expect(socket.closed).toBeNull();
    await clock.advance(HEARTBEAT_MS * (QUIET_BEATS + 1));
    expect(socket.closed?.code).toBe(CLOSE_QUIET);
    await voice.detach(socket);
    expect(voice.ready).toBe(false);
  });

  test('ignores frames from a socket it no longer holds', async () => {
    const { voice, link, from } = harness();
    const old = await link();
    await link();
    await from(old, { type: 'stall', reason: 'join_timeout' });
    expect(voice.current).toBeNull();
  });
});

describe('joining', () => {
  test('refuses in order: stranger, no bridge, not in voice; then joins any voice channel the owner is in', async () => {
    const { voice, link } = harness({ allowedChannels: [TEXT] });
    expect(await voice.join(FRIEND, TEXT)).toEqual({
      ok: false,
      reason: 'not_allowed',
    });
    expect(await voice.join(OWNER, TEXT)).toEqual({
      ok: false,
      reason: 'bridge_not_ready',
    });
    await link();
    expect(await voice.join(OWNER, TEXT)).toEqual({
      ok: false,
      reason: 'not_in_voice',
    });
    await voice.onVoiceStateUpdate({
      guild_id: GUILD,
      user_id: OWNER,
      channel_id: VOICE,
    } as never);
    expect(await voice.join(OWNER, TEXT)).toEqual({ ok: true });
    expect(voice.current?.channelId).toBe(VOICE);
  });

  test('asks the API where the owner is when the gateway has not said', async () => {
    const asked: string[] = [];
    const { voice, link } = harness({
      voiceChannelOf: async (userId) => {
        asked.push(userId);
        return asked.length === 1 ? VOICE : null;
      },
    });
    const socket = await link();
    expect(await voice.join(OWNER, TEXT)).toEqual({ ok: true });
    expect(socket.frames.at(-1)).toMatchObject({
      type: 'join',
      channelId: VOICE,
    });
    expect(asked).toEqual([OWNER]);
    await voice.leave(OWNER);
    await voice.onVoiceStateUpdate({
      guild_id: GUILD,
      user_id: OWNER,
      channel_id: null,
    } as never);
    expect(await voice.join(OWNER, TEXT)).toEqual({
      ok: false,
      reason: 'not_in_voice',
    });
    expect(asked).toEqual([OWNER]);
  });

  test('relays its own voice state after a resume, once told who it is', async () => {
    const { voice, link } = harness();
    const socket = await link();
    voice.onResumed(BOT);
    await voice.onVoiceStateUpdate({
      guild_id: GUILD,
      user_id: BOT,
      channel_id: VOICE,
    } as never);
    expect(socket.types()).toEqual(['hello', 'voice_state']);
  });

  test("asks the bridge for the owner's channel and relays its gateway sends", async () => {
    const { voice, link, from, sends, posts, state } = harness();
    const socket = await link();
    voice.onGuildCreate([{ user_id: OWNER, channel_id: VOICE } as never]);
    expect(await voice.join(OWNER, TEXT)).toEqual({ ok: true });
    expect(socket.frames.at(-1)).toEqual({
      type: 'join',
      guildId: GUILD,
      channelId: VOICE,
      ownerId: OWNER,
    });
    expect(voice.current?.status).toBe('joining');
    await from(socket, { type: 'gateway', payload: op4(VOICE) });
    expect(sends).toEqual([op4(VOICE)]);
    expect(await voice.join(OWNER, TEXT)).toEqual({
      ok: false,
      reason: 'already_there',
    });
    await from(socket, state('ready'));
    expect(posts).toEqual([
      { channelId: TEXT, line: 'joined the voice channel' },
    ]);
    await from(socket, state('destroyed'));
    await from(socket, { type: 'state', call: null });
    expect(voice.current).toBeNull();
    expect(posts.at(-1)?.line).toBe('left the voice channel');
  });

  test("relays only the bot's own voice state, and the voice server", async () => {
    const { voice, link } = harness();
    const socket = await link();
    await voice.onReady(BOT);
    await voice.onVoiceStateUpdate({
      guild_id: GUILD,
      user_id: FRIEND,
      channel_id: VOICE,
    } as never);
    await voice.onVoiceStateUpdate({
      guild_id: GUILD,
      user_id: BOT,
      channel_id: VOICE,
    } as never);
    voice.onVoiceServerUpdate({ guild_id: GUILD, token: 't', endpoint: 'e' });
    voice.onVoiceServerUpdate({ guild_id: '1', token: 't', endpoint: 'e' });
    expect(socket.types()).toEqual(['hello', 'voice_state', 'voice_server']);
  });
});

describe('leaving', () => {
  async function inCall() {
    const h = harness();
    const socket = await h.link();
    await h.voice.onReady(BOT);
    h.voice.onGuildCreate([
      { user_id: OWNER, channel_id: VOICE },
      { user_id: FRIEND, channel_id: VOICE },
    ] as never);
    await h.voice.join(OWNER, TEXT);
    await h.from(socket, h.state('ready'));
    return { ...h, socket };
  }

  test('on /leave, through the bridge', async () => {
    const { voice, socket } = await inCall();
    expect(await voice.leave(FRIEND)).toEqual({
      ok: false,
      reason: 'not_allowed',
    });
    expect(await voice.leave(OWNER)).toEqual({ ok: true });
    expect(socket.types().at(-1)).toBe('leave');
  });

  test('when the owner moves away', async () => {
    const { voice, socket } = await inCall();
    await voice.onVoiceStateUpdate({
      guild_id: GUILD,
      user_id: OWNER,
      channel_id: OTHER_VOICE,
    } as never);
    expect(socket.types().at(-1)).toBe('leave');
  });

  test('when the channel empties, but not while a friend stays', async () => {
    const { voice, socket } = await inCall();
    await voice.onVoiceStateUpdate({
      guild_id: GUILD,
      user_id: BOT,
      channel_id: VOICE,
    } as never);
    await voice.onVoiceStateUpdate({
      guild_id: GUILD,
      user_id: FRIEND,
      channel_id: null,
    } as never);
    expect(socket.types().at(-1)).toBe('voice_state');
    await voice.onVoiceStateUpdate({
      guild_id: GUILD,
      user_id: OWNER,
      channel_id: null,
    } as never);
    expect(socket.types().at(-1)).toBe('leave');
  });

  test('sends the op 4 itself when the bridge is lost mid-call', async () => {
    const { voice, socket, sends, posts } = await inCall();
    await voice.detach(socket);
    expect(sends.at(-1)).toEqual(op4(null));
    expect(voice.current).toBeNull();
    expect(posts.at(-1)?.line).toContain('bridge went away');
  });

  test('on a stall, tells the channel and forgets the call', async () => {
    const { voice, socket, from, posts } = await inCall();
    await from(socket, { type: 'stall', reason: 'rejoin_cap' });
    expect(voice.current).toBeNull();
    expect(posts.at(-1)?.line).toBe('voice stalled: rejoin_cap');
  });

  test('a restart keeps the call on the bridge and says so', async () => {
    const { voice, socket, sends, posts } = await inCall();
    await voice.stop();
    expect(socket.closed?.code).toBe(CLOSE_RESTARTING);
    expect(
      sends.some(
        (payload) => payload.op === 4 && payload.d.channel_id === null,
      ),
    ).toBe(false);
    expect(posts.at(-1)?.line).toContain('restarting');
  });
});

describe('a held call', () => {
  test('is adopted from the bridge, and rejoined on a fresh gateway session', async () => {
    const { voice, link, from, state, sends } = harness();
    const socket = await link();
    await from(socket, state('ready'));
    expect(voice.current).toEqual({
      guildId: GUILD,
      channelId: VOICE,
      ownerId: OWNER,
      originChannelId: null,
      threadId: null,
      status: 'ready',
    });
    await voice.onReady(BOT);
    expect(sends).toEqual([op4(VOICE)]);
  });

  test("the old call's last state does not clobber a new join", async () => {
    const { voice, link, from, state } = harness();
    const socket = await link();
    voice.onGuildCreate([{ user_id: OWNER, channel_id: VOICE } as never]);
    await from(socket, state('ready', OTHER_VOICE));
    await voice.join(OWNER, TEXT);
    await from(socket, state('destroyed', OTHER_VOICE));
    expect(voice.current?.channelId).toBe(VOICE);
    await from(socket, state('joining'));
    expect(voice.current?.status).toBe('joining');
  });
});

describe('a mention', () => {
  test("answers the owner's committed words through the lane as speak frames, and ends the talk with the call", async () => {
    const { voice, link, from, state, log } = harness();
    voice.setLane({
      async *reply(turns, _signal, callId) {
        expect(callId).toStartWith(`voice:${VOICE}:`);
        yield `heard ${turns.length}`;
      },
    });
    const socket = await link();
    voice.onGuildCreate([{ user_id: OWNER, channel_id: VOICE } as never]);
    await voice.join(OWNER, TEXT);
    await from(socket, state('ready'));
    await from(socket, {
      type: 'transcript',
      speakerId: FRIEND,
      text: 'not me',
      final: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await from(socket, {
      type: 'transcript',
      speakerId: OWNER,
      text: 'hello',
      final: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(socket.frames.filter((f) => f.type === 'speak')).toEqual([
      { type: 'speak', text: 'heard 1', final: false },
      { type: 'speak', text: '', final: true },
      { type: 'speak', text: 'heard 3', final: false },
      { type: 'speak', text: '', final: true },
    ]);
    await from(socket, { type: 'barge_in', heardChars: 3 });
    await from(socket, state('destroyed'));
    await from(socket, { type: 'state', call: null });
    expect(log.of('voice: conversation over')[0]?.fields).toMatchObject({
      turns: 2,
      replies: 2,
      bargeIns: 1,
    });
  });

  test('archives an owner-only call without copying to Discord and stops when it becomes shared', async () => {
    const { voice, link, from, state, posts } = harness();
    const lines: [string, string, string, string][] = [];
    voice.transcripts(false);
    voice.setWork({
      threads: {
        onMessage: async () => {},
        stateOf: () => undefined,
        adopt: () => {},
      },
      archiveLine: async (id, owner, role, words) => {
        lines.push([id, owner, role, words]);
      },
    });
    voice.setLane({
      async *reply() {
        yield 'hi';
      },
    });
    const socket = await link();
    voice.onGuildCreate([{ user_id: OWNER, channel_id: VOICE } as never]);
    await voice.join(OWNER, TEXT);
    await from(socket, state('ready'));
    const say = async (text: string) => {
      await from(socket, {
        type: 'transcript',
        speakerId: OWNER,
        text,
        final: true,
      });
      await Bun.sleep(5);
    };
    await say('hello');
    const id = lines[0]?.[0] ?? '';
    expect(id).not.toBeEmpty();
    expect(lines).toEqual([
      [id, OWNER, 'user', 'hello'],
      [id, OWNER, 'agent', 'hi'],
    ]);
    expect(posts.map(({ line }) => line)).toEqual(['joined the voice channel']);
    expect(voice.current?.threadId).toBeNull();
    await voice.onVoiceStateUpdate({
      user_id: FRIEND,
      channel_id: VOICE,
    } as never);
    await say('shared');
    await voice.onVoiceStateUpdate({
      user_id: FRIEND,
      channel_id: null,
    } as never);
    await say('after sharing');
    expect(lines).toHaveLength(2);
  });

  test('opens one thread for the call at its first line, keeps the words there, and runs work in it', async () => {
    const posts: [string, string][] = [];
    const threadsOpened: [string, string, string][] = [];
    const adopted: string[] = [];
    const complete: ((result: string | null) => void)[] = [];
    const inbound: {
      threadId: string | null;
      content: string;
      mentionsMe: boolean;
    }[] = [];
    const { voice, link, from, state, log } = harness();
    let n = 0;
    (
      voice as unknown as { options: Record<string, unknown> }
    ).options.rootMessage = async (channelId: string, content: string) => {
      posts.push([channelId, content]);
      n += 1;
      return `m${n}`;
    };
    (
      voice as unknown as { options: Record<string, unknown> }
    ).options.openThread = async (
      channelId: string,
      messageId: string,
      name: string,
    ) => {
      threadsOpened.push([channelId, messageId, name]);
      return 't1';
    };
    voice.setWork({
      threads: {
        onMessage: async (message) => {
          if (message.onResult) complete.push(message.onResult);
          inbound.push({
            threadId: message.threadId,
            content: message.content,
            mentionsMe: message.mentionsMe,
          });
        },
        stateOf: () => 'turn',
        adopt: (ref) => adopted.push(ref.thread),
      },
    });
    voice.setLane({
      async *reply(turns, _signal, _id, tools = []) {
        const start = tools.find((t) => t.name === 'start_task');
        if (turns.at(-1)?.content === 'look up the backups' && start) {
          await start.execute({ task: 'look up the backups', readOnly: true });
          yield 'on it';
          return;
        }
        yield 'hi';
      },
    });
    const socket = await link();
    voice.onGuildCreate([{ user_id: OWNER, channel_id: VOICE } as never]);
    await voice.join(OWNER, TEXT);
    await from(socket, state('ready'));
    await from(socket, {
      type: 'transcript',
      speakerId: OWNER,
      text: 'hello',
      final: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(threadsOpened).toEqual([
      [TEXT, 'm1', expect.stringContaining('voice ')],
    ]);
    expect(adopted).toEqual(['t1']);
    expect(voice.current?.threadId).toBe('t1');
    expect(posts.slice(1)).toEqual([
      ['t1', 'you: hello'],
      ['t1', 'Assistant: hi'],
    ]);
    voice.transcripts(false);
    await from(socket, {
      type: 'transcript',
      speakerId: OWNER,
      text: 'look up the backups',
      final: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(threadsOpened).toHaveLength(1);
    expect(posts.slice(3)).toEqual([['t1', 'voice: look up the backups']]);
    expect(socket.frames).toContainEqual({
      type: 'speak',
      text: 'on it',
      final: false,
    });
    expect(inbound).toEqual([
      { threadId: 't1', content: 'look up the backups', mentionsMe: false },
    ]);
    complete[0]?.('All backups are current.');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(socket.frames.filter((f) => f.type === 'announce')).toHaveLength(1);
    expect(log.of('voice: call thread open')).toHaveLength(1);
  });

  test('a join from a place that holds no thread keeps the call to that channel', async () => {
    const posts: [string, string][] = [];
    const adopted: string[] = [];
    const { voice, link, from, state, log } = harness();
    (
      voice as unknown as { options: Record<string, unknown> }
    ).options.rootMessage = async (channelId: string, content: string) => {
      posts.push([channelId, content]);
      return `m${posts.length}`;
    };
    (
      voice as unknown as { options: Record<string, unknown> }
    ).options.openThread = async () => {
      throw new Error('Cannot execute action on this channel type');
    };
    voice.setWork({
      threads: {
        onMessage: async () => {},
        stateOf: () => undefined,
        adopt: (ref) => adopted.push(ref.thread),
      },
    });
    voice.setLane({
      async *reply() {
        yield 'hi';
      },
    });
    const socket = await link();
    voice.onGuildCreate([{ user_id: OWNER, channel_id: VOICE } as never]);
    await voice.join(OWNER, TEXT);
    await from(socket, state('ready'));
    await from(socket, {
      type: 'transcript',
      speakerId: OWNER,
      text: 'hello',
      final: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(adopted).toEqual([TEXT]);
    expect(voice.current?.threadId).toBe(TEXT);
    expect(posts.slice(1)).toEqual([
      [TEXT, 'you: hello'],
      [TEXT, 'Assistant: hi'],
    ]);
    expect(socket.frames.some((frame) => frame.type === 'speak')).toBe(true);
    expect(log.of('voice: the call keeps to its channel')).toHaveLength(1);
  });

  test('knows who is in the channel and who is talking, by name, without hearing them', async () => {
    const asked: string[] = [];
    const { voice, link, from, state, clock } = harness();
    (voice as unknown as { options: Record<string, unknown> }).options.member =
      async (userId: string) => {
        asked.push(userId);
        return { name: 'Pat', username: 'pat', roles: ['Crew'] };
      };
    let peopleTool:
      | { execute(args: Record<string, never>): Promise<string> }
      | undefined;
    const notes: string[] = [];
    voice.setWork({
      threads: {
        onMessage: async () => {},
        stateOf: () => undefined,
        adopt: () => {},
      },
    });
    voice.setLane({
      async *reply(turns, _signal, _id, tools = []) {
        peopleTool = tools.find((t) => t.name === 'channel_members');
        const note = turns.find((t) => t.content.startsWith('[channel]'));
        if (note) notes.push(note.content);
        yield 'hi';
      },
    });
    const socket = await link();
    voice.onGuildCreate([
      { user_id: OWNER, channel_id: VOICE },
      { user_id: FRIEND, channel_id: VOICE },
    ] as never);
    await voice.join(OWNER, TEXT);
    await from(socket, state('ready'));
    await from(socket, { type: 'speaking', userId: FRIEND, speaking: true });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await from(socket, {
      type: 'transcript',
      speakerId: OWNER,
      text: 'who is here',
      final: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(asked).toEqual([OWNER, FRIEND]);
    expect(notes).toEqual([
      '[channel] With the owner in the channel: Pat (talking). Anyone may talk to you; only the owner can ask you for work.',
    ]);
    if (!peopleTool) throw new Error('no channel_members tool');
    await from(socket, { type: 'speaking', userId: FRIEND, speaking: false });
    expect(await peopleTool.execute({})).toBe(
      [
        '- the owner (Pat): @pat; Crew',
        '- Pat: @pat; Crew; spoke just now',
      ].join('\n'),
    );
    await clock.advance(20_000);
    expect(await peopleTool.execute({})).toBe(
      ['- the owner (Pat): @pat; Crew', '- Pat: @pat; Crew'].join('\n'),
    );
    await from(socket, { type: 'speaking', userId: BOT, speaking: true });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await peopleTool.execute({})).toContain(
      '- Pat: @pat; Crew; talking',
    );
    expect((await peopleTool.execute({})).split('\n')).toHaveLength(3);
  });

  test('is a voice command only when it says just join or leave', () => {
    expect(voiceCommand(`<@${BOT}> join`, BOT)).toBe('join');
    expect(voiceCommand(`<@!${BOT}>  Leave `, BOT)).toBe('leave');
    expect(voiceCommand(`<@${BOT}> join us for dinner`, BOT)).toBeNull();
    expect(voiceCommand('join', BOT)).toBe('join');
  });

  test('runs Discord calls over ElevenLabs Realtime when flagged on and the bridge supports it', async () => {
    const clock = new FakeClock();
    const log = new RecordingLog();
    const rtSockets: {
      url: string;
      readyState: number;
      sent: Record<string, unknown>[];
      onopen: ((e: Event) => void) | null;
      onmessage: ((e: MessageEvent) => void) | null;
      onclose: ((e: CloseEvent) => void) | null;
      onerror: ((e: Event) => void) | null;
      send: (t: string) => void;
      close: (code?: number, reason?: string) => void;
      open: () => void;
      receive: (m: Record<string, unknown>) => void;
    }[] = [];
    const noTimer = (() => 0) as unknown as typeof setTimeout;
    const voice = new Voice({
      guildId: GUILD,
      transcripts: false,
      allowedUserIds: new Set([OWNER]),
      allowedChannelIds: new Set([TEXT, VOICE]),
      gateway: { send: async () => {} },
      clock,
      log,
      post: async () => {},
      member: async () => ({ name: 'Pat', username: 'pat', roles: ['Crew'] }),
      realtime: {
        api: 'https://api.test',
        keyFile: '/nonexistent/key',
        model: 'eleven_realtime_v1_max',
        voiceId: 'OwnerVoice00001',
        voices: [],
        connectTimeoutMs: 50,
        maxDurationSecs: 3_600,
      },
      realtimeReadKey: async () => 'rt-key',
      realtimeConnect: (url) => {
        const socket = {
          url,
          readyState: 0,
          sent: [] as Record<string, unknown>[],
          onopen: null as ((e: Event) => void) | null,
          onmessage: null as ((e: MessageEvent) => void) | null,
          onclose: null as ((e: CloseEvent) => void) | null,
          onerror: null as ((e: Event) => void) | null,
          send(t: string) {
            this.sent.push(JSON.parse(t));
          },
          close(code?: number, reason?: string) {
            this.readyState = 3;
            this.onclose?.({
              code: code ?? 1000,
              reason: reason ?? '',
            } as CloseEvent);
          },
          open() {
            this.readyState = 1;
            this.onopen?.({} as Event);
          },
          receive(m: Record<string, unknown>) {
            this.onmessage?.({ data: JSON.stringify(m) } as MessageEvent);
          },
        };
        rtSockets.push(socket);
        queueMicrotask(() => socket.open());
        return socket as unknown as SpeechSocket;
      },
      realtimeTimers: {
        setTimer: noTimer,
        clearTimer: (() => {}) as typeof clearTimeout,
        setTicker: noTimer as unknown as typeof setInterval,
        clearTicker: (() => {}) as typeof clearInterval,
      },
    });
    const archived: [string, string, string][] = [];
    voice.setWork({
      threads: {
        onMessage: async () => {},
        stateOf: () => undefined,
        adopt: () => {},
      },
      realtimeVoiceModel: () => 'eleven_realtime_v1_mini',
      archiveLine: async (_id, owner, role, text) => {
        archived.push([owner, role, text]);
      },
    });

    const binaryOut: Buffer[] = [];
    const bridgeSocket = new FakeSocket();
    bridgeSocket.sendBinary = (pcm) => binaryOut.push(Buffer.from(pcm));
    voice.attach(bridgeSocket);
    await voice.receive(
      bridgeSocket,
      JSON.stringify({
        type: 'ready',
        protocol: 1,
        version: '0.1.0',
        realtime: true,
      }),
    );
    voice.onGuildCreate([{ user_id: OWNER, channel_id: VOICE } as never]);
    await voice.join(OWNER, TEXT);
    expect(bridgeSocket.frames.find((f) => f.type === 'join')).toMatchObject({
      type: 'join',
      realtime: true,
    });

    await voice.receive(
      bridgeSocket,
      JSON.stringify({
        type: 'state',
        call: {
          guildId: GUILD,
          channelId: VOICE,
          ownerId: OWNER,
          status: 'ready',
          ownerFrames: 0,
          resubscribes: 0,
          rejoins: 0,
        },
      }),
    );
    await Bun.sleep(5);
    expect(rtSockets).toHaveLength(1);
    const rt = rtSockets[0]!;
    rt.receive({ type: 'session.created' });
    expect(rt.sent[0]).toMatchObject({
      type: 'session.update',
      session: {
        model: 'eleven_realtime_v1_mini',
        audio: { output: { voice: 'OwnerVoice00001' } },
      },
    });
    rt.receive({ type: 'session.updated' });

    voice.receiveBinary(bridgeSocket, Buffer.alloc(4_800, 3));
    expect(rt.sent.some((m) => m.type === 'input_audio_buffer.append')).toBe(
      true,
    );

    rt.receive({ type: 'response.created' });
    rt.receive({
      type: 'response.output_audio.delta',
      delta: Buffer.from([7, 8, 9, 10]).toString('base64'),
    });
    rt.receive({ type: 'response.output_audio.done' });
    rt.receive({
      type: 'response.output_audio_transcript.done',
      transcript: '[calm] Ready.',
    });
    rt.receive({ type: 'response.done', response: { status: 'completed' } });
    await Bun.sleep(5);

    expect(binaryOut).toEqual([Buffer.from([7, 8, 9, 10])]);
    expect(
      bridgeSocket.frames.find((f) => f.type === 'audio_end'),
    ).toMatchObject({
      trace: {
        voiceCall: expect.any(String),
        voiceSession: expect.any(String),
        stream: 1,
        response: 1,
        sent: 1,
        dropped: 0,
      },
    });
    const timeline = log.entries
      .filter((e) => e.msg === 'voice: sequence' || e.msg === 'voice: playback')
      .map((e) => e.fields);
    expect(timeline.map((e) => e?.order)).toEqual(timeline.map((_, i) => i));
    expect(new Set(timeline.map((e) => e?.voiceSession)).size).toBe(1);
    expect(JSON.stringify(timeline)).not.toContain(OWNER);
    expect(JSON.stringify(timeline)).not.toContain('Ready.');
    expect(
      bridgeSocket.frames.find((f) => f.type === 'audio_end'),
    ).toMatchObject({
      trace: {
        voiceSession: timeline[0]?.voiceSession,
        voiceCall: timeline[0]?.voiceCall,
      },
    });
    expect(archived).toEqual([[OWNER, 'agent', 'Ready.']]);

    rt.receive({ type: 'response.created' });
    rt.receive({ type: 'input_audio_buffer.speech_started' });
    expect(
      bridgeSocket.frames.filter((f) => f.type === 'stop_playback'),
    ).toHaveLength(1);
    rt.receive({ type: 'response.done', response: { status: 'cancelled' } });

    rt.sent.length = 0;
    await voice.receive(
      bridgeSocket,
      JSON.stringify({ type: 'speaking', userId: FRIEND, speaking: true }),
    );
    await Bun.sleep(5);
    const update = rt.sent.find((m) => m.type === 'session.update') as
      | {
          session?: {
            tools?: { name: string }[];
            instructions?: string;
            audio?: { input?: { turn_detection?: { eagerness?: string } } };
          };
        }
      | undefined;
    expect(update?.session?.tools?.map((t) => t.name)).toEqual([
      'channel_members',
      'current_time',
      'roll_or_pick',
      'set_timer',
      'cancel_timer',
    ]);
    expect(update?.session?.audio?.input?.turn_detection?.eagerness).toBe(
      'low',
    );
    expect(update?.session?.instructions).toContain('You hear everyone live');

    const speaksBefore = bridgeSocket.frames.filter(
      (f) => f.type === 'speak',
    ).length;
    rt.close(1006, 'lost');
    voice.receiveBinary(bridgeSocket, Buffer.alloc(4_800, 1));
    await voice.receive(
      bridgeSocket,
      JSON.stringify({
        type: 'transcript',
        speakerId: FRIEND,
        text: 'still there?',
        final: true,
      }),
    );
    await Bun.sleep(5);
    expect(rtSockets).toHaveLength(1);
    expect(bridgeSocket.frames.filter((f) => f.type === 'speak').length).toBe(
      speaksBefore,
    );
  });

  test('adopts an existing non-realtime bridge call on Talk even when realtime is configured', async () => {
    const { voice, link, from, state } = harness();
    (
      voice as unknown as { options: Record<string, unknown> }
    ).options.realtime = {
      api: 'https://api.test',
      keyFile: '/nonexistent/key',
      model: 'eleven_realtime_v1_max',
      voiceId: 'OwnerVoice00001',
      connectTimeoutMs: 50,
      maxDurationSecs: 3_600,
    };
    voice.setLane({
      async *reply() {
        yield 'still on native';
      },
    });
    const socket = await link();
    await from(socket, state('ready'));
    expect(voice.current?.realtime).toBeUndefined();
    await from(socket, {
      type: 'transcript',
      speakerId: OWNER,
      text: 'hello',
      final: true,
    });
    await Bun.sleep(10);
    expect(
      socket.frames.some(
        (f) => f.type === 'speak' && f.text === 'still on native',
      ),
    ).toBe(true);
  });

  test('falls back to Scribe+TTS when the bridge does not advertise realtime', async () => {
    const { voice, link } = harness();
    (
      voice as unknown as { options: Record<string, unknown> }
    ).options.realtime = {
      api: 'https://api.test',
      keyFile: '/nonexistent/key',
      model: 'eleven_realtime_v1_max',
      voiceId: 'OwnerVoice00001',
      connectTimeoutMs: 50,
      maxDurationSecs: 3_600,
    };
    const socket = await link();
    voice.onGuildCreate([{ user_id: OWNER, channel_id: VOICE } as never]);
    await voice.join(OWNER, TEXT);
    expect(socket.frames.find((f) => f.type === 'join')).toEqual({
      type: 'join',
      guildId: GUILD,
      channelId: VOICE,
      ownerId: OWNER,
    });
  });

  test('resolves Discord nicknames, tracks presence on /join channel:, allows room tools in shared rooms, and works in secondary guilds', async () => {
    const policy = { ...voiceDefaults };
    const clock = new FakeClock(Date.parse('2026-12-05T22:00:00Z'));
    const log = new RecordingLog();
    const rtSockets: {
      sent: Record<string, unknown>[];
      readyState: number;
      onopen: ((e: Event) => void) | null;
      onmessage: ((e: MessageEvent) => void) | null;
      onclose: ((e: CloseEvent) => void) | null;
      onerror: ((e: Event) => void) | null;
      send: (t: string) => void;
      close: (code?: number, reason?: string) => void;
      open: () => void;
      receive: (m: Record<string, unknown>) => void;
    }[] = [];
    const noTimer = (() => 0) as unknown as typeof setTimeout;
    const secondaryGuild = '359844006676660234';
    const secondaryVoice = '359844006676660999';
    const webStarted: string[] = [];
    const voice = new Voice({
      guildId: GUILD,
      voiceGuildIds: new Set([secondaryGuild]),
      allowedUserIds: new Set([OWNER]),
      allowedChannelIds: new Set([TEXT]),
      gateway: { send: async () => {} },
      clock,
      log,
      post: async () => {},
      voiceChannelOf: async () => secondaryVoice,
      member: async (id) =>
        id === OWNER
          ? { name: 'Jon', username: 'jon', roles: ['Admin'] }
          : { name: 'Nate', username: 'nate', roles: ['Squad'] },
      realtime: {
        api: 'https://api.test',
        keyFile: '/nonexistent/key',
        model: 'eleven_realtime_v1_max',
        voiceId: 'OwnerVoice00001',
        voices: [],
        connectTimeoutMs: 50,
        maxDurationSecs: 3_600,
      },
      realtimeReadKey: async () => 'rt-key',
      realtimeConnect: () => {
        const socket = {
          readyState: 0,
          sent: [] as Record<string, unknown>[],
          onopen: null as ((e: Event) => void) | null,
          onmessage: null as ((e: MessageEvent) => void) | null,
          onclose: null as ((e: CloseEvent) => void) | null,
          onerror: null as ((e: Event) => void) | null,
          send(t: string) {
            this.sent.push(JSON.parse(t));
          },
          close(code?: number, reason?: string) {
            this.readyState = 3;
            this.onclose?.({
              code: code ?? 1000,
              reason: reason ?? '',
            } as CloseEvent);
          },
          open() {
            this.readyState = 1;
            this.onopen?.({} as Event);
          },
          receive(m: Record<string, unknown>) {
            this.onmessage?.({ data: JSON.stringify(m) } as MessageEvent);
          },
        };
        rtSockets.push(socket);
        queueMicrotask(() => socket.open());
        return socket as unknown as SpeechSocket;
      },
      realtimeTimers: {
        setTimer: noTimer,
        clearTimer: (() => {}) as typeof clearTimeout,
        setTicker: noTimer as unknown as typeof setInterval,
        clearTicker: (() => {}) as typeof clearInterval,
      },
    });
    voice.setWork({
      threads: {
        onMessage: async () => {},
        stateOf: () => undefined,
        adopt: () => {},
      },
      voicePolicy: () => policy,
      allowsMcp: (id, name) => id === OWNER && name === 'weather_current',
      mcp: {
        tools: () => [
          {
            name: 'weather_current',
            voice: true,
            description: 'Current weather',
            parameters: Type.Object({}),
            replay: 'unsafe',
            execute: async () => ({
              output: [{ type: 'text', text: '-1 C, clear.' }],
            }),
          },
          {
            name: 'kthx_list_apps',
            voice: true,
            description: 'List apps',
            parameters: Type.Object({}),
            replay: 'unsafe',
            execute: async () => ({
              output: [{ type: 'text', text: 'app1' }],
            }),
          },
        ],
        onChange: () => () => {},
        start: () => {},
        ready: async () => true,
        close: async () => {},
      },
      startWebTask: async (ownerDiscordId, task) => {
        expect(ownerDiscordId).toBe(OWNER);
        webStarted.push(task);
        return 'web:task-1';
      },
    });

    const bridgeSocket = new FakeSocket();
    bridgeSocket.sendBinary = () => {};
    voice.attach(bridgeSocket);
    await voice.receive(
      bridgeSocket,
      JSON.stringify({
        type: 'ready',
        protocol: 1,
        version: '0.1.0',
        realtime: true,
      }),
    );
    await voice.join(OWNER, null, secondaryGuild, secondaryVoice);
    await voice.receive(
      bridgeSocket,
      JSON.stringify({
        type: 'state',
        call: {
          guildId: secondaryGuild,
          channelId: secondaryVoice,
          ownerId: OWNER,
          status: 'ready',
          ownerFrames: 0,
          resubscribes: 0,
          rejoins: 0,
        },
      }),
    );
    await Bun.sleep(10);

    const rt = rtSockets[0]!;
    rt.receive({ type: 'session.created' });
    const initialSession = (rt.sent[0] as { session?: Record<string, unknown> })
      ?.session;
    expect(String(initialSession?.instructions)).toContain(
      'Never assume the speaker is the owner',
    );
    expect(String(initialSession?.instructions)).toContain(
      'Jon is alone in the voice channel with you right now',
    );
    const toolNames = (
      initialSession?.tools as { name: string }[] | undefined
    )?.map((t) => t.name);
    expect(toolNames).toContain('start_task');
    expect(toolNames).toContain('weather_current');
    expect(toolNames).not.toContain('kthx_list_apps');

    rt.receive({ type: 'session.updated' });
    rt.receive({ type: 'response.created' });
    rt.receive({
      type: 'response.function_call_arguments.done',
      call_id: 'c1',
      name: 'start_task',
      arguments: JSON.stringify({ task: 'check cluster pods' }),
    });
    rt.receive({ type: 'response.done', response: { status: 'completed' } });
    await Bun.sleep(10);
    expect(webStarted).toEqual(['check cluster pods']);

    rt.sent.length = 0;
    await voice.receive(
      bridgeSocket,
      JSON.stringify({ type: 'speaking', userId: FRIEND, speaking: true }),
    );
    await Bun.sleep(10);
    const sharedUpdate = rt.sent.find((m) => m.type === 'session.update') as
      | {
          session?: {
            tools?: { name: string }[];
            instructions?: string;
            audio?: { input?: { turn_detection?: { eagerness?: string } } };
          };
        }
      | undefined;
    expect(sharedUpdate?.session?.audio?.input?.turn_detection?.eagerness).toBe(
      'low',
    );
    const sharedTools = sharedUpdate?.session?.tools?.map((t) => t.name);
    expect(sharedTools).toContain('weather_current');
    expect(sharedTools).toContain('channel_members');
    expect(sharedTools).not.toContain('start_task');
    expect(sharedTools).not.toContain('kthx_list_apps');
    expect(sharedUpdate?.session?.instructions).toContain(
      'In the voice channel right now: Jon, Nate (talking)',
    );
    policy.voiceSharedToolsDisabled = true;
    rt.sent.length = 0;
    voice.syncPrompt();
    await Bun.sleep(10);
    const limited = rt.sent.find((m) => m.type === 'session.update') as {
      session: { tools: unknown[] };
    };
    expect(limited.session.tools).toEqual([]);
  });

  test('reconnects boundedly on unexpected Realtime disconnects and re-seeds transcript history', async () => {
    const clock = new FakeClock();
    const log = new RecordingLog();
    const posts: string[] = [];
    const rtSockets: {
      sent: Record<string, unknown>[];
      readyState: number;
      onopen: ((e: Event) => void) | null;
      onmessage: ((e: MessageEvent) => void) | null;
      onclose: ((e: CloseEvent) => void) | null;
      onerror: ((e: Event) => void) | null;
      send: (t: string) => void;
      close: (code?: number, reason?: string) => void;
      open: () => void;
      receive: (m: Record<string, unknown>) => void;
    }[] = [];
    const noTimer = (() => 0) as unknown as typeof setTimeout;
    const voice = new Voice({
      guildId: GUILD,
      allowedUserIds: new Set([OWNER]),
      allowedChannelIds: new Set([TEXT]),
      gateway: { send: async () => {} },
      clock,
      log,
      post: async (_channelId, line) => {
        posts.push(line);
      },
      realtime: {
        api: 'https://api.test',
        keyFile: '/nonexistent/key',
        model: 'eleven_realtime_v1_max',
        voiceId: 'OwnerVoice00001',
        voices: [],
        connectTimeoutMs: 50,
        maxDurationSecs: 3_600,
      },
      realtimeReadKey: async () => 'rt-key',
      realtimeConnect: () => {
        const socket = {
          readyState: 0,
          sent: [] as Record<string, unknown>[],
          onopen: null as ((e: Event) => void) | null,
          onmessage: null as ((e: MessageEvent) => void) | null,
          onclose: null as ((e: CloseEvent) => void) | null,
          onerror: null as ((e: Event) => void) | null,
          send(t: string) {
            this.sent.push(JSON.parse(t));
          },
          close(code?: number, reason?: string) {
            this.readyState = 3;
            this.onclose?.({
              code: code ?? 1000,
              reason: reason ?? '',
            } as CloseEvent);
          },
          open() {
            this.readyState = 1;
            this.onopen?.({} as Event);
          },
          receive(m: Record<string, unknown>) {
            this.onmessage?.({ data: JSON.stringify(m) } as MessageEvent);
          },
        };
        rtSockets.push(socket);
        queueMicrotask(() => socket.open());
        return socket as unknown as SpeechSocket;
      },
      realtimeTimers: {
        setTimer: noTimer,
        clearTimer: (() => {}) as typeof clearTimeout,
        setTicker: noTimer as unknown as typeof setInterval,
        clearTicker: (() => {}) as typeof clearInterval,
      },
    });
    const bridgeSocket = new FakeSocket();
    bridgeSocket.sendBinary = () => {};
    voice.attach(bridgeSocket);
    await voice.receive(
      bridgeSocket,
      JSON.stringify({
        type: 'ready',
        protocol: 1,
        version: '0.1.0',
        realtime: true,
      }),
    );
    voice.onGuildCreate([{ user_id: OWNER, channel_id: VOICE } as never]);
    await voice.join(OWNER, TEXT);
    await voice.receive(
      bridgeSocket,
      JSON.stringify({
        type: 'state',
        call: {
          guildId: GUILD,
          channelId: VOICE,
          ownerId: OWNER,
          status: 'ready',
          ownerFrames: 0,
          resubscribes: 0,
          rejoins: 0,
        },
      }),
    );
    await Bun.sleep(10);
    const first = rtSockets[0]!;
    first.receive({ type: 'session.created' });
    first.receive({ type: 'session.updated' });
    first.receive({
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: 'u1',
      transcript: 'drop Superstore',
    });
    first.receive({
      type: 'response.output_audio_transcript.done',
      transcript: 'Dropping Superstore.',
    });

    first.close(1006, 'lost');
    await clock.advance(1_000);
    await Bun.sleep(10);
    expect(rtSockets).toHaveLength(2);

    const second = rtSockets[1]!;
    second.receive({ type: 'session.created' });
    second.receive({ type: 'session.updated' });
    const seeded = second.sent.filter(
      (m) => m.type === 'conversation.item.create',
    );
    expect(seeded).toHaveLength(2);
    expect(JSON.stringify(seeded)).toContain('drop Superstore');
    expect(JSON.stringify(seeded)).toContain('Dropping Superstore.');

    for (let i = 1; i <= REALTIME_RECONNECT_CAP; i++) {
      rtSockets.at(-1)!.close(1006, 'lost');
      await clock.advance(1_000 * i);
      await Bun.sleep(10);
    }
    rtSockets.at(-1)!.close(1006, 'lost');
    await Bun.sleep(10);
    expect(posts).toContain('realtime voice disconnected');
  });

  test('skips redundant session.update on repeated speaking events and patches only changed fields', async () => {
    const clock = new FakeClock(Date.parse('2026-12-06T15:00:00Z'));
    const log = new RecordingLog();
    const rtSockets: {
      sent: Record<string, unknown>[];
      readyState: number;
      onopen: ((e: Event) => void) | null;
      onmessage: ((e: MessageEvent) => void) | null;
      onclose: ((e: CloseEvent) => void) | null;
      onerror: ((e: Event) => void) | null;
      send: (t: string) => void;
      close: (code?: number, reason?: string) => void;
      open: () => void;
      receive: (m: Record<string, unknown>) => void;
    }[] = [];
    const noTimer = (() => 0) as unknown as typeof setTimeout;
    const voice = new Voice({
      guildId: GUILD,
      allowedUserIds: new Set([OWNER]),
      allowedChannelIds: new Set([TEXT]),
      gateway: { send: async () => {} },
      clock,
      log,
      post: async () => {},
      member: async (id) =>
        id === OWNER
          ? { name: 'Jon', username: 'jon', roles: [] }
          : { name: 'Nate', username: 'nate', roles: [] },
      realtime: {
        api: 'https://api.test',
        keyFile: '/nonexistent/key',
        model: 'eleven_realtime_v1_max',
        voiceId: 'OwnerVoice00001',
        voices: [],
        connectTimeoutMs: 50,
        maxDurationSecs: 3_600,
      },
      realtimeReadKey: async () => 'rt-key',
      realtimeConnect: () => {
        const socket = {
          readyState: 0,
          sent: [] as Record<string, unknown>[],
          onopen: null as ((e: Event) => void) | null,
          onmessage: null as ((e: MessageEvent) => void) | null,
          onclose: null as ((e: CloseEvent) => void) | null,
          onerror: null as ((e: Event) => void) | null,
          send(t: string) {
            this.sent.push(JSON.parse(t));
          },
          close(code?: number, reason?: string) {
            this.readyState = 3;
            this.onclose?.({
              code: code ?? 1000,
              reason: reason ?? '',
            } as CloseEvent);
          },
          open() {
            this.readyState = 1;
            this.onopen?.({} as Event);
          },
          receive(m: Record<string, unknown>) {
            this.onmessage?.({ data: JSON.stringify(m) } as MessageEvent);
          },
        };
        rtSockets.push(socket);
        queueMicrotask(() => socket.open());
        return socket as unknown as SpeechSocket;
      },
      realtimeTimers: {
        setTimer: noTimer,
        clearTimer: (() => {}) as typeof clearTimeout,
        setTicker: noTimer as unknown as typeof setInterval,
        clearTicker: (() => {}) as typeof clearInterval,
      },
    });
    const bridgeSocket = new FakeSocket();
    bridgeSocket.sendBinary = () => {};
    voice.attach(bridgeSocket);
    await voice.receive(
      bridgeSocket,
      JSON.stringify({
        type: 'ready',
        protocol: 1,
        version: '0.1.0',
        realtime: true,
      }),
    );
    voice.onGuildCreate([{ user_id: OWNER, channel_id: VOICE } as never]);
    await voice.join(OWNER, TEXT);
    await voice.receive(
      bridgeSocket,
      JSON.stringify({
        type: 'state',
        call: {
          guildId: GUILD,
          channelId: VOICE,
          ownerId: OWNER,
          status: 'ready',
          ownerFrames: 0,
          resubscribes: 0,
          rejoins: 0,
        },
      }),
    );
    await Bun.sleep(10);
    const rt = rtSockets[0]!;
    rt.receive({ type: 'session.created' });
    rt.receive({ type: 'session.updated' });
    rt.sent.length = 0;

    await clock.advance(2_500);
    await voice.receive(
      bridgeSocket,
      JSON.stringify({ type: 'speaking', userId: OWNER, speaking: true }),
    );
    await clock.advance(2_500);
    await voice.receive(
      bridgeSocket,
      JSON.stringify({ type: 'speaking', userId: OWNER, speaking: false }),
    );
    await voice.receive(
      bridgeSocket,
      JSON.stringify({ type: 'speaking', userId: OWNER, speaking: true }),
    );
    await voice.receive(
      bridgeSocket,
      JSON.stringify({ type: 'speaking', userId: OWNER, speaking: false }),
    );
    await clock.advance(16_000);
    await Bun.sleep(10);
    expect(rt.sent.filter((m) => m.type === 'session.update')).toEqual([]);

    await voice.receive(
      bridgeSocket,
      JSON.stringify({ type: 'speaking', userId: FRIEND, speaking: true }),
    );
    await Bun.sleep(10);
    expect(rt.sent.filter((m) => m.type === 'session.update')).toHaveLength(1);
    rt.sent.length = 0;

    await voice.receive(
      bridgeSocket,
      JSON.stringify({ type: 'speaking', userId: FRIEND, speaking: true }),
    );
    await Bun.sleep(10);
    expect(rt.sent.filter((m) => m.type === 'session.update')).toEqual([]);

    await voice.receive(
      bridgeSocket,
      JSON.stringify({ type: 'speaking', userId: OWNER, speaking: true }),
    );
    await Bun.sleep(10);
    const updates = rt.sent.filter((m) => m.type === 'session.update') as {
      session: Record<string, unknown>;
    }[];
    expect(updates).toHaveLength(1);
    expect(updates[0]?.session.instructions).toContain('Jon (talking)');
    expect(updates[0]?.session.tools).toBeUndefined();
    expect(updates[0]?.session.audio).toBeUndefined();

    rt.sent.length = 0;
    await voice.receive(
      bridgeSocket,
      JSON.stringify({ type: 'speaking', userId: OWNER, speaking: true }),
    );
    await voice.receive(
      bridgeSocket,
      JSON.stringify({ type: 'speaking', userId: OWNER, speaking: false }),
    );
    await clock.advance(16_000);
    await Bun.sleep(10);
    expect(rt.sent.filter((m) => m.type === 'session.update')).toEqual([]);
  });

  test('applies custom voicePrompt and live-syncs active realtime sessions via syncPrompt', async () => {
    const clock = new FakeClock(Date.parse('2026-12-06T16:00:00Z'));
    const log = new RecordingLog();
    let currentPrompt = 'Initial custom voice persona.';
    const rtSockets: {
      sent: Record<string, unknown>[];
      readyState: number;
      onopen: ((e: Event) => void) | null;
      onmessage: ((e: MessageEvent) => void) | null;
      onclose: ((e: CloseEvent) => void) | null;
      onerror: ((e: Event) => void) | null;
      send: (t: string) => void;
      close: (code?: number, reason?: string) => void;
      open: () => void;
      receive: (m: Record<string, unknown>) => void;
    }[] = [];
    const noTimer = (() => 0) as unknown as typeof setTimeout;
    const voice = new Voice({
      guildId: GUILD,
      allowedUserIds: new Set([OWNER]),
      allowedChannelIds: new Set([TEXT]),
      gateway: { send: async () => {} },
      clock,
      log,
      post: async () => {},
      realtime: {
        api: 'https://api.test',
        keyFile: '/nonexistent/key',
        model: 'eleven_realtime_v1_max',
        voiceId: 'OwnerVoice00001',
        voices: [],
        connectTimeoutMs: 50,
        maxDurationSecs: 3_600,
      },
      realtimeReadKey: async () => 'rt-key',
      realtimeConnect: () => {
        const socket = {
          readyState: 0,
          sent: [] as Record<string, unknown>[],
          onopen: null as ((e: Event) => void) | null,
          onmessage: null as ((e: MessageEvent) => void) | null,
          onclose: null as ((e: CloseEvent) => void) | null,
          onerror: null as ((e: Event) => void) | null,
          send(t: string) {
            this.sent.push(JSON.parse(t));
          },
          close(code?: number, reason?: string) {
            this.readyState = 3;
            this.onclose?.({
              code: code ?? 1000,
              reason: reason ?? '',
            } as CloseEvent);
          },
          open() {
            this.readyState = 1;
            this.onopen?.({} as Event);
          },
          receive(m: Record<string, unknown>) {
            this.onmessage?.({ data: JSON.stringify(m) } as MessageEvent);
          },
        };
        rtSockets.push(socket);
        queueMicrotask(() => socket.open());
        return socket as unknown as SpeechSocket;
      },
      realtimeTimers: {
        setTimer: noTimer,
        clearTimer: (() => {}) as typeof clearTimeout,
        setTicker: noTimer as unknown as typeof setInterval,
        clearTicker: (() => {}) as typeof clearInterval,
      },
    });
    voice.setWork({
      threads: {
        onMessage: async () => {},
        stateOf: () => undefined,
        adopt: () => {},
      },
      voicePrompt: () => currentPrompt,
      voiceTuning: () => ({
        interruptions: false,
        eagerness: 'high',
        pace: 'slower',
        replyLength: 'brief',
      }),
    });
    const bridgeSocket = new FakeSocket();
    bridgeSocket.sendBinary = () => {};
    voice.attach(bridgeSocket);
    await voice.receive(
      bridgeSocket,
      JSON.stringify({
        type: 'ready',
        protocol: 1,
        version: '0.1.0',
        realtime: true,
      }),
    );
    voice.onGuildCreate([{ user_id: OWNER, channel_id: VOICE } as never]);
    await voice.join(OWNER, TEXT);
    await voice.receive(
      bridgeSocket,
      JSON.stringify({
        type: 'state',
        call: {
          guildId: GUILD,
          channelId: VOICE,
          ownerId: OWNER,
          status: 'ready',
          ownerFrames: 0,
          resubscribes: 0,
          rejoins: 0,
        },
      }),
    );
    await Bun.sleep(10);
    const rt = rtSockets[0]!;
    rt.receive({ type: 'session.created' });
    expect(
      (rt.sent[0] as { session?: { instructions?: string } }).session
        ?.instructions,
    ).toContain('Initial custom voice persona.');
    expect(rt.sent[0]).toMatchObject({
      session: {
        instructions: expect.stringContaining('slower pace'),
        audio: {
          input: {
            turn_detection: { interrupt_response: false, eagerness: 'high' },
          },
        },
      },
    });
    rt.receive({ type: 'session.updated' });
    rt.sent.length = 0;

    currentPrompt = 'Updated custom voice persona.';
    voice.syncPrompt();
    await Bun.sleep(10);
    const updates = rt.sent.filter((m) => m.type === 'session.update') as {
      session: Record<string, unknown>;
    }[];
    expect(updates).toHaveLength(1);
    expect(updates[0]?.session.instructions).toContain(
      'Updated custom voice persona.',
    );
    expect(updates[0]?.session.instructions).toContain('slower pace');
    expect(updates[0]?.session.tools).toBeUndefined();
    expect(updates[0]?.session.audio).toBeUndefined();
  });

  test('switches voice live mid-call in Discord Realtime via switch_voice tool without dropping tasks or triggering reconnect', async () => {
    const clock = new FakeClock(Date.parse('2026-12-06T16:00:00Z'));
    const log = new RecordingLog();
    const rtSockets: {
      sent: Record<string, unknown>[];
      readyState: number;
      onopen: ((e: Event) => void) | null;
      onmessage: ((e: MessageEvent) => void) | null;
      onclose: ((e: CloseEvent) => void) | null;
      onerror: ((e: Event) => void) | null;
      send: (t: string) => void;
      close: (code?: number, reason?: string) => void;
      open: () => void;
      receive: (m: Record<string, unknown>) => void;
    }[] = [];
    const posted: string[] = [];
    const noTimer = (() => 0) as unknown as typeof setTimeout;
    const voice = new Voice({
      guildId: GUILD,
      allowedUserIds: new Set([OWNER]),
      allowedChannelIds: new Set([TEXT]),
      gateway: { send: async () => {} },
      clock,
      log,
      post: async (_channel, line) => {
        posted.push(line);
      },
      voices: [
        { id: 'pvc', label: 'PVC', voiceId: 'WxSn1mAg3IRQM6KmJoAQ' },
        { id: 'spuds', label: 'Spuds Oxley', voiceId: 'NOpBlnGInO9m6vDvFkFC' },
        { id: 'vector', label: 'Vector', voiceId: 'NoiYxL9g25M4orC8Q0ls' },
      ],
      realtime: {
        api: 'https://api.test',
        keyFile: '/nonexistent/key',
        model: 'eleven_realtime_v1_max',
        voiceId: 'WxSn1mAg3IRQM6KmJoAQ',
        voices: [
          { id: 'pvc', label: 'PVC', voiceId: 'WxSn1mAg3IRQM6KmJoAQ' },
          {
            id: 'spuds',
            label: 'Spuds Oxley',
            voiceId: 'NOpBlnGInO9m6vDvFkFC',
          },
          { id: 'vector', label: 'Vector', voiceId: 'NoiYxL9g25M4orC8Q0ls' },
        ],
        connectTimeoutMs: 50,
        maxDurationSecs: 3_600,
      },
      realtimeReadKey: async () => 'rt-key',
      realtimeConnect: () => {
        const socket = {
          readyState: 0,
          sent: [] as Record<string, unknown>[],
          onopen: null as ((e: Event) => void) | null,
          onmessage: null as ((e: MessageEvent) => void) | null,
          onclose: null as ((e: CloseEvent) => void) | null,
          onerror: null as ((e: Event) => void) | null,
          send(t: string) {
            this.sent.push(JSON.parse(t));
          },
          close(code?: number, reason?: string) {
            this.readyState = 3;
            this.onclose?.({
              code: code ?? 1000,
              reason: reason ?? '',
            } as CloseEvent);
          },
          open() {
            this.readyState = 1;
            this.onopen?.({} as Event);
          },
          receive(m: Record<string, unknown>) {
            this.onmessage?.({ data: JSON.stringify(m) } as MessageEvent);
          },
        };
        rtSockets.push(socket);
        queueMicrotask(() => socket.open());
        return socket as unknown as SpeechSocket;
      },
      realtimeTimers: {
        setTimer: noTimer,
        clearTimer: (() => {}) as typeof clearTimeout,
        setTicker: noTimer as unknown as typeof setInterval,
        clearTicker: (() => {}) as typeof clearInterval,
      },
    });
    const bridgeSocket = new FakeSocket();
    bridgeSocket.sendBinary = () => {};
    voice.attach(bridgeSocket);
    await voice.receive(
      bridgeSocket,
      JSON.stringify({
        type: 'ready',
        protocol: 1,
        version: '0.1.0',
        realtime: true,
      }),
    );
    voice.onGuildCreate([{ user_id: OWNER, channel_id: VOICE } as never]);
    await voice.join(OWNER, TEXT);
    await voice.receive(
      bridgeSocket,
      JSON.stringify({
        type: 'state',
        call: {
          guildId: GUILD,
          channelId: VOICE,
          ownerId: OWNER,
          status: 'ready',
          ownerFrames: 0,
          resubscribes: 0,
          rejoins: 0,
          realtime: true,
        },
      }),
    );
    await Bun.sleep(10);
    expect(rtSockets).toHaveLength(1);
    const first = rtSockets[0]!;
    first.receive({ type: 'session.created' });
    first.receive({ type: 'session.updated' });

    first.receive({ type: 'input_audio_buffer.committed', item_id: 'u1' });
    first.receive({
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: 'u1',
      transcript: 'switch to spuds oxley',
    });
    first.receive({ type: 'response.created' });
    first.receive({
      type: 'response.function_call_arguments.done',
      call_id: 'c1',
      name: 'switch_voice',
      arguments: JSON.stringify({ voice: 'spuds' }),
    });
    first.receive({ type: 'response.done', response: { status: 'completed' } });
    await Bun.sleep(10);

    expect(rtSockets).toHaveLength(2);
    expect(first.readyState).toBe(3);
    expect(bridgeSocket.types()).toContain('stop_playback');
    expect(posted.filter((line) => line.includes('disconnected'))).toEqual([]);

    const second = rtSockets[1]!;
    second.receive({ type: 'session.created' });
    expect(second.sent[0]).toMatchObject({
      type: 'session.update',
      session: {
        audio: { output: { voice: 'NOpBlnGInO9m6vDvFkFC' } },
      },
    });
    expect(
      (second.sent[0] as { session?: { instructions?: string } }).session
        ?.instructions,
    ).toContain('(current voice: Spuds Oxley)');
    second.receive({ type: 'session.updated' });
    expect(second.sent).toContainEqual({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: 'switch to spuds oxley' }],
      },
    });
    expect(second.sent.at(-1)).toEqual({ type: 'response.create' });
    expect(voice.voiceCommand('vector')).toBe('Voice switched to Vector.');
    await Bun.sleep(10);
    expect(rtSockets).toHaveLength(3);
    expect(voice.currentVoiceId()).toBe('NoiYxL9g25M4orC8Q0ls');
  });
});
