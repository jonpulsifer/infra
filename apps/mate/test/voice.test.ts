import { describe, expect, test } from 'bun:test';
import type { GatewaySendPayload } from 'discord-api-types/v10';
import {
  CLOSE_PROTOCOL,
  CLOSE_QUIET,
  CLOSE_REPLACED,
  CLOSE_RESTARTING,
  HEARTBEAT_MS,
  type LinkSocket,
  QUIET_BEATS,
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
      recall: null,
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
        adopt: (ref) => adopted.push(ref.id),
      },
      recall: null,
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
      ['t1', 'mate: hi'],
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
        adopt: (ref) => adopted.push(ref.id),
      },
      recall: null,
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
      [TEXT, 'mate: hi'],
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
      recall: null,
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
    expect(asked).toEqual([FRIEND]);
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
});
