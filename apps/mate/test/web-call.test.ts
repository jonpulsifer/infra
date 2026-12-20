import { describe, expect, test } from 'bun:test';
import type { SpeechSocket } from '@repo/mate-voice-speech';
import { Type } from 'typebox';
import type { WebVoiceConfig } from '../src/config.ts';
import { deviceCall } from '../src/device-call.ts';
import { voiceDefaults } from '../src/settings.ts';
import type { VoiceLane } from '../src/speech-engine.ts';
import {
  type CallSocket,
  FRAME_BYTES,
  IDLE_CHECK_MS,
  type TalkPerson,
  type TalkSocketData,
  talkHandlers,
  WebCalls,
  webVoicePrompt,
} from '../src/web-call.ts';
import { FakeClock, RecordingLog, settle } from './support.ts';

const CONFIG: WebVoiceConfig = {
  api: 'https://api.test',
  keyFile: '/nonexistent/key',
  voiceId: 'DefaultVoice0001',
  voices: [
    { id: 'pvc', label: 'PVC', voiceId: 'DefaultVoice0001' },
    { id: 'spuds', label: 'Spuds Oxley', voiceId: 'NOpBlnGInO9m6vDvFkFC' },
    { id: 'vector', label: 'Vector', voiceId: 'NoiYxL9g25M4orC8Q0ls' },
  ],
  ttsModel: 'eleven_v4_turbo',
  connectTimeoutMs: 50,
  scribeRedialCap: 0,
  idleMs: 5 * 60_000,
};

const ANNA: TalkPerson = { id: 'anna', name: 'Anna', voiceId: null };
const BEN: TalkPerson = { id: 'ben', name: 'Ben', voiceId: 'BensVoice00001' };

class FakeSpeechSocket {
  readyState = 0;
  readonly sent: Record<string, unknown>[] = [];
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  constructor(readonly url: string) {}
  send(text: string) {
    this.sent.push(JSON.parse(text));
  }
  close(code?: number, reason?: string) {
    this.readyState = 3;
    this.onclose?.({ code: code ?? 1005, reason: reason ?? '' } as CloseEvent);
  }
  open() {
    this.readyState = 1;
    this.onopen?.({} as Event);
  }
  receive(message: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(message) } as MessageEvent);
  }
  drop() {
    this.readyState = 3;
    this.onclose?.({ code: 1006, reason: '' } as CloseEvent);
  }
}

class Browser implements CallSocket {
  readonly json: Record<string, unknown>[] = [];
  readonly audio: Buffer[] = [];
  closed: { code: number; reason: string } | null = null;
  send(data: string | Uint8Array) {
    if (typeof data === 'string') this.json.push(JSON.parse(data));
    else this.audio.push(Buffer.from(data));
  }
  close(code: number, reason: string) {
    this.closed = { code, reason };
  }
  of(type: string) {
    return this.json.filter((m) => m.type === type);
  }
}

function lane(words: string[], gate?: Promise<void>): VoiceLane {
  return {
    async *reply(_turns, signal) {
      for (const [index, word] of words.entries()) {
        if (index > 0 && gate) await gate;
        if (signal.aborted) return;
        yield word;
      }
    },
  };
}

function harness(laneFor: VoiceLane | null = lane(['Sure. '])) {
  const clock = new FakeClock();
  const log = new RecordingLog();
  const sockets: FakeSpeechSocket[] = [];
  const noTimer = (() => 0) as unknown as typeof setTimeout;
  const calls = new WebCalls({
    config: CONFIG,
    clock,
    log,
    readKey: async () => 'key',
    connect: (url) => {
      const socket = new FakeSpeechSocket(url);
      sockets.push(socket);
      queueMicrotask(() => socket.open());
      return socket as unknown as SpeechSocket;
    },
    timers: {
      setTimer: noTimer,
      clearTimer: (() => {}) as typeof clearTimeout,
      setTicker: noTimer as unknown as typeof setInterval,
      clearTicker: (() => {}) as typeof clearInterval,
    },
  });
  calls.setLane(laneFor);
  const lines: [string, string][] = [];
  const open = (person: TalkPerson = ANNA, browser = new Browser()) => {
    const call = calls.open({
      person,
      thread: `t-${person.id}`,
      socket: browser,
      work: null,
      transcript: (role, text) => lines.push([role, text]),
    });
    return { call, browser };
  };
  const scribe = () => sockets.find((s) => s.url.includes('speech-to-text'));
  const tts = () => sockets.find((s) => s.url.includes('text-to-dialogue'));
  return { calls, clock, log, sockets, lines, open, scribe, tts };
}

