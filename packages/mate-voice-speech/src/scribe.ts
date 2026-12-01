/**
 * Someone's words, from ElevenLabs Scribe over one realtime WebSocket: PCM
 * s16le mono at 48 kHz goes up, and partial and committed transcripts come
 * back. Scribe's own VAD decides when an utterance ends. A session that
 * drops is redialled a bounded number of times; past the cap the session
 * ends. Logs carry counts, never audio or words.
 */
import { z } from 'zod';
import {
  type Connect,
  OPEN,
  type SpeechLog,
  type SpeechSocket,
  socketUrl,
} from './socket.ts';

export const SCRIBE_PATH = '/v1/speech-to-text/realtime';
export const SCRIBE_MODEL = 'scribe_v2_realtime';
export const SCRIBE_SAMPLE_RATE = 48_000;
/** Frames per chunk: five 20 ms frames, 100 ms. */
export const FRAMES_PER_CHUNK = 5;
/** The first redial's wait; a refused key would otherwise burn the cap in a second. */
export const REDIAL_MS = 1_000;
/** Quiet after speech before Scribe's VAD closes the utterance. */
export const VAD_SILENCE_SECS = 0.8;
/** One chunk's span: when the source sends nothing, the session sends silence. */
export const CHUNK_MS = FRAMES_PER_CHUNK * 20;
const SILENCE = Buffer.alloc((SCRIBE_SAMPLE_RATE * 2 * CHUNK_MS) / 1_000);

/** Turns one frame as it arrives into s16le 48 kHz mono. */
export interface FrameDecoder {
  decode(frame: Buffer): Buffer;
  delete(): void;
}

const PCM: FrameDecoder = { decode: (frame) => frame, delete() {} };

export interface ScribeSessionOptions {
  /** `https://api.elevenlabs.io`; the socket URL is derived. */
  api: string;
  readKey(): Promise<string>;
  connect: Connect;
  /** Made when the session opens and deleted when it ends; unset, frames are PCM already. */
  decoder?: () => FrameDecoder;
  log: SpeechLog;
  connectTimeoutMs: number;
  /** Redials in one session before it gives up. */
  redialCap: number;
  /** Quiet, with no frame heard, after which the session ends as `idle`; unset keeps it open. */
  idleMs?: number;
  /** The wait before the first redial; each later one waits a step longer. */
  redialMs?: number;
  setTimer?: typeof setTimeout;
  setTicker?: typeof setInterval;
  clearTicker?: typeof clearInterval;
  now?: () => number;
  /** An interim transcript of the utterance in progress; it may change. */
  onPartial(text: string): void;
  /** The utterance Scribe's VAD closed. */
  onCommitted(text: string): void;
  /** Called once, when the session ends for any reason. */
  onEnd(reason: string): void;
}

export interface ScribeCounts {
  heardFrames: number;
  sentChunks: number;
  /** Chunks of silence sent while the source sent nothing. */
  silentChunks: number;
  partials: number;
  commits: number;
  redials: number;
}

/** A field Scribe may leave out, or send as null. */
const maybe = <T extends z.ZodType>(schema: T) =>
  schema.optional().catch(undefined);

/** One message from Scribe; a field of an unexpected shape reads as absent. */
export const ScribeMessage = z.looseObject({
  message_type: maybe(z.string()),
  text: maybe(z.string()),
  error: maybe(z.string()),
  warning: maybe(z.string()),
  config: maybe(
    z.looseObject({
      vad_commit_strategy: maybe(z.boolean()),
      vad_silence_threshold_secs: maybe(z.number()),
      sample_rate: maybe(z.number()),
    }),
  ),
});
export type ScribeMessage = z.infer<typeof ScribeMessage>;

/** The `input_audio_chunk` that carries one chunk of PCM up. */
export function audioChunk(pcm: Buffer): string {
  return JSON.stringify({
    message_type: 'input_audio_chunk',
    audio_base_64: pcm.toString('base64'),
    commit: false,
    sample_rate: SCRIBE_SAMPLE_RATE,
  });
}

/** A text frame from Scribe, or null for one that is not a JSON object. */
export function parseScribeMessage(text: string): ScribeMessage | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = ScribeMessage.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** The socket URL for one session. */
export function scribeUrl(api: string): string {
  const url = socketUrl(api, SCRIBE_PATH);
  url.searchParams.set('model_id', SCRIBE_MODEL);
  url.searchParams.set('audio_format', `pcm_${SCRIBE_SAMPLE_RATE}`);
  url.searchParams.set('commit_strategy', 'vad');
  url.searchParams.set('vad_silence_threshold_secs', String(VAD_SILENCE_SECS));
  url.searchParams.set('language_code', 'en');
  return url.toString();
}

export class ScribeSession {
  private socket: SpeechSocket | null = null;
  private decoder: FrameDecoder | null = null;
  private pending: Buffer[] = [];
  private ended = false;
  private stopping = false;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private lastSentAt = 0;
  private lastHeardAt = 0;
  private openedAt = 0;
  readonly counts: ScribeCounts = {
    heardFrames: 0,
    sentChunks: 0,
    silentChunks: 0,
    partials: 0,
    commits: 0,
    redials: 0,
  };

  constructor(private readonly options: ScribeSessionOptions) {}

  get open(): boolean {
    return this.socket?.readyState === OPEN;
  }

