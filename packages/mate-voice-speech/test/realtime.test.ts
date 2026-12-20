import { describe, expect, test } from 'bun:test';
import {
  downsample48kTo24k,
  isRealtimeModel,
  parseRealtimeEvent,
  REALTIME_CHUNK_BYTES,
  REALTIME_CHUNK_MS,
  RealtimeSession,
  realtimeUrl,
  type SpeechPlayback,
  type SpeechSocket,
  stripAudioTags,
} from '../src/index.ts';
import type { VoiceSample } from '../src/sequence.ts';

class FakeSocket {
  readyState = 0;
  readonly sent: Record<string, unknown>[] = [];
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(
    readonly url: string,
    readonly headers: Record<string, string>,
  ) {}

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
}

class FakePlayback implements SpeechPlayback {
  readonly chunks: Buffer[] = [];
  opens = 0;
  ends = 0;
  aborts = 0;
  stops = 0;
  idle = true;

  openStream() {
    this.opens += 1;
    this.idle = false;
    let open = true;
    return {
      get open() {
        return open;
      },
      write: (pcm: Buffer) => {
        if (open) this.chunks.push(pcm);
      },
      end: () => {
        if (!open) return;
        open = false;
        this.idle = true;
        this.ends += 1;
      },
      abort: () => {
        if (!open) return;
        open = false;
        this.idle = true;
        this.aborts += 1;
      },
    };
  }

  stop() {
    this.idle = true;
    this.stops += 1;
  }
}

const quiet = { info() {}, warn() {} };
const noTimer = (() => 0) as unknown as typeof setTimeout;
const noClear = (() => {}) as typeof clearTimeout;

describe('realtime helpers', () => {
  test('realtimeUrl uses the ElevenLabs convai realtime endpoint', () => {
    expect(realtimeUrl('https://api.elevenlabs.io')).toBe(
      'wss://api.elevenlabs.io/v1/convai/realtime',
    );
    expect(realtimeUrl('http://localhost:9999')).toBe(
      'ws://localhost:9999/v1/convai/realtime',
    );
  });

  test('isRealtimeModel accepts only supported ElevenLabs Realtime models', () => {
    expect(isRealtimeModel('eleven_realtime_v1_mini')).toBe(true);
    expect(isRealtimeModel('eleven_realtime_v1_max')).toBe(true);
    expect(isRealtimeModel('gpt-realtime')).toBe(false);
  });

  test('stripAudioTags removes expressive tags and incomplete streaming prefixes', () => {
    expect(stripAudioTags('[serious] Checking now.')).toBe('Checking now.');
    expect(stripAudioTags('Hello [short pause] there [happy]')).toBe(
      'Hello there',
    );
    expect(stripAudioTags('[ser', true)).toBe('');
    expect(stripAudioTags('Hello [sho', true)).toBe('Hello');
    expect(stripAudioTags('Index [0] works')).toBe('Index [0] works');
  });

  test('downsample48kTo24k averages adjacent 16-bit mono samples', () => {
    const pcm48k = Buffer.alloc(10);
    pcm48k.writeInt16LE(100, 0);
    pcm48k.writeInt16LE(200, 2);
    pcm48k.writeInt16LE(-300, 4);
    pcm48k.writeInt16LE(-100, 6);
    pcm48k.writeInt16LE(999, 8);
    const pcm24k = downsample48kTo24k(pcm48k);
    expect(pcm24k.length).toBe(4);
    expect(pcm24k.readInt16LE(0)).toBe(150);
    expect(pcm24k.readInt16LE(2)).toBe(-200);
  });

  test('parseRealtimeEvent rejects non-JSON and ignores wrong field types', () => {
    expect(parseRealtimeEvent('not json')).toBeNull();
    expect(
      parseRealtimeEvent(JSON.stringify({ type: 'error', delta: 42 })),
    ).toEqual({
      type: 'error',
      delta: undefined,
    });
  });
});