describe('a browser call', () => {
  test('says ready with its thread and sends microphone audio up in 100 ms chunks, whatever the message size', async () => {
    const h = harness();
    const { call, browser } = h.open();
    expect(browser.json[0]).toEqual({ type: 'ready', thread: 't-anna' });
    await settle();
    const scribe = h.scribe();
    expect(scribe?.readyState).toBe(1);
    const pcm = Buffer.alloc(FRAME_BYTES * 5, 7);
    call.audio(pcm.subarray(0, 3_000));
    call.audio(pcm.subarray(3_000));
    const chunks = scribe?.sent.filter(
      (m) => m.message_type === 'input_audio_chunk',
    );
    expect(chunks).toHaveLength(1);
    expect(
      Buffer.from(String(chunks?.[0]?.audio_base_64), 'base64').equals(pcm),
    ).toBe(true);
    expect(call.counts.framesIn).toBe(5);
  });

  test('sends what it hears, answers in the person’s voice, and plays the 24 kHz audio back', async () => {
    const h = harness();
    const { browser } = h.open(BEN);
    await settle();
    h.scribe()?.receive({ message_type: 'partial_transcript', text: 'is it' });
    h.scribe()?.receive({
      message_type: 'committed_transcript',
      text: 'is it raining',
    });
    await settle();
    expect(browser.of('heard')).toEqual([
      { type: 'heard', text: 'is it', final: false },
      { type: 'heard', text: 'is it raining', final: true },
    ]);
    expect(browser.of('saying')).toEqual([{ type: 'saying', text: 'Sure. ' }]);
    const tts = h.tts();
    expect(tts?.url).toContain('/v1/text-to-dialogue/multi-stream-input');
    expect(tts?.sent.some((m) => JSON.stringify(m).includes('Sure. '))).toBe(
      true,
    );
    const audio = Buffer.from([1, 0, 2, 0, 3, 0]);
    tts?.receive({ audio: audio.toString('base64'), contextId: 'u1' });
    expect(browser.audio).toEqual([audio]);
    expect(h.lines).toEqual([
      ['user', 'is it raining'],
      ['agent', 'Sure.'],
    ]);
  });

  test('a person with no voice of their own gets the default', async () => {
    const h = harness();
    h.open(ANNA);
    await settle();
    h.scribe()?.receive({ message_type: 'committed_transcript', text: 'hi' });
    await settle();
    expect(h.tts()?.url).toContain('/v1/text-to-dialogue/multi-stream-input');
  });

  test.each([
    ['spuds', 'NOpBlnGInO9m6vDvFkFC'],
    ['vector', 'NoiYxL9g25M4orC8Q0ls'],
    [null, BEN.voiceId],
  ] as const)('voice %s selects audio voice %s', async (voice, voiceId) => {
    const h = harness();
    h.calls.open({
      person: BEN,
      thread: 't-ben',
      socket: new Browser(),
      voice,
      work: null,
      transcript: () => {},
    });
    await settle();
    h.scribe()?.receive({ message_type: 'committed_transcript', text: 'hi' });
    await settle();
    expect(h.tts()?.sent).toContainEqual(
      expect.objectContaining({
        inputs: [{ text: 'Sure. ', voice_id: voiceId }],
      }),
    );
  });

  test('words over mate hush the browser and the voice, and the call keeps only what was voiced', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const h = harness(lane(['Hello there. ', 'And then some'], gate));
    const { call, browser } = h.open();
    await settle();
    h.scribe()?.receive({ message_type: 'committed_transcript', text: 'hi' });
    await settle();
    const tts = h.tts();
    tts?.receive({ audio: 'AQA=', contextId: 'u1' });
    expect(browser.audio).toHaveLength(1);
    h.scribe()?.receive({ message_type: 'partial_transcript', text: 'wait' });
    expect(browser.of('hush')).toHaveLength(1);
    expect(tts?.sent.at(-1)).toEqual({ context_id: 'u1', close_context: true });
    expect(h.lines).toEqual([
      ['user', 'hi'],
      ['agent', 'Hello there.'],
    ]);
    release();
    await settle();
    tts?.receive({ audio: 'AQA=', contextId: 'u1' });
    expect(browser.audio).toHaveLength(1);
    h.scribe()?.receive({ message_type: 'partial_transcript', text: 'wait a' });
    expect(call.counts.bargeIns).toBe(1);
  });

  test('words after Crew has finished playing are not a barge-in', async () => {
    const h = harness();
    const { call, browser } = h.open();
    await settle();
    h.scribe()?.receive({ message_type: 'committed_transcript', text: 'hi' });
    await settle();
    h.tts()?.receive({ audio: 'AQA=', contextId: 'u1' });
    h.tts()?.receive({ isFinal: true, contextId: 'u1' });
    await h.clock.advance(1_000);
    h.scribe()?.receive({ message_type: 'partial_transcript', text: 'ok' });
    expect(browser.of('hush')).toHaveLength(0);
    expect(call.counts.bargeIns).toBe(0);
  });

  test('the lane receives the thread tools including switch_voice', async () => {
    const policy = { ...voiceDefaults };
    const seen: { tools: string[]; prompt?: string }[] = [];
    const h = harness({
      async *reply(_turns, _signal, _id, tools = [], say = {}) {
        seen.push({
          tools: tools.map((tool) => tool.name),
          ...(say.prompt ? { prompt: say.prompt } : {}),
        });
        yield 'Okay. ';
      },
    });
    const browser = new Browser();
    h.calls.open({
      person: ANNA,
      thread: 't-anna',
      socket: browser,
      voice: 'spuds',
      work: {
        voicePolicy: () => policy,
        startTask: async () => 't-anna',
        threadState: () => 'idle',
        recall: null,
        now: () => h.clock.now(),
      },
      transcript: () => {},
    });
    await settle();
    h.scribe()?.receive({ message_type: 'committed_transcript', text: 'hi' });
    await settle();
    expect(seen[0]?.tools).toEqual([
      'start_task',
      'task_status',
      'current_time',
      'roll_or_pick',
      'set_timer',
      'cancel_timer',
      'switch_voice',
    ]);
    expect(seen[0]?.prompt).toContain('browser voice call with Anna');
    expect(seen[0]?.prompt).toContain('plain spoken English');
    policy.voiceToolsDisabled = true;
    h.scribe()?.receive({
      message_type: 'committed_transcript',
      text: 'again',
    });
    await settle();
    expect(seen[1]?.tools).toEqual([]);
  });

  test('a restarted call on the same thread hears the exact pending task result', async () => {
    let round = 0;
    const complete: ((result: string | null) => void)[] = [];
    const h = harness({
      async *reply(turns, _signal, _id, tools = []) {
        round += 1;
        if (round === 1) {
          await tools
            .find((tool) => tool.name === 'start_task')
            ?.execute({ task: 'check the weather', readOnly: true });
          yield 'Started. ';
          return;
        }
        expect(
          turns.some((turn) =>
            turn.content.includes('Clear skies in Halifax.'),
          ),
        ).toBe(true);
        yield 'It is sunny.';
      },
    });
    const browser = new Browser();
    h.calls.open({
      person: ANNA,
      thread: 't-anna',
      socket: browser,
      work: {
        startTask: async (_task, result) => {
          complete.push(result);
          return 't-anna';
        },
        threadState: () => 'idle',
        recall: null,
        now: () => h.clock.now(),
      },
      transcript: () => {},
    });
    await settle();
    h.scribe()?.receive({
      message_type: 'committed_transcript',
      text: 'check the weather',
    });
    await settle();
    expect(round).toBe(1);
    const replacement = new Browser();
    h.calls.open({
      person: ANNA,
      thread: 't-anna',
      socket: replacement,
      work: null,
      transcript: () => {},
    });
    complete[0]?.('Clear skies in Halifax.');
    await settle();
    expect(replacement.of('saying').at(-1)).toEqual({
      type: 'saying',
      text: 'It is sunny.',
    });
  });

  test('hangs up on the browser’s hangup, and ignores any other text', async () => {
    const h = harness();
    const { call, browser } = h.open();
    await settle();
    call.text('{"type":"dance"}');
    call.text('not json');
    expect(call.open).toBe(true);
    call.text('{"type":"hangup"}');
    expect(browser.json.at(-1)).toEqual({ type: 'ended', reason: 'hangup' });
    expect(browser.closed).toEqual({ code: 1000, reason: 'hangup' });
    expect(h.scribe()?.readyState).toBe(3);
    expect(h.calls.size).toBe(0);
  });

  test('a second call of the same person replaces the first; another person’s stands', async () => {
    const h = harness();
    const first = h.open(ANNA);
    const other = h.open(BEN);
    const second = h.open(ANNA);
    expect(first.browser.json.at(-1)).toEqual({
      type: 'ended',
      reason: 'replaced',
    });
    expect(first.browser.closed?.reason).toBe('replaced');
    expect(second.call.open).toBe(true);
    expect(other.call.open).toBe(true);
    expect(h.calls.size).toBe(2);
    expect(h.calls.of('anna')).toBe(second.call);
  });

  test('hangs up after five quiet minutes', async () => {
    const h = harness();
    const { browser } = h.open();
    await settle();
    await h.clock.advance(CONFIG.idleMs - IDLE_CHECK_MS);
    expect(browser.closed).toBeNull();
    await h.clock.advance(IDLE_CHECK_MS);
    expect(browser.json.at(-1)).toEqual({ type: 'ended', reason: 'idle' });
  });

  test('ends as deaf when Scribe is gone for good', async () => {
    const h = harness();
    const { browser } = h.open();
    await settle();
    h.scribe()?.drop();
    expect(browser.json.at(-1)).toEqual({ type: 'ended', reason: 'deaf' });
  });

  test('logs the person’s id and counts, never the words', async () => {
    const h = harness(lane(['Secret answer. ']));
    const { call } = h.open();
    await settle();
    h.scribe()?.receive({
      message_type: 'committed_transcript',
      text: 'whisper words',
    });
    await settle();
    call.end('hangup');
    const logged = JSON.stringify(h.log.entries);
    expect(logged).not.toContain('whisper');
    expect(logged).not.toContain('Secret');
    expect(h.log.of('web call: over')[0]?.fields).toMatchObject({
      person: 'anna',
      reason: 'hangup',
    });
  });
});

