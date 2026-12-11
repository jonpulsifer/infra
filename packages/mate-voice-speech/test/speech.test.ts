import { describe, expect, test } from 'bun:test';
import {
  CLAUSE_MAX_CHARS,
  clauseEnd,
  FRAMES_PER_CHUNK,
  parseScribeMessage,
  parseTtsMessage,
  ScribeSession,
  type SpeechPlayback,
  type SpeechSocket,
  scribeUrl,
  TtsSession,
  ttsUrl,
} from '../src/index.ts';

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

const quiet = { info() {}, warn() {} };
const noTimer = (() => 0) as unknown as typeof setTimeout;

describe('the URLs', () => {
  test('Scribe hears 48 kHz PCM with VAD commits', () => {
    const url = new URL(scribeUrl('https://api.test'));
    expect(url.protocol).toBe('wss:');
    expect(url.pathname).toBe('/v1/speech-to-text/realtime');
    expect(url.searchParams.get('model_id')).toBe('scribe_v2_realtime');
    expect(url.searchParams.get('audio_format')).toBe('pcm_48000');
    expect(url.searchParams.get('commit_strategy')).toBe('vad');
  });

  test('dialogue uses the multi-context endpoint for v4 Turbo', () => {
    const url = new URL(ttsUrl('https://api.test', 'voice', 'eleven_v4_turbo'));
    expect(url.pathname).toBe('/v1/text-to-dialogue/multi-stream-input');
    expect(url.searchParams.get('model_id')).toBe('eleven_v4_turbo');
  });

  test('text-to-speech speaks 24 kHz PCM in auto mode, with the voice escaped', () => {
    const url = new URL(ttsUrl('http://localhost:1', 'a/b', 'model'));
    expect(url.protocol).toBe('ws:');
    expect(url.pathname).toBe('/v1/text-to-speech/a%2Fb/multi-stream-input');
    expect(url.searchParams.get('output_format')).toBe('pcm_24000');
    expect(url.searchParams.get('auto_mode')).toBe('true');
    expect(url.searchParams.get('model_id')).toBe('model');
  });
});

describe('clauseEnd', () => {
  test('cuts after a sentence, holds a short clause, and splits a long run at a space', () => {
    expect(clauseEnd('Hello there. And')).toBe('Hello there. '.length);
    expect(clauseEnd('Well, then')).toBe(0);
    const long = `${'word '.repeat(CLAUSE_MAX_CHARS / 5)}tail`;
    expect(clauseEnd(long)).toBe(long.lastIndexOf(' ') + 1);
  });
});

describe('the message schemas', () => {
  test('read a field of the wrong shape as absent and refuse what is not JSON', () => {
    expect(
      parseScribeMessage(
        JSON.stringify({ message_type: 'partial_transcript', text: 7 }),
      ),
    ).toEqual({ message_type: 'partial_transcript', text: undefined });
    expect(parseScribeMessage('not json')).toBeNull();
    expect(
      parseTtsMessage(JSON.stringify({ isFinal: null, contextId: 'u1' })),
    ).toEqual({ isFinal: undefined, contextId: 'u1' });
    expect(parseTtsMessage('3')).toBeNull();
  });
});

describe('ScribeSession on raw PCM', () => {
  test('sends five frames as one chunk and reports transcripts', async () => {
    const sockets: FakeSocket[] = [];
    const partials: string[] = [];
    const commits: string[] = [];
    const session = new ScribeSession({
      api: 'https://api.test',
      readKey: async () => 'k',
      connect: (url, headers) => {
        const socket = new FakeSocket(url, headers);
        sockets.push(socket);
        return socket as unknown as SpeechSocket;
      },
      log: quiet,
      connectTimeoutMs: 50,
      redialCap: 0,
      setTicker: noTimer as unknown as typeof setInterval,
      clearTicker: (() => {}) as typeof clearInterval,
      onPartial: (text) => partials.push(text),
      onCommitted: (text) => commits.push(text),
      onEnd: () => {},
    });
    await session.start();
    const socket = sockets[0];
    expect(socket?.headers).toEqual({ 'xi-api-key': 'k' });
    socket?.open();
    const frame = Buffer.alloc(1_920, 3);
    for (let i = 0; i < FRAMES_PER_CHUNK; i++) session.hear(frame);
    expect(socket?.sent).toHaveLength(1);
    const chunk = socket?.sent[0] as { audio_base_64: string };
    expect(Buffer.from(chunk.audio_base_64, 'base64')).toEqual(
      Buffer.alloc(1_920 * FRAMES_PER_CHUNK, 3),
    );
    socket?.receive({ message_type: 'partial_transcript', text: ' hi ' });
    socket?.receive({ message_type: 'committed_transcript', text: 'hi' });
    expect(partials).toEqual(['hi']);
    expect(commits).toEqual(['hi']);
    session.stop();
  });
});

class RawPlayback implements SpeechPlayback {
  readonly written: Buffer[] = [];
  stops = 0;
  live = 0;
  get idle() {
    return this.live === 0;
  }
  openStream() {
    let open = true;
    this.live += 1;
    const close = () => {
      if (!open) return;
      open = false;
      this.live -= 1;
    };
    return {
      get open() {
        return open;
      },
      write: (pcm: Buffer) => {
        this.written.push(pcm);
      },
      end: close,
      abort: close,
    };
  }
  stop() {
    this.stops += 1;
  }
}

