import { describe, expect, test } from 'bun:test';
import { type AudioPlayer, VoiceConnectionStatus } from '@discordjs/voice';
import { type FromBridge, PROTOCOL_VERSION } from '@repo/mate-voice-protocol';
import { Bridge, type BridgeDeps, VERSION } from '../src/bridge.ts';
import type { Config } from '../src/config.ts';
import type { EngineConversation } from '../src/engine.ts';
import type { Mouth } from '../src/mouth.ts';
import { NativeSpeech } from '../src/native.ts';
import { Playback } from '../src/playback.ts';
import { RealtimeRelay } from '../src/realtime-relay.ts';
import type { ScribeEars } from '../src/scribe.ts';
import {
  CHANNEL,
  capturingLog,
  FakePlayer,
  fakeConnect,
  GUILD,
  OWNER,
} from './fakes.ts';

const config: Config = {
  mateUrl: 'ws://mate/voice',
  port: 0,
  heartbeatMs: 1_000,
  connectTimeoutMs: 1_000,
  joinTimeoutMs: 1_000,
  rejoinCap: 1,
  resubscribeCap: 1,
  orphanMs: 30,
  speech: null,
};

function setup() {
  const sent: FromBridge[] = [];
  const log = capturingLog();
  const { connect, connections } = fakeConnect();
  const player = new FakePlayer();
  const bridge = new Bridge({
    config,
    link: {
      send: (message) => {
        sent.push(message);
        return true;
      },
    },
    log,
    connect,
    playback: () => new Playback(player as unknown as AudioPlayer),
    joinTone: null,
  });
  return { bridge, sent, log, connections, player };
}

const join = {
  type: 'join',
  guildId: GUILD,
  channelId: CHANNEL,
  ownerId: OWNER,
} as const;