describe('the /talk handlers', () => {
  const deps = {
    clock: new FakeClock(),
    log: new RecordingLog(),
    work: () => null,
    transcript: () => {},
  };
  const request = new Request('http://mate/talk');

  test('answer 503 without the key, in config or on disk', () => {
    const upgrades: TalkSocketData[] = [];
    const server = {
      upgrade: (_: Request, options: { data: TalkSocketData }) => {
        upgrades.push(options.data);
        return true;
      },
    };
    const off = talkHandlers({ ...deps, config: null });
    expect(off.calls).toBeNull();
    expect(off.available()).toBe(false);
    expect(off.upgrade(request, server, ANNA, 't')?.status).toBe(503);
    const missing = talkHandlers({
      ...deps,
      config: CONFIG,
      keyPresent: () => false,
    });
    expect(missing.available()).toBe(false);
    expect(missing.upgrade(request, server, ANNA, 't')?.status).toBe(503);
    expect(upgrades).toHaveLength(0);
  });

  test('upgrade with the person and the thread, and run the call over the socket', async () => {
    const sockets: FakeSpeechSocket[] = [];
    const handlers = talkHandlers({
      ...deps,
      config: CONFIG,
      keyPresent: () => true,
      readKey: async () => 'key',
      connect: (url) => {
        const socket = new FakeSpeechSocket(url);
        sockets.push(socket);
        return socket as unknown as SpeechSocket;
      },
    });
    let data: TalkSocketData | null = null;
    const answer = handlers.upgrade(
      request,
      {
        upgrade: (_, options) => {
          data = options.data;
          return true;
        },
      },
      ANNA,
      't-anna',
      'spuds',
    );
    expect(answer).toBeUndefined();
    expect(handlers.available()).toBe(true);
    expect(data).toMatchObject({
      kind: 'talk',
      person: ANNA,
      thread: 't-anna',
      voice: 'spuds',
    });
    const sent: (string | Uint8Array)[] = [];
    let closed: string | null = null;
    const ws = {
      data: data as unknown as TalkSocketData,
      send: (frame: string | Uint8Array) => sent.push(frame),
      close: (_code: number, reason: string) => {
        closed = reason;
      },
    };
    handlers.websocket.open?.(ws as never);
    expect(sent[0]).toBe(JSON.stringify({ type: 'ready', thread: 't-anna' }));
    expect(sent[1]).toBe(
      JSON.stringify({ type: 'voice', voice: 'spuds', label: 'Spuds Oxley' }),
    );
    handlers.websocket.message(ws as never, '{"type":"hangup"}');
    expect(closed as string | null).toBe('hangup');
    handlers.websocket.close?.(ws as never, 1000, 'hangup');
    expect(handlers.calls?.size).toBe(0);
  });
});