describe('TtsSession on raw playback', () => {
  async function harness() {
    const sockets: FakeSocket[] = [];
    const playback = new RawPlayback();
    const tts = new TtsSession({
      api: 'https://api.test',
      voiceId: 'voice',
      modelId: 'model',
      readKey: async () => 'k',
      connect: (url, headers) => {
        const socket = new FakeSocket(url, headers);
        sockets.push(socket);
        queueMicrotask(() => socket.open());
        return socket as unknown as SpeechSocket;
      },
      playback,
      log: quiet,
      connectTimeoutMs: 50,
      setTimer: noTimer,
      clearTimer: (() => {}) as typeof clearTimeout,
    });
    return { tts, sockets, playback };
  }

  test('writes the 24 kHz audio as it arrives, untouched', async () => {
    const h = await harness();
    await h.tts.say('Hello there. ', false);
    const pcm = Buffer.from([1, 0, 2, 0]);
    h.sockets[0]?.receive({ audio: pcm.toString('base64'), contextId: 'u1' });
    expect(h.playback.written).toEqual([pcm]);
    expect(h.tts.heardChars).toBe('Hello there. '.length);
  });

  test('a final that comes while the socket opens still closes the utterance', async () => {
    const h = await harness();
    const first = h.tts.say('Sure. ', false);
    const last = h.tts.say('', true);
    await Promise.all([first, last]);
    expect(h.sockets[0]?.sent.slice(-2)).toEqual([
      { context_id: 'u1', text: '', flush: true },
      { context_id: 'u1', close_context: true },
    ]);
    expect(h.tts.counts.utterances).toBe(1);
  });

  test('a hush closes the context and drops its late audio', async () => {
    const h = await harness();
    await h.tts.say('Hello there. ', false);
    h.tts.hush();
    expect(h.playback.stops).toBe(1);
    expect(h.sockets[0]?.sent.at(-1)).toEqual({
      context_id: 'u1',
      close_context: true,
    });
    h.sockets[0]?.receive({ audio: 'AQA=', contextId: 'u1' });
    expect(h.playback.written).toHaveLength(0);
    expect(h.tts.counts).toMatchObject({ hushes: 1, droppedChunks: 1 });
    expect(h.tts.heardChars).toBe(0);
  });

  test('setVoiceId hushes and redials legacy TTS URL with the new voice', async () => {
    const h = await harness();
    await h.tts.say('One. ', true);
    expect(h.sockets[0]?.url).toContain('/text-to-speech/voice/');
    h.tts.setVoiceId('next-voice');
    expect(h.sockets[0]?.readyState).toBe(3);
    await h.tts.say('Two. ', true);
    expect(h.sockets).toHaveLength(2);
    expect(h.sockets[1]?.url).toContain('/text-to-speech/next-voice/');
    h.tts.stop();
  });
});

describe('v4 dialogue session', () => {
  test('registers the voice, streams inputs, closes and plays until is_final', async () => {
    const sockets: FakeSocket[] = [];
    const playback = new RawPlayback();
    const tts = new TtsSession({
      api: 'https://api.test',
      voiceId: 'voice',
      modelId: 'eleven_v4_turbo',
      voiceSettings: { stability: 0.5, similarity_boost: 0.8, speed: 1 },
      readKey: async () => 'k',
      connect: (url, headers) => {
        const socket = new FakeSocket(url, headers);
        sockets.push(socket);
        queueMicrotask(() => socket.open());
        return socket as unknown as SpeechSocket;
      },
      playback,
      log: quiet,
      connectTimeoutMs: 50,
      setTimer: noTimer,
      clearTimer: (() => {}) as typeof clearTimeout,
    });
    await tts.say('Hello there. ', false);
    await tts.say('', true);
    const socket = sockets[0]!;
    expect(socket.sent).toEqual([
      {
        context_id: 'keep',
        voices: ['voice'],
        voice_settings: { stability: 0.5, similarity: 0.8 },
      },
      {
        context_id: 'u1',
        voices: ['voice'],
        voice_settings: { stability: 0.5, similarity: 0.8 },
      },
      {
        context_id: 'u1',
        inputs: [{ text: 'Hello there. ', voice_id: 'voice' }],
      },
      { context_id: 'u1', close_context: true },
    ]);
    socket.receive({ audio: 'AQA=', context_id: 'u1' });
    socket.receive({ is_final: true, context_id: 'u1' });
    expect(playback.written).toEqual([Buffer.from([1, 0])]);
    expect(playback.idle).toBe(true);
    tts.setVoiceId('spuds-voice');
    await tts.say('New voice. ', true);
    expect(sockets).toHaveLength(1);
    expect(socket.sent).toContainEqual({
      context_id: 'u2',
      voices: ['spuds-voice'],
      voice_settings: { stability: 0.5, similarity: 0.8 },
    });
    expect(socket.sent).toContainEqual({
      context_id: 'u2',
      inputs: [{ text: 'New voice. ', voice_id: 'spuds-voice' }],
    });
    tts.stop();
  });
});