describe('bridge', () => {
  test('announces itself on each link and complains about another protocol', async () => {
    const { bridge, sent, log } = setup();
    bridge.onLinkOpen();
    expect(sent).toEqual([
      { type: 'ready', protocol: PROTOCOL_VERSION, version: VERSION },
    ]);
    await bridge.onMessage({ type: 'hello', protocol: PROTOCOL_VERSION + 1 });
    expect(log.lines.filter((l) => l.level === 'error').length).toBe(1);
    await bridge.onMessage({ type: 'hello', protocol: PROTOCOL_VERSION });
    expect(log.lines.filter((l) => l.level === 'error').length).toBe(1);
  });

  test('runs a call from join to leave, relaying the gateway both ways', async () => {
    const { bridge, sent, connections, player } = setup();
    const joining = bridge.onMessage(join);
    const connection = connections[0];
    if (!connection) throw new Error('no connection');
    expect(bridge.inCall).toBe(true);
    expect(sent[0]).toEqual({
      type: 'gateway',
      payload: { op: 4, d: { guild_id: GUILD, channel_id: CHANNEL } },
    });
    await bridge.onMessage({ type: 'voice_server', data: { guild_id: GUILD } });
    await bridge.onMessage({ type: 'voice_state', data: { guild_id: GUILD } });
    expect(connection.dispatches).toEqual(['state', 'server']);
    connection.go(VoiceConnectionStatus.Ready);
    await joining;
    expect(sent.filter((m) => m.type === 'state').at(-1)).toMatchObject({
      call: { status: 'ready', ownerId: OWNER },
    });
    await bridge.onMessage({ type: 'speak', text: 'on it', final: true });
    await bridge.onMessage({ type: 'announce', text: 'done' });
    expect(bridge.unvoicedChars).toBe(9);
    expect(player.stops).toEqual([]);
    await bridge.onMessage({ type: 'stop_playback' });
    expect(player.stops).toEqual([]);
    await bridge.onMessage({ type: 'leave' });
    expect(bridge.inCall).toBe(false);
    expect(connection.destroyed).toEqual([true]);
    const states = sent.filter((m) => m.type === 'state');
    expect(states.at(-2)).toMatchObject({ call: { status: 'destroyed' } });
    expect(states.at(-1)).toEqual({ type: 'state', call: null });
    expect(sent.filter((m) => m.type === 'stall')).toEqual([]);
  });

  test('a second join replaces the first', async () => {
    const { bridge, connections } = setup();
    void bridge.onMessage(join);
    connections[0]?.go(VoiceConnectionStatus.Ready);
    await Bun.sleep(1);
    void bridge.onMessage(join);
    expect(connections[0]?.destroyed).toEqual([true]);
    expect(connections.length).toBe(2);
    connections[1]?.go(VoiceConnectionStatus.Ready);
    await Bun.sleep(1);
    expect(bridge.inCall).toBe(true);
  });

  test('leaves a call whose mate stays away, and sends state on a relink', async () => {
    const { bridge, sent, connections } = setup();
    void bridge.onMessage(join);
    connections[0]?.go(VoiceConnectionStatus.Ready);
    await Bun.sleep(1);
    bridge.onLinkClose();
    bridge.onLinkOpen();
    expect(sent.at(-1)).toMatchObject({
      type: 'state',
      call: { status: 'ready' },
    });
    expect(connections[0]?.destroyed).toEqual([]);
    bridge.onLinkClose();
    await Bun.sleep(60);
    expect(connections[0]?.destroyed).toEqual([true]);
    expect(bridge.inCall).toBe(false);
  });

  test('opens the ElevenLabs conversation once ready, feeds it the owner, and ends it with the call', async () => {
    const heard: number[] = [];
    const made: { playback: Playback; onEnd(reason: string): void }[] = [];
    let stopped = 0;
    const { connect, connections } = fakeConnect();
    const player = new FakePlayer();
    const bridge = new Bridge({
      config,
      link: { send: () => true },
      log: capturingLog(),
      connect,
      playback: () => new Playback(player as unknown as AudioPlayer),
      joinTone: null,
      engine: (call) => {
        made.push(call);
        return {
          start: async () => {},
          hear: (opus: Buffer) => {
            heard.push(opus.length);
          },
          stop: () => {
            stopped += 1;
            call.onEnd('stopped');
          },
        } as unknown as EngineConversation;
      },
    });
    void bridge.onMessage(join);
    const connection = connections[0];
    if (!connection) throw new Error('no connection');
    expect(made).toHaveLength(0);
    connection.go(VoiceConnectionStatus.Ready);
    await Bun.sleep(1);
    expect(made).toHaveLength(1);
    connection.streams[0]?.write(Buffer.alloc(3));
    await Bun.sleep(1);
    expect(heard).toEqual([3]);
    await bridge.onMessage({ type: 'leave' });
    expect(stopped).toBe(1);
  });

  test('with native speech, voices mate and relays the owner and barge-ins over the link', async () => {
    const said: [string, boolean][] = [];
    const announced: string[] = [];
    const voiceIds: string[] = [];
    let hushes = 0;
    let stopped = 0;
    const sent: FromBridge[] = [];
    type SpeechCall = Parameters<NonNullable<BridgeDeps['speech']>>[0];
    let handlers: SpeechCall | null = null;
    const { connect, connections } = fakeConnect();
    const player = new FakePlayer();
    const bridge = new Bridge({
      config,
      link: {
        send: (message) => {
          sent.push(message);
          return true;
        },
      },
      log: capturingLog(),
      connect,
      playback: () => new Playback(player as unknown as AudioPlayer),
      joinTone: null,
      speech: (call) => {
        handlers = call;
        return {
          start: async () => {},
          hear: () => {},
          say: (text: string, final: boolean) => {
            said.push([text, final]);
          },
          announce: (text: string) => {
            announced.push(text);
          },
          hush: () => {
            hushes += 1;
          },
          setVoiceId: (voiceId: string) => {
            voiceIds.push(voiceId);
          },
          stop: () => {
            stopped += 1;
          },
        } as unknown as NativeSpeech;
      },
    });
    void bridge.onMessage(join);
    connections[0]?.go(VoiceConnectionStatus.Ready);
    await Bun.sleep(1);
    const started = handlers as SpeechCall | null;
    if (!started) throw new Error('speech not started');
    await bridge.onMessage({ type: 'speak', text: 'hello ', final: false });
    await bridge.onMessage({ type: 'speak', text: '', final: true });
    await bridge.onMessage({ type: 'announce', text: 'done' });
    await bridge.onMessage({ type: 'stop_playback' });
    await bridge.onMessage({
      type: 'set_voice',
      voiceId: 'NOpBlnGInO9m6vDvFkFC',
    });
    expect(said).toEqual([
      ['hello ', false],
      ['', true],
    ]);
    expect(announced).toEqual(['done']);
    expect(hushes).toBe(1);
    expect(voiceIds).toEqual(['NOpBlnGInO9m6vDvFkFC']);
    expect(bridge.unvoicedChars).toBe(0);
    started.onTranscript(OWNER, 'hi there', true);
    started.onTranscript('555555555555555555', 'and me', true);
    started.onBargeIn(12);
    expect(sent.filter((m) => m.type === 'transcript')).toEqual([
      { type: 'transcript', speakerId: OWNER, text: 'hi there', final: true },
      {
        type: 'transcript',
        speakerId: '555555555555555555',
        text: 'and me',
        final: true,
      },
    ]);
    expect(sent.filter((m) => m.type === 'barge_in')).toEqual([
      { type: 'barge_in', heardChars: 12 },
    ]);
    await bridge.onMessage({ type: 'leave' });
    expect(stopped).toBe(1);
  });

  test('a normal leave stops native speech without calling the call deaf; ears that end on their own do', async () => {
    const log = capturingLog();
    const { connect, connections } = fakeConnect();
    const player = new FakePlayer();
    const ends: ((reason: string) => void)[] = [];
    const bridge = new Bridge({
      config,
      link: { send: () => true },
      log,
      connect,
      playback: () => new Playback(player as unknown as AudioPlayer),
      joinTone: null,
      speech: (call) =>
        new NativeSpeech({
          ownerId: call.ownerId,
          ears: (_userId, handlers) => {
            ends.push(handlers.onEnd);
            return {
              start: async () => {},
              hear: () => {},
              stop: () => handlers.onEnd('stopped'),
            } as unknown as ScribeEars;
          },
          mouth: { stop: () => {} } as unknown as Mouth,
          log,
          onTranscript: call.onTranscript,
          onBargeIn: call.onBargeIn,
          onDeaf: call.onDeaf,
        }),
    });
    const deaf = () =>
      log.lines.filter((l) => l.msg === 'speech: the call went deaf');
    void bridge.onMessage(join);
    connections[0]?.go(VoiceConnectionStatus.Ready);
    await Bun.sleep(1);
    await bridge.onMessage({ type: 'leave' });
    expect(deaf()).toEqual([]);
    expect(log.lines.filter((l) => l.msg === 'speech: stopped')).toHaveLength(
      1,
    );
    void bridge.onMessage(join);
    connections[1]?.go(VoiceConnectionStatus.Ready);
    await Bun.sleep(1);
    ends[1]?.('redial_cap');
    expect(deaf()).toEqual([
      {
        level: 'warn',
        msg: 'speech: the call went deaf',
        reason: 'redial_cap',
      },
    ]);
    bridge.stop();
    expect(deaf()).toHaveLength(1);
  });

  test('relays who is transmitting as speaking frames', async () => {
    const { bridge, sent, connections } = setup();
    void bridge.onMessage(join);
    const connection = connections[0];
    if (!connection) throw new Error('no connection');
    connection.go(VoiceConnectionStatus.Ready);
    connection.speaking.emit('start', '555555555555555555');
    connection.speaking.emit('end', '555555555555555555');
    expect(sent.filter((m) => m.type === 'speaking')).toEqual([
      { type: 'speaking', userId: '555555555555555555', speaking: true },
      { type: 'speaking', userId: '555555555555555555', speaking: false },
    ]);
  });

  test('stop ends the call without a stall', async () => {
    const { bridge, sent, connections } = setup();
    void bridge.onMessage(join);
    connections[0]?.go(VoiceConnectionStatus.Ready);
    await Bun.sleep(1);
    bridge.stop();
    expect(connections[0]?.destroyed).toEqual([true]);
    expect(sent.filter((m) => m.type === 'stall')).toEqual([]);
  });

  test('advertises realtime capability and uses RealtimeRelay when mate joins in realtime mode', async () => {
    const sent: FromBridge[] = [];
    const binary: Buffer[] = [];
    const { connect, connections } = fakeConnect();
    const player = new FakePlayer();
    let nativeCalls = 0;
    const bridge = new Bridge({
      config,
      link: {
        send: (message) => {
          sent.push(message);
          return true;
        },
        sendBinary: (pcm) => {
          binary.push(Buffer.from(pcm));
          return true;
        },
      },
      log: capturingLog(),
      connect,
      playback: () => new Playback(player as unknown as AudioPlayer),
      joinTone: null,
      speech: () => {
        nativeCalls += 1;
        throw new Error('should not start native speech in realtime mode');
      },
      realtime: ({ playback, ownerId, onAudio }) =>
        new RealtimeRelay({
          ownerId,
          decoder: () => ({
            decode: () => Buffer.alloc(16, 1),
            delete: () => {},
          }),
          playback,
          log: capturingLog(),
          onAudio,
        }),
    });

    bridge.onLinkOpen();
    expect(sent[0]).toEqual({
      type: 'ready',
      protocol: PROTOCOL_VERSION,
      version: VERSION,
      realtime: true,
    });

    void bridge.onMessage({ ...join, realtime: true });
    const connection = connections[0]!;
    connection.go(VoiceConnectionStatus.Ready);
    await Bun.sleep(1);

    connection.streams[0]?.write(Buffer.from([1, 2]));
    await Bun.sleep(30);
    expect(binary).toHaveLength(1);
    expect(nativeCalls).toBe(0);

    bridge.onBinary(Buffer.alloc(48, 2));
    await bridge.onMessage({ type: 'audio_end' });
    await bridge.onMessage({ type: 'stop_playback' });
    await bridge.onMessage({ type: 'leave' });
    expect(bridge.inCall).toBe(false);
  });
});