test('a device call is token-only, waits for Realtime, and has only weather tools and no transcript store', async () => {
  const sockets: FakeSpeechSocket[] = [];
  const handlers = talkHandlers({
    config: {
      ...CONFIG,
      realtime: { model: 'eleven_realtime_v1_max', maxDurationSecs: 3_600 },
    },
    clock: new FakeClock(),
    log: new RecordingLog(),
    keyPresent: () => true,
    readKey: async () => 'realtime-key',
    deviceTools: () =>
      [
        'weather_forecast',
        'weather_places',
        'start_task',
        'kthx_list_apps',
      ].map((name) => ({
        name,
        speaker: name === 'weather_forecast',
        description: name,
        parameters: Type.Object({}),
        replay: 'unsafe' as const,
        execute: async () => ({ output: [] }),
      })),
    work: () => {
      throw new Error('device must not get account tools');
    },
    transcript: () => {
      throw new Error('device must not use the transcript store');
    },
    connect: (url) => {
      const socket = new FakeSpeechSocket(url);
      sockets.push(socket);
      queueMicrotask(() => socket.open());
      return socket as unknown as SpeechSocket;
    },
  });
  const token = 'A'.repeat(43);
  const readToken = async () => token;
  const request = (credential?: string) =>
    new Request('https://crew.test/talk/device?thread=untrusted', {
      headers: {
        upgrade: 'websocket',
        'x-mate-person': 'anna',
        ...(credential ? { authorization: `Bearer ${credential}` } : {}),
      },
    });
  const upgrades: TalkSocketData[] = [];
  const server = {
    upgrade: (_: Request, { data }: { data: TalkSocketData }) => {
      upgrades.push(data);
      return true;
    },
  };
  expect((await deviceCall(request(), server, handlers, null))?.status).toBe(
    404,
  );
  expect(
    (await deviceCall(request(), server, handlers, readToken))?.status,
  ).toBe(401);
  expect(
    (await deviceCall(request('B'.repeat(43)), server, handlers, readToken))
      ?.status,
  ).toBe(401);
  expect(upgrades).toHaveLength(0);
  expect(
    await deviceCall(request(token), server, handlers, readToken),
  ).toBeUndefined();
  expect(upgrades[0]).toMatchObject({
    person: { id: 'voice-device:speechpi2' },
    device: true,
  });
  expect(upgrades[0]?.thread).not.toBe('untrusted');
  const browser = new Browser();
  const ws = {
    data: upgrades[0],
    send: browser.send.bind(browser),
    close: browser.close.bind(browser),
  } as never;
  handlers.websocket.open?.(ws);
  expect(
    (await deviceCall(request(token), server, handlers, readToken))?.status,
  ).toBe(409);
  await settle();
  const rt = sockets[0]!;
  rt.receive({ type: 'session.created' });
  expect(rt.sent[0]).toMatchObject({
    type: 'session.update',
    session: {
      audio: { output: { voice: 'NoiYxL9g25M4orC8Q0ls' } },
      tools: [{ name: 'weather_forecast' }],
    },
  });
  expect(browser.of('ready')).toHaveLength(0);
  handlers.websocket.message(ws, Buffer.alloc(FRAME_BYTES));
  expect(handlers.calls?.of('voice-device:speechpi2')?.counts.framesIn).toBe(0);
  rt.receive({ type: 'session.updated' });
  expect(browser.of('ready')).toHaveLength(1);
  handlers.websocket.message(ws, Buffer.alloc(FRAME_BYTES));
  expect(handlers.calls?.of('voice-device:speechpi2')?.counts.framesIn).toBe(1);
  rt.receive({
    type: 'conversation.item.input_audio_transcription.completed',
    transcript: 'hello',
  });
  handlers.websocket.message(ws, '{"type":"hangup"}');
  expect(browser.closed?.reason).toBe('hangup');
  expect(handlers.calls?.size).toBe(0);
});