describe('RealtimeSession', () => {
  test('configures session, seeds history, streams audio, and strips tags', async () => {
    const sockets: FakeSocket[] = [];
    const playback = new FakePlayback();
    const agentLines: [string, boolean][] = [];
    let ready = 0;
    const session = new RealtimeSession({
      api: 'https://api.test',
      model: 'eleven_realtime_v1_max',
      voiceId: 'voice123456',
      instructions: 'Be brief.',
      history: [
        { role: 'user', content: 'Hi' },
        { role: 'agent', content: 'Hey there.' },
      ],
      maxDurationSecs: 1800,
      readKey: async () => 'secret-key',
      connect: (url, headers) => {
        const socket = new FakeSocket(url, headers);
        sockets.push(socket);
        return socket as unknown as SpeechSocket;
      },
      playback,
      log: quiet,
      connectTimeoutMs: 50,
      setTimer: noTimer,
      clearTimer: noClear,
      setTicker: noTimer as unknown as typeof setInterval,
      clearTicker: noClear as unknown as typeof clearInterval,
      onReady: () => {
        ready += 1;
      },
      onAgentTranscript: (text, final) => agentLines.push([text, final]),
      onEnd: () => {},
    });

    await session.start();
    const socket = sockets[0]!;
    expect(socket.url).toBe('wss://api.test/v1/convai/realtime');
    expect(socket.headers).toEqual({ 'xi-api-key': 'secret-key' });

    socket.open();
    socket.receive({ type: 'session.created' });
    expect(socket.sent[0]).toMatchObject({
      type: 'session.update',
      session: {
        type: 'realtime',
        model: 'eleven_realtime_v1_max',
        instructions: 'Be brief.',
        max_duration_seconds: 1800,
        audio: {
          input: {
            format: { type: 'audio/pcm', rate: 24_000 },
            transcription: { language: 'en' },
          },
          output: { format: { type: 'audio/pcm' }, voice: 'voice123456' },
        },
      },
    });

    socket.receive({ type: 'session.updated' });
    expect(ready).toBe(1);
    expect(session.open).toBe(true);
    expect(socket.sent.slice(1)).toEqual([
      {
        type: 'conversation.item.create',
        item: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'Hi' }],
        },
      },
      {
        type: 'conversation.item.create',
        item: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'Hey there.' }],
        },
      },
    ]);

    socket.receive({ type: 'response.created' });
    socket.receive({
      type: 'response.output_audio.delta',
      delta: Buffer.from([1, 2, 3, 4]).toString('base64'),
    });
    socket.receive({
      type: 'response.output_audio_transcript.delta',
      delta: '[hap',
    });
    socket.receive({
      type: 'response.output_audio_transcript.delta',
      delta: 'py] All good.',
    });
    socket.receive({ type: 'response.output_audio.done' });
    socket.receive({
      type: 'response.output_audio_transcript.done',
      transcript: '[happy] All good.',
    });
    socket.receive({
      type: 'response.done',
      response: { status: 'completed' },
    });

    expect(playback.opens).toBe(1);
    expect(playback.ends).toBe(1);
    expect(playback.chunks).toEqual([Buffer.from([1, 2, 3, 4])]);
    expect(agentLines).toEqual([
      ['All good.', false],
      ['All good.', true],
    ]);
    session.stop();
  });

  test('batches 24 kHz audio into 100 ms chunks and sends silence when idle', async () => {
    const sockets: FakeSocket[] = [];
    const ticks: (() => void)[] = [];
    let now = 1_000;
    const session = new RealtimeSession({
      api: 'https://api.test',
      model: 'eleven_realtime_v1_mini',
      voiceId: 'voice123456',
      instructions: '',
      readKey: async () => 'k',
      connect: (url, headers) => {
        const socket = new FakeSocket(url, headers);
        sockets.push(socket);
        return socket as unknown as SpeechSocket;
      },
      playback: new FakePlayback(),
      log: quiet,
      connectTimeoutMs: 50,
      setTimer: noTimer,
      clearTimer: noClear,
      setTicker: ((fn: () => void) => {
        ticks.push(fn);
        return 1;
      }) as unknown as typeof setInterval,
      clearTicker: noClear as unknown as typeof clearInterval,
      now: () => now,
      onEnd: () => {},
    });

    await session.start();
    const socket = sockets[0]!;
    socket.open();
    socket.receive({ type: 'session.created' });
    socket.receive({ type: 'session.updated' });
    socket.sent.length = 0;

    session.hear(Buffer.alloc(REALTIME_CHUNK_BYTES / 2, 1));
    expect(socket.sent.length).toBe(0);
    session.hear(Buffer.alloc(REALTIME_CHUNK_BYTES / 2, 2));
    expect(socket.sent.length).toBe(1);
    expect(socket.sent[0]).toMatchObject({ type: 'input_audio_buffer.append' });
    expect(session.counts.sentChunks).toBe(1);

    now += REALTIME_CHUNK_MS;
    ticks[0]?.();
    expect(socket.sent.length).toBe(2);
    expect(session.counts.silentChunks).toBe(1);
    session.stop();
  });

  test('runs tools after response.done, queues injections during active turns, and handles barge-in', async () => {
    const sockets: FakeSocket[] = [];
    const playback = new FakePlayback();
    const calls: [string, Record<string, unknown>][] = [];
    const userLines: [string, boolean][] = [];
    let bargeIns = 0;
    const samples: VoiceSample[] = [];
    const session = new RealtimeSession({
      observe: (sample) => samples.push(sample),
      api: 'https://api.test',
      model: 'eleven_realtime_v1_max',
      voiceId: 'voice123456',
      instructions: 'Be brief.',
      tools: [
        {
          name: 'task_status',
          description: 'Status',
          parameters: { type: 'object', properties: {} },
        },
      ],
      readKey: async () => 'k',
      connect: (url, headers) => {
        const socket = new FakeSocket(url, headers);
        sockets.push(socket);
        return socket as unknown as SpeechSocket;
      },
      playback,
      log: quiet,
      connectTimeoutMs: 50,
      setTimer: noTimer,
      clearTimer: noClear,
      setTicker: noTimer as unknown as typeof setInterval,
      clearTicker: noClear as unknown as typeof clearInterval,
      onBargeIn: () => {
        bargeIns += 1;
      },
      onUserTranscript: (text, final) => userLines.push([text, final]),
      onToolCall: async (name, args) => {
        calls.push([name, args]);
        return 'all done';
      },
      onEnd: () => {},
    });

    await session.start();
    const socket = sockets[0]!;
    socket.open();
    socket.receive({ type: 'session.created' });
    socket.receive({ type: 'session.updated' });
    socket.sent.length = 0;

    socket.receive({ type: 'input_audio_buffer.committed', item_id: 'u1' });
    const waiter = session.waitForTranscript(100);
    socket.receive({
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: 'u1',
      transcript: 'yes go ahead',
    });
    await waiter;
    expect(userLines).toEqual([['yes go ahead', true]]);

    socket.receive({ type: 'response.created' });
    session.inject('[task result] Done', true);
    expect(socket.sent.length).toBe(0);

    socket.receive({
      type: 'response.function_call_arguments.done',
      call_id: 'c1',
      name: 'task_status',
      arguments: '{"id":"1"}',
    });
    socket.receive({
      type: 'response.done',
      response: { status: 'completed' },
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(calls).toEqual([['task_status', { id: '1' }]]);
    expect(socket.sent).toEqual([
      {
        type: 'conversation.item.create',
        item: {
          type: 'function_call_output',
          call_id: 'c1',
          output: 'all done',
        },
      },
      { type: 'response.create' },
    ]);

    socket.sent.length = 0;
    socket.receive({ type: 'response.created' });
    socket.receive({
      type: 'response.output_audio.delta',
      delta: Buffer.from([5, 6]).toString('base64'),
    });
    socket.receive({ type: 'input_audio_buffer.speech_started' });
    expect(bargeIns).toBe(1);
    expect(playback.aborts).toBe(1);
    for (let i = 0; i < 100; i++)
      socket.receive({ type: 'response.output_audio.delta', delta: 'AQID' });
    expect(samples.filter((s) => s.stage === 'suppressed')).toHaveLength(1);
    expect(samples.map((s) => s.stage)).toContain('interrupt');
    expect(samples.find((s) => s.stage === 'tool_end')).toMatchObject({
      tool: 1,
      response: 1,
      turn: 1,
    });
    expect(JSON.stringify(samples)).not.toMatch(
      /task_status|yes go ahead|AQID|all done/,
    );
    expect(playback.stops).toBe(1);

    socket.receive({
      type: 'response.done',
      response: { status: 'cancelled' },
    });
    expect(socket.sent).toEqual([
      {
        type: 'conversation.item.create',
        item: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: '[task result] Done' }],
        },
      },
      { type: 'response.create' },
    ]);
    session.stop();
  });

  test('drops late audio after barge-in, ignores speech_started when idle, and recovers from errors and CONNECTING stop', async () => {
    const sockets: FakeSocket[] = [];
    const playback = new FakePlayback();
    const ended: string[] = [];
    let bargeIns = 0;
    let committed = 0;
    const cleared: number[] = [];
    const session = new RealtimeSession({
      api: 'https://api.test',
      model: 'eleven_realtime_v1_max',
      voiceId: 'voice123456',
      instructions: 'Initial.',
      readKey: async () => 'k',
      connect: (url, headers) => {
        const socket = new FakeSocket(url, headers);
        sockets.push(socket);
        return socket as unknown as SpeechSocket;
      },
      playback,
      log: quiet,
      connectTimeoutMs: 50,
      setTimer: (() => 99) as unknown as typeof setTimeout,
      clearTimer: ((id: number) => cleared.push(id)) as typeof clearTimeout,
      setTicker: noTimer as unknown as typeof setInterval,
      clearTicker: noClear as unknown as typeof clearInterval,
      onBargeIn: () => {
        bargeIns += 1;
      },
      onUserSpeechCommitted: () => {
        committed += 1;
      },
      onEnd: (reason) => ended.push(reason),
    });

    await session.start();
    const socket = sockets[0]!;
    socket.open();
    socket.receive({ type: 'session.created' });
    session.updateSession({ instructions: 'Updated before ready.' });
    socket.receive({ type: 'session.updated' });
    expect(socket.sent[1]).toEqual({
      type: 'session.update',
      session: {
        type: 'realtime',
        instructions: 'Updated before ready.',
        tools: [],
      },
    });

    socket.receive({ type: 'input_audio_buffer.speech_started' });
    expect(bargeIns).toBe(0);

    socket.receive({ type: 'input_audio_buffer.committed', item_id: 'u-fail' });
    expect(committed).toBe(1);
    const waitFailed = session.waitForTranscript(1_000);
    socket.receive({
      type: 'conversation.item.input_audio_transcription.failed',
      item_id: 'u-fail',
    });
    await waitFailed;

    socket.receive({ type: 'response.created' });
    socket.receive({
      type: 'response.output_audio.delta',
      delta: Buffer.from([1, 2]).toString('base64'),
    });
    socket.receive({ type: 'input_audio_buffer.speech_started' });
    expect(bargeIns).toBe(1);
    const opensBefore = playback.opens;
    socket.receive({
      type: 'response.output_audio.delta',
      delta: Buffer.from([3, 4]).toString('base64'),
    });
    expect(playback.opens).toBe(opensBefore);
    expect(playback.chunks).toEqual([Buffer.from([1, 2])]);
    socket.receive({
      type: 'response.done',
      response: { status: 'cancelled' },
    });

    socket.sent.length = 0;
    session.inject('first', true);
    expect(session.speaking).toBe(true);
    socket.receive({
      type: 'error',
      error: { type: 'server_error', code: 'internal_error', message: 'boom' },
    });
    expect(session.speaking).toBe(false);
    session.inject('second', true);
    expect(
      socket.sent.filter((m) => m.type === 'response.create'),
    ).toHaveLength(2);
    session.stop();

    const connectingSockets: FakeSocket[] = [];
    const connecting = new RealtimeSession({
      api: 'https://api.test',
      model: 'eleven_realtime_v1_mini',
      voiceId: 'voice123456',
      instructions: '',
      readKey: async () => 'k',
      connect: (url, headers) => {
        const s = new FakeSocket(url, headers);
        connectingSockets.push(s);
        return s as unknown as SpeechSocket;
      },
      playback: new FakePlayback(),
      log: quiet,
      connectTimeoutMs: 50,
      setTimer: (() => 77) as unknown as typeof setTimeout,
      clearTimer: ((id: number) => cleared.push(id)) as typeof clearTimeout,
      setTicker: noTimer as unknown as typeof setInterval,
      clearTicker: noClear as unknown as typeof clearInterval,
      onEnd: (reason) => ended.push(reason),
    });
    await connecting.start();
    connecting.stop();
    expect(connectingSockets[0]?.readyState).toBe(3);
    expect(cleared).toContain(77);
    expect(ended).toEqual(['stopped', 'stopped']);
  });

  test('supports custom initial eagerness, dynamic eagerness updates, tool_choice, and concurrent tool calls', async () => {
    const sockets: FakeSocket[] = [];
    const events: string[] = [];
    const resolvers = new Map<string, (value: string) => void>();
    const session = new RealtimeSession({
      api: 'https://api.test',
      model: 'eleven_realtime_v1_max',
      voiceId: 'voice123456',
      instructions: 'Be brief.',
      eagerness: 'low',
      tools: [
        {
          name: 'weather_current',
          description: 'Weather',
          parameters: { type: 'object', properties: {} },
        },
        {
          name: 'current_time',
          description: 'Time',
          parameters: { type: 'object', properties: {} },
        },
      ],
      readKey: async () => 'k',
      connect: (url, headers) => {
        const socket = new FakeSocket(url, headers);
        sockets.push(socket);
        return socket as unknown as SpeechSocket;
      },
      playback: new FakePlayback(),
      log: quiet,
      connectTimeoutMs: 50,
      setTimer: noTimer,
      clearTimer: noClear,
      setTicker: noTimer as unknown as typeof setInterval,
      clearTicker: noClear as unknown as typeof clearInterval,
      onToolStart: (name) => events.push(`start:${name}`),
      onToolEnd: (name, isError) => events.push(`end:${name}:${isError}`),
      onToolCall: (name) => {
        if (name === 'current_time') {
          return Promise.reject(new Error('clock error'));
        }
        return new Promise((resolve) => {
          resolvers.set(name, resolve);
        });
      },
      onEnd: () => {},
    });

    await session.start();
    const socket = sockets[0]!;
    socket.open();
    socket.receive({ type: 'session.created' });
    expect(socket.sent[0]).toMatchObject({
      type: 'session.update',
      session: {
        tool_choice: 'auto',
        audio: {
          input: {
            turn_detection: { type: 'semantic_vad', eagerness: 'low' },
          },
        },
      },
    });
    socket.receive({ type: 'session.updated' });
    socket.sent.length = 0;

    session.updateSession({ eagerness: 'medium' });
    expect(socket.sent[0]).toMatchObject({
      type: 'session.update',
      session: {
        type: 'realtime',
        audio: {
          input: {
            turn_detection: {
              type: 'semantic_vad',
              eagerness: 'medium',
              create_response: true,
              interrupt_response: true,
            },
          },
        },
      },
    });
    socket.sent.length = 0;

    socket.receive({ type: 'response.created' });
    socket.receive({
      type: 'response.function_call_arguments.done',
      call_id: 'c1',
      name: 'weather_current',
      arguments: '{}',
    });
    socket.receive({
      type: 'response.function_call_arguments.done',
      call_id: 'c2',
      name: 'current_time',
      arguments: '{}',
    });
    socket.receive({
      type: 'response.done',
      response: { status: 'completed' },
    });
    await Promise.resolve();

    expect(events).toEqual([
      'start:weather_current',
      'start:current_time',
      'end:current_time:true',
    ]);
    resolvers.get('weather_current')?.('clear, 4 C');
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(events).toEqual([
      'start:weather_current',
      'start:current_time',
      'end:current_time:true',
      'end:weather_current:false',
    ]);
    expect(socket.sent).toEqual([
      {
        type: 'conversation.item.create',
        item: {
          type: 'function_call_output',
          call_id: 'c1',
          output: 'clear, 4 C',
        },
      },
      {
        type: 'conversation.item.create',
        item: {
          type: 'function_call_output',
          call_id: 'c2',
          output: 'current_time failed: clock error',
        },
      },
      { type: 'response.create' },
    ]);
    session.stop();
  });

  test.each([true, false])(
    'ignores speech_started while pending and respects active interruptions: %s',
    async (interruptResponse) => {
      const sockets: FakeSocket[] = [];
      const playback = new FakePlayback();
      let bargeIns = 0;
      const session = new RealtimeSession({
        interruptResponse,
        api: 'https://api.test',
        model: 'eleven_realtime_v1_max',
        voiceId: 'voice123456',
        instructions: 'Be brief.',
        readKey: async () => 'k',
        connect: (url, headers) => {
          const socket = new FakeSocket(url, headers);
          sockets.push(socket);
          return socket as unknown as SpeechSocket;
        },
        playback,
        log: quiet,
        connectTimeoutMs: 50,
        setTimer: noTimer,
        clearTimer: noClear,
        setTicker: noTimer as unknown as typeof setInterval,
        clearTicker: noClear as unknown as typeof clearInterval,
        onBargeIn: () => {
          bargeIns += 1;
        },
        onEnd: () => {},
      });

      await session.start();
      const socket = sockets[0]!;
      socket.open();
      socket.receive({ type: 'session.created' });
      socket.receive({ type: 'session.updated' });

      session.inject('hello', true);
      expect(session.speaking).toBe(true);
      socket.receive({ type: 'input_audio_buffer.speech_started' });
      expect(bargeIns).toBe(0);
      expect(session.counts.bargeIns).toBe(0);
      expect(playback.stops).toBe(0);

      socket.receive({ type: 'response.created' });
      socket.receive({ type: 'input_audio_buffer.speech_started' });
      expect(bargeIns).toBe(Number(interruptResponse));
      expect(session.counts.bargeIns).toBe(Number(interruptResponse));
      expect(playback.stops).toBe(Number(interruptResponse));
      session.updateSession({ eagerness: 'low' });
      expect(socket.sent.at(-1)).toMatchObject({
        session: {
          audio: {
            input: {
              turn_detection: { interrupt_response: interruptResponse },
            },
          },
        },
      });
      session.stop();
    },
  );

  test('onToolBatchDone returning true suppresses old-socket function_call_output and response.create', async () => {
    const sockets: FakeSocket[] = [];
    const playback = new FakePlayback();
    const batches: { name: string; output: string; isError: boolean }[][] = [];
    const session = new RealtimeSession({
      api: 'https://api.test',
      model: 'eleven_realtime_v1_max',
      voiceId: 'voice123456',
      instructions: 'Be brief.',
      readKey: async () => 'k',
      connect: (url, headers) => {
        const socket = new FakeSocket(url, headers);
        sockets.push(socket);
        return socket as unknown as SpeechSocket;
      },
      playback,
      log: quiet,
      connectTimeoutMs: 50,
      setTimer: noTimer,
      clearTimer: noClear,
      setTicker: noTimer as unknown as typeof setInterval,
      clearTicker: noClear as unknown as typeof clearInterval,
      onToolCall: async (name) => `${name}:ok`,
      onToolBatchDone: (results) => {
        batches.push(
          results.map(({ name, output, isError }) => ({
            name,
            output,
            isError,
          })),
        );
        return true;
      },
      onEnd: () => {},
    });

    await session.start();
    const socket = sockets[0]!;
    socket.open();
    socket.receive({ type: 'session.created' });
    socket.receive({ type: 'session.updated' });
    socket.sent.length = 0;

    socket.receive({ type: 'response.created' });
    socket.receive({
      type: 'response.function_call_arguments.done',
      call_id: 'c1',
      name: 'switch_voice',
      arguments: '{"voice":"spuds"}',
    });
    socket.receive({
      type: 'response.done',
      response: { status: 'completed' },
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(batches).toEqual([
      [{ name: 'switch_voice', output: 'switch_voice:ok', isError: false }],
    ]);
    expect(socket.sent).toEqual([]);
    session.stop();
  });
});