  /** Dials Scribe; a failure to read the key ends the session. */
  async start(): Promise<void> {
    if (this.ended) return;
    const { log } = this.options;
    let key: string;
    try {
      key = await this.options.readKey();
    } catch (error) {
      log.warn('scribe: no key', { error: (error as Error).message });
      this.end('no_key');
      return;
    }
    if (this.ended) return;
    let socket: SpeechSocket;
    try {
      socket = this.options.connect(scribeUrl(this.options.api), {
        'xi-api-key': key,
      });
    } catch (error) {
      log.warn('scribe: dial failed', { error: (error as Error).message });
      this.end('dial_failed');
      return;
    }
    this.socket = socket;
    const timer = setTimeout(() => {
      if (socket.readyState !== OPEN) {
        log.warn('scribe: connect timed out', {
          ms: this.options.connectTimeoutMs,
        });
        socket.close(4000, 'connect timeout');
      }
    }, this.options.connectTimeoutMs);
    socket.onopen = () => {
      clearTimeout(timer);
      this.decoder ??= this.options.decoder?.() ?? PCM;
      this.lastSentAt = this.now();
      this.openedAt = this.now();
      this.startTicker();
      log.info('scribe: session open', { redials: this.counts.redials });
    };
    socket.onmessage = (event) => {
      if (typeof event.data === 'string') this.receive(event.data);
    };
    socket.onerror = () => {
      log.warn('scribe: socket error');
    };
    socket.onclose = (event) => {
      clearTimeout(timer);
      if (this.socket !== socket) return;
      this.socket = null;
      this.pending = [];
      this.stopTicker();
      log.info('scribe: session closed', {
        code: event.code,
        reason: event.reason.slice(0, 120) || null,
        ...this.counts,
      });
      if (this.stopping || this.ended) return;
      if (this.counts.redials >= this.options.redialCap) {
        this.end('redial_cap');
        return;
      }
      this.counts.redials += 1;
      const wait = (this.options.redialMs ?? REDIAL_MS) * this.counts.redials;
      (this.options.setTimer ?? setTimeout)(() => {
        if (!this.ended) void this.start();
      }, wait);
    };
  }

  /** One 20 ms frame, in the decoder's format; dropped while the session is not open. */
  hear(frame: Buffer): void {
    this.counts.heardFrames += 1;
    this.lastHeardAt = this.now();
    if (!this.open || !this.decoder) return;
    let pcm: Buffer;
    try {
      pcm = this.decoder.decode(frame);
    } catch {
      return;
    }
    this.pending.push(pcm);
    if (this.pending.length >= FRAMES_PER_CHUNK) this.flush();
  }

  stop(): void {
    if (this.stopping || this.ended) return;
    this.stopping = true;
    this.options.log.info('scribe: stopped', { ...this.counts });
    this.end('stopped');
  }

  private flush(): void {
    if (this.pending.length === 0) return;
    const chunk = Buffer.concat(this.pending);
    this.pending = [];
    if (this.sendChunk(chunk)) this.counts.sentChunks += 1;
  }

  private sendChunk(chunk: Buffer): boolean {
    const socket = this.socket;
    if (!socket || socket.readyState !== OPEN) return false;
    socket.send(audioChunk(chunk));
    this.lastSentAt = this.now();
    return true;
  }

  /**
   * A source may carry no silence, as Discord does not, and Scribe's VAD
   * closes an utterance only after hearing some: every chunk's span with
   * nothing sent gets a silent one, which also keeps an idle session alive.
   */
  private startTicker(): void {
    this.stopTicker();
    const tick = () => {
      const { idleMs } = this.options;
      if (
        idleMs !== undefined &&
        this.now() - Math.max(this.lastHeardAt, this.openedAt) >= idleMs
      ) {
        this.options.log.info('scribe: idle; session closed', {
          ...this.counts,
        });
        this.stopping = true;
        this.end('idle');
        return;
      }
      if (this.now() - this.lastSentAt < CHUNK_MS) return;
      if (this.pending.length > 0) {
        this.flush();
        return;
      }
      if (this.sendChunk(SILENCE)) this.counts.silentChunks += 1;
    };
    this.ticker = (this.options.setTicker ?? setInterval)(tick, CHUNK_MS);
  }

  private stopTicker(): void {
    if (this.ticker) (this.options.clearTicker ?? clearInterval)(this.ticker);
    this.ticker = null;
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private receive(text: string): void {
    const { log } = this.options;
    const message = parseScribeMessage(text);
    if (!message) return;
    switch (message.message_type) {
      case 'session_started':
        log.info('scribe: session started', {
          vad: message.config?.vad_commit_strategy ?? null,
          silenceSecs: message.config?.vad_silence_threshold_secs ?? null,
          sampleRate: message.config?.sample_rate ?? null,
        });
        return;
      case 'partial_transcript': {
        const words = (message.text ?? '').trim();
        if (!words) return;
        this.counts.partials += 1;
        this.options.onPartial(words);
        return;
      }
      case 'committed_transcript': {
        const words = (message.text ?? '').trim();
        if (!words) return;
        this.counts.commits += 1;
        this.options.onCommitted(words);
        return;
      }
      case 'committed_transcript_with_timestamps':
      case 'committed_transcript_entities':
      case 'edited_transcript':
        return;
      case 'warning':
        log.warn('scribe: warning', {
          warning: (message.warning ?? '').slice(0, 120),
        });
        return;
      default:
        // Every other message type is an error; Scribe closes after most.
        if (message.message_type) {
          log.warn('scribe: error', {
            type: message.message_type,
            error: (message.error ?? '').slice(0, 120),
          });
        }
        return;
    }
  }

  private end(reason: string): void {
    if (this.ended) return;
    this.ended = true;
    this.stopTicker();
    const socket = this.socket;
    this.socket = null;
    if (socket && socket.readyState === OPEN) socket.close(1000, reason);
    this.decoder?.delete();
    this.decoder = null;
    this.pending = [];
    this.options.onEnd(reason);
  }
}