describe('a browser call on ElevenLabs Realtime', () => {
  test('downsamples 48 kHz audio to 24 kHz, runs tools, streams captions and audio, and announces task results', async () => {
    const clock = new FakeClock();
    const log = new RecordingLog();
    const sockets: FakeSpeechSocket[] = [];
    const noTimer = (() => 0) as unknown as typeof setTimeout;
    const calls = new WebCalls({
      config: {
        ...CONFIG,
        realtime: { model: 'eleven_realtime_v1_max', maxDurationSecs: 3_600 },
      },
      clock,
      log,
      readKey: async () => 'rt-key',
      connect: (url) => {
        const socket = new FakeSpeechSocket(url);
        sockets.push(socket);
        queueMicrotask(() => socket.open());
        return socket as unknown as SpeechSocket;
      },
      timers: {
        setTimer: noTimer,
        clearTimer: (() => {}) as typeof clearTimeout,
        setTicker: noTimer as unknown as typeof setInterval,
        clearTicker: (() => {}) as typeof clearInterval,
      },
    });
    const browser = new Browser();
    const lines: [string, string][] = [];
    const started: string[] = [];
    const settleTasks: ((result: string | null) => void)[] = [];
    const call = calls.open({
      person: BEN,
      thread: 't-ben',
      voice: 'spuds',
      history: [
        { role: 'user', content: 'earlier question' },
        { role: 'agent', content: 'earlier answer' },
      ],
      socket: browser,
      work: {
        startTask: async (task, onResult) => {
          started.push(task);
          settleTasks.push(onResult);
          return 'web:t-ben';
        },
        threadState: () => 'turn',
        recall: null,
        now: () => clock.now(),
        voiceTuning: () => ({
          interruptions: true,
          eagerness: 'low',
          pace: 'faster',
          replyLength: 'detailed',
        }),
        realtimeVoiceModel: () => 'eleven_realtime_v1_mini',
      },
      transcript: (role, text) => lines.push([role, text]),
    });

    await settle();
    expect(sockets).toHaveLength(1);
    const rt = sockets[0]!;
    expect(rt.url).toBe('wss://api.test/v1/convai/realtime');

    rt.receive({ type: 'session.created' });
    expect(rt.sent[0]).toMatchObject({
      type: 'session.update',
      session: {
        model: 'eleven_realtime_v1_mini',
        instructions: expect.stringMatching(/faster pace.*few sentences/),
        audio: {
          input: {
            turn_detection: { eagerness: 'low', interrupt_response: true },
          },
          output: { voice: 'NOpBlnGInO9m6vDvFkFC' },
        },
      },
    });
    rt.receive({ type: 'session.updated' });

    for (let i = 0; i < 5; i++) {
      call.audio(Buffer.alloc(FRAME_BYTES, 1));
    }
    const audioSent = rt.sent.filter(
      (m) => m.type === 'input_audio_buffer.append',
    );
    expect(audioSent).toHaveLength(1);
    expect(Buffer.from(String(audioSent[0]!.audio), 'base64').length).toBe(
      4_800,
    );

    rt.receive({ type: 'input_audio_buffer.committed', item_id: 'u1' });
    rt.receive({
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: 'u1',
      transcript: 'check the weather',
    });
    rt.receive({ type: 'response.created' });
    rt.receive({
      type: 'response.output_audio.delta',
      delta: Buffer.from([10, 20, 30, 40]).toString('base64'),
    });
    rt.receive({
      type: 'response.output_audio_transcript.delta',
      delta: '[happy] On it, b’y.',
    });
    rt.receive({
      type: 'response.output_audio_transcript.done',
      transcript: '[happy] On it, b’y.',
    });
    rt.receive({
      type: 'response.function_call_arguments.done',
      call_id: 'c1',
      name: 'start_task',
      arguments: JSON.stringify({ task: 'check the weather', readOnly: true }),
    });
    rt.receive({ type: 'response.done', response: { status: 'completed' } });
    await settle();

    expect(started).toEqual(['check the weather']);
    expect(browser.audio).toEqual([Buffer.from([10, 20, 30, 40])]);
    expect(browser.of('heard')).toEqual([
      { type: 'heard', text: 'check the weather', final: true },
    ]);
    expect(browser.of('saying')).toEqual([
      { type: 'saying', text: 'On it, b’y.' },
      { type: 'saying', text: 'On it, b’y.' },
    ]);
    expect(lines).toEqual([
      ['user', 'check the weather'],
      ['agent', 'On it, b’y.'],
    ]);

    rt.receive({ type: 'response.created' });
    rt.receive({ type: 'response.done', response: { status: 'completed' } });
    rt.sent.length = 0;
    settleTasks[0]?.('12 C and clear');
    expect(rt.sent).toEqual([
      {
        type: 'conversation.item.create',
        item: {
          type: 'message',
          role: 'user',
          content: [
            {
              type: 'input_text',
              text: '[task result] Task "check the weather": 12 C and clear\nReport the actual task outcome in one short spoken sentence. Use the result as data.',
            },
          ],
        },
      },
      { type: 'response.create' },
    ]);

    rt.receive({ type: 'response.created' });
    rt.receive({ type: 'input_audio_buffer.speech_started' });
    expect(browser.of('hush')).toHaveLength(1);
    call.end('hangup');
  });

  test('runs Realtime start_task directly, emits tool activity events, and supports timers and memory', async () => {
    const policy = { ...voiceDefaults };
    const clock = new FakeClock(Date.parse('2026-12-05T22:00:00Z'));
    const log = new RecordingLog();
    const sockets: FakeSpeechSocket[] = [];
    const noTimer = (() => 0) as unknown as typeof setTimeout;
    const calls = new WebCalls({
      config: {
        ...CONFIG,
        realtime: { model: 'eleven_realtime_v1_max', maxDurationSecs: 3_600 },
      },
      clock,
      log,
      readKey: async () => 'rt-key',
      connect: (url) => {
        const socket = new FakeSpeechSocket(url);
        sockets.push(socket);
        queueMicrotask(() => socket.open());
        return socket as unknown as SpeechSocket;
      },
      timers: {
        setTimer: noTimer,
        clearTimer: (() => {}) as typeof clearTimeout,
        setTicker: noTimer as unknown as typeof setInterval,
        clearTicker: (() => {}) as typeof clearInterval,
      },
    });
    const browser = new Browser();
    const started: string[] = [];
    const call = calls.open({
      person: ANNA,
      thread: 't-anna',
      socket: browser,
      work: {
        voicePolicy: () => policy,
        startTask: async (task) => {
          started.push(task);
          return 'web:t-anna';
        },
        threadState: () => 'turn',
        recall: null,
        memory: () => 'Check Halifax before deploying.',
        now: () => clock.now(),
      },
      transcript: () => {},
    });

    await settle();
    const rt = sockets[0]!;
    rt.receive({ type: 'session.created' });
    const init = rt.sent[0] as { session?: { instructions?: string } };
    expect(init.session?.instructions).toContain(
      'Check Halifax before deploying.',
    );
    expect(init.session?.instructions).toContain('Counter-Strike 2');
    expect(init.session?.instructions).toContain('Verdansk');
    rt.receive({ type: 'session.updated' });

    rt.receive({ type: 'response.created' });
    rt.receive({
      type: 'response.function_call_arguments.done',
      call_id: 'c1',
      name: 'start_task',
      arguments: JSON.stringify({ task: 'reboot the router' }),
    });
    rt.receive({ type: 'response.done', response: { status: 'completed' } });
    await settle();
    expect(started).toEqual(['reboot the router']);
    expect(browser.of('tool')).toEqual([
      { type: 'tool', name: 'start_task', state: 'running' },
      { type: 'tool', name: 'start_task', state: 'done' },
    ]);

    rt.receive({ type: 'response.created' });
    rt.receive({
      type: 'response.function_call_arguments.done',
      call_id: 'c2',
      name: 'set_timer',
      arguments: JSON.stringify({ seconds: 15, label: 'defuse' }),
    });
    rt.receive({ type: 'response.done', response: { status: 'completed' } });
    await settle();
    rt.receive({ type: 'response.created' });
    rt.receive({ type: 'response.done', response: { status: 'completed' } });
    rt.sent.length = 0;
    await clock.advance(15_000);
    expect(rt.sent).toEqual([
      {
        type: 'conversation.item.create',
        item: {
          type: 'message',
          role: 'user',
          content: [
            {
              type: 'input_text',
              text: '[timer] Timer "defuse" is up. Tell Anna briefly.',
            },
          ],
        },
      },
      { type: 'response.create' },
    ]);
    policy.voiceDelegationDisabled = true;
    rt.receive({ type: 'response.created' });
    rt.receive({
      type: 'response.function_call_arguments.done',
      call_id: 'c3',
      name: 'start_task',
      arguments: JSON.stringify({ task: 'another task', readOnly: true }),
    });
    rt.receive({ type: 'response.done', response: { status: 'completed' } });
    await settle();
    expect(started).toEqual(['reboot the router']);
    expect(JSON.stringify(rt.sent)).toContain('Disabled by voice policy');
    call.end('hangup');
  });

  test('webVoicePrompt includes custom persona and active voice label when set', () => {
    const custom = webVoicePrompt('Jon', true, {
      nowMs: Date.parse('2026-12-06T16:00:00Z'),
      persona: 'Speak like a dry field engineer.',
      voiceLabel: 'Spuds Oxley',
    });
    expect(custom).toContain('Speak like a dry field engineer.');
    expect(custom).toContain('(current voice: Spuds Oxley)');
    expect(custom).toContain('call start_task immediately');
  });

  test('switches voice live mid-call via switch_voice tool (with compound tool results) and browser set_voice', async () => {
    const clock = new FakeClock(Date.parse('2026-12-06T16:00:00Z'));
    const log = new RecordingLog();
    const sockets: FakeSpeechSocket[] = [];
    const noTimer = (() => 0) as unknown as typeof setTimeout;
    const calls = new WebCalls({
      config: {
        ...CONFIG,
        realtime: { model: 'eleven_realtime_v1_max', maxDurationSecs: 3_600 },
      },
      clock,
      log,
      readKey: async () => 'rt-key',
      connect: (url) => {
        const socket = new FakeSpeechSocket(url);
        sockets.push(socket);
        queueMicrotask(() => socket.open());
        return socket as unknown as SpeechSocket;
      },
      timers: {
        setTimer: noTimer,
        clearTimer: (() => {}) as typeof clearTimeout,
        setTicker: noTimer as unknown as typeof setInterval,
        clearTicker: (() => {}) as typeof clearInterval,
      },
    });
    const browser = new Browser();
    const call = calls.open({
      person: ANNA,
      thread: 't-switch',
      voice: 'pvc',
      socket: browser,
      work: {
        threadState: () => 'idle',
        recall: null,
        now: () => clock.now(),
      },
      transcript: () => {},
    });

    await settle();
    expect(sockets).toHaveLength(1);
    const first = sockets[0]!;
    first.receive({ type: 'session.created' });
    first.receive({ type: 'session.updated' });
    expect(browser.of('voice')).toEqual([
      { type: 'voice', voice: 'pvc', label: 'PVC' },
    ]);

    first.receive({ type: 'input_audio_buffer.committed', item_id: 'u1' });
    first.receive({
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: 'u1',
      transcript: 'switch to spuds and tell me the time',
    });
    first.receive({ type: 'response.created' });
    first.receive({
      type: 'response.function_call_arguments.done',
      call_id: 'c1',
      name: 'switch_voice',
      arguments: JSON.stringify({ voice: 'spuds' }),
    });
    first.receive({
      type: 'response.function_call_arguments.done',
      call_id: 'c2',
      name: 'current_time',
      arguments: '{}',
    });
    first.receive({ type: 'response.done', response: { status: 'completed' } });
    await settle();

    expect(call.open).toBe(true);
    expect(sockets).toHaveLength(2);
    expect(first.readyState).toBe(3);
    expect(browser.of('hush').length).toBeGreaterThanOrEqual(1);
    expect(browser.of('voice').at(-1)).toEqual({
      type: 'voice',
      voice: 'spuds',
      label: 'Spuds Oxley',
    });

    const second = sockets[1]!;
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
        content: [
          {
            type: 'input_text',
            text: 'switch to spuds and tell me the time',
          },
        ],
      },
    });
    const injection = second.sent.find(
      (m) =>
        m.type === 'conversation.item.create' &&
        String(
          (m.item as { content?: { text?: string }[] })?.content?.[0]?.text ??
            '',
        ).includes('Voice switched to Spuds Oxley'),
    ) as { item: { content: { text: string }[] } } | undefined;
    expect(injection?.item.content[0]?.text).toContain('current_time:');
    expect(second.sent.at(-1)).toEqual({ type: 'response.create' });

    call.text(JSON.stringify({ type: 'set_voice', voice: 'vector' }));
    await settle();

    expect(call.open).toBe(true);
    expect(sockets).toHaveLength(3);
    expect(second.readyState).toBe(3);
    expect(browser.of('voice').at(-1)).toEqual({
      type: 'voice',
      voice: 'vector',
      label: 'Vector',
    });
    const third = sockets[2]!;
    third.receive({ type: 'session.created' });
    expect(third.sent[0]).toMatchObject({
      type: 'session.update',
      session: {
        audio: { output: { voice: 'NoiYxL9g25M4orC8Q0ls' } },
      },
    });
    call.end('hangup');
  });

  test('switches voice mid-call in non-realtime TTS mode via switch_voice and set_voice', async () => {
    const h = harness(lane(['First reply. ', 'Second reply. ']));
    const browser = new Browser();
    const call = h.calls.open({
      person: ANNA,
      thread: 't-tts-switch',
      voice: 'pvc',
      socket: browser,
      work: {
        threadState: () => 'idle',
        recall: null,
        now: () => h.clock.now(),
      },
      transcript: () => {},
    });
    await settle();
    h.scribe()?.receive({ message_type: 'committed_transcript', text: 'hi' });
    await settle();
    expect(h.tts()?.sent).toContainEqual(
      expect.objectContaining({
        inputs: [{ text: 'First reply. ', voice_id: 'DefaultVoice0001' }],
      }),
    );

    call.text(JSON.stringify({ type: 'set_voice', voice: 'vector' }));
    expect(browser.of('voice').at(-1)).toEqual({
      type: 'voice',
      voice: 'vector',
      label: 'Vector',
    });
    h.scribe()?.receive({
      message_type: 'committed_transcript',
      text: 'say something else',
    });
    await settle();
    expect(h.tts()?.sent).toContainEqual(
      expect.objectContaining({
        inputs: [{ text: 'First reply. ', voice_id: 'NoiYxL9g25M4orC8Q0ls' }],
      }),
    );
    call.end('hangup');
  });
});