test('out-of-order audio and completions never claim first audio for the next response or change forwarding', async () => {
  const samples: VoiceSample[] = [];
  let now = 100;
  const playback = new FakePlayback();
  const socket = new FakeSocket('', {});
  const session = new RealtimeSession({
    api: 'https://api.test',
    model: 'eleven_realtime_v1_max',
    voiceId: 'voice',
    instructions: '',
    readKey: async () => 'k',
    connect: () => socket as unknown as SpeechSocket,
    playback,
    log: quiet,
    connectTimeoutMs: 50,
    setTimer: noTimer,
    clearTimer: noClear,
    setTicker: noTimer as unknown as typeof setInterval,
    clearTicker: noClear as unknown as typeof clearInterval,
    onEnd() {},
    now: () => now,
    observe: (s) => samples.push(s),
  });
  await session.start();
  socket.open();
  socket.receive({ type: 'session.updated' });
  const old = { id: 'private-old' };
  socket.receive({ type: 'response.created', response: old });
  session.cancelResponse();
  socket.receive({
    type: 'response.done',
    response: { ...old, status: 'cancelled' },
  });
  socket.receive({ type: 'input_audio_buffer.committed' });
  socket.receive({ type: 'response.created', response: { id: 'private-new' } });
  socket.receive({ type: 'response.done', response: old });
  const frame = {
    type: 'response.output_audio.delta',
    response_id: old.id,
    delta: 'AQID',
  };
  for (let i = 0; i < 50; i++) socket.receive(frame);
  now += 280;
  socket.receive({ ...frame, response_id: 'private-new' });
  socket.receive({ type: 'response.output_audio.done' });
  socket.receive({ ...frame, response_id: 'private-new' });
  session.stop();
  expect(playback.chunks).toHaveLength(52);
  expect(samples.map((s) => s.stage)).toEqual([
    'ready',
    'created',
    'cancel',
    'cancelled',
    'commit',
    'created',
    'unexpected_end',
    'late_audio',
    'first_audio',
    'audio_end',
    'end',
  ]);
  expect(samples.find((s) => s.stage === 'first_audio')).toMatchObject({
    response: 2,
    turn: 1,
    latencyMs: 280,
    late: 50,
  });
  expect(samples.at(-1)?.late).toBe(51);
  expect(JSON.stringify(samples)).not.toMatch(/private-|AQID/);
});