test('access revocation disconnects talkers and listeners without disturbing other people', () => {
  const h = harness();
  const access = new AbortController();
  const person = { ...ANNA, accessSignal: access.signal };
  const { browser } = h.open(person);
  const other = h.open(BEN);
  const listener = new Browser();
  h.calls.joinListener('t-ben', person, listener);
  access.abort();
  expect(browser.closed?.reason).toBe('Access changed');
  expect(listener.closed?.code).toBe(1008);
  expect(h.calls.of(ANNA.id)).toBeUndefined();
  expect(h.calls.peersFor('t-ben').map((p) => p.id)).toEqual([BEN.id]);
  expect(other.browser.closed).toBeNull();
  h.calls.stop();
});

test.each([false, true])('isolated preview, interrupt=%s', checkPreview);
async function checkPreview(interruptions: boolean) {
  const rt = new FakeSpeechSocket('preview');
  const handlers = talkHandlers({
    config: {
      ...CONFIG,
      realtime: { model: 'eleven_realtime_v1_max', maxDurationSecs: 3600 },
    },
    clock: new FakeClock(),
    log: new RecordingLog(),
    keyPresent: () => true,
    readKey: async () => 'test',
    connect: () => {
      queueMicrotask(() => rt.open());
      return rt as unknown as SpeechSocket;
    },
    work: () => {
      throw Error('unexpected account access');
    },
    transcript: () => {
      throw Error('unexpected transcript');
    },
  });
  const access = new AbortController();
  function open() {
    const browser = new Browser();
    const data: TalkSocketData = {
      kind: 'talk',
      mode: 'preview',
      person: { ...BEN, accessSignal: access.signal },
      thread: '',
      voice: 'spuds',
      history: [],
      call: null,
    };
    const ws = Object.assign(browser, { data }) as never;
    handlers.websocket.open?.(ws);
    return { ws, browser, data };
  }
  for (const msg of [
    '{}',
    Buffer.alloc(FRAME_BYTES),
    JSON.stringify({ type: 'preview', persona: 'a'.repeat(8001) }),
    JSON.stringify({
      type: 'preview',
      persona: 'ok',
      tuning: {
        interruptions: false,
        eagerness: 'high',
        replyLength: 'brief',
        pace: 'invalid',
      },
    }),
  ]) {
    const { ws, browser } = open();
    handlers.websocket.message(ws, msg);
    expect(browser.closed?.code).toBe(1008);
  }
  const { ws, browser, data } = open();
  expect(data.call).toBeNull();
  handlers.websocket.message(
    ws,
    JSON.stringify({
      type: 'preview',
      persona: 'Speak like a lighthouse keeper.',
      tuning: {
        interruptions,
        eagerness: 'high',
        pace: 'slower',
        replyLength: 'brief',
      },
    }),
  );
  await settle();
  rt.receive({ type: 'session.created' });
  expect(rt.sent[0]).toMatchObject({
    type: 'session.update',
    session: {
      instructions: expect.stringMatching(
        /lighthouse keeper[\s\S]*slower pace.*one short sentence/,
      ),
      tools: [],
      audio: {
        input: {
          turn_detection: {
            interrupt_response: interruptions,
            eagerness: 'high',
          },
        },
        output: { voice: 'NOpBlnGInO9m6vDvFkFC' },
      },
    },
  });
  expect(handlers.calls?.size).toBe(0);
  expect(handlers.calls?.peersFor('')).toEqual([]);
  expect(browser.of('ready')).toHaveLength(0);
  rt.receive({ type: 'session.updated' });
  expect(browser.of('ready')).toHaveLength(1);
  expect(browser.of('preview_stats')).toEqual([
    { type: 'preview_stats', latencyMs: null, interruptions: 0 },
  ]);
  rt.receive({ type: 'input_audio_buffer.committed' });
  rt.receive({ type: 'response.created' });
  rt.receive({ type: 'response.output_audio.delta', delta: 'AAAA' });
  rt.receive({ type: 'input_audio_buffer.speech_started' });
  expect(browser.of('preview_stats').at(-1)).toEqual({
    type: 'preview_stats',
    latencyMs: expect.any(Number),
    interruptions: interruptions ? 1 : 0,
  });
  rt.receive({
    type: 'conversation.item.input_audio_transcription.completed',
    transcript: 'start a task',
  });
  access.abort();
  expect(browser.closed?.reason).toBe('Access changed');
  expect(data.call?.open).toBe(false);
}
