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
export const FRAMES_PER_CHUNK = 5;
export const REDIAL_MS = 1_000;
export const VAD_SILENCE_SECS = 0.8;
export const CHUNK_MS = FRAMES_PER_CHUNK * 20;
const SILENCE = Buffer.alloc((SCRIBE_SAMPLE_RATE * 2 * CHUNK_MS) / 1_000);

export interface FrameDecoder {
  decode(frame: Buffer): Buffer;
  delete(): void;
}

const PCM: FrameDecoder = { decode: (frame) => frame, delete() {} };

export interface ScribeSessionOptions {
  api: string;
  readKey(): Promise<string>;
  connect: Connect;
  decoder?: () => FrameDecoder;
  log: SpeechLog;
  connectTimeoutMs: number;
  redialCap: number;
  idleMs?: number;
  redialMs?: number;
  setTimer?: typeof setTimeout;
  setTicker?: typeof setInterval;
  clearTicker?: typeof clearInterval;
  now?: () => number;
  onPartial(text: string): void;
  onCommitted(text: string): void;
  onEnd(reason: string): void;
}

export interface ScribeCounts {
  heardFrames: number;
  sentChunks: number;
  silentChunks: number;
  partials: number;
  commits: number;
  redials: number;
}

const maybe = <T extends z.ZodType>(schema: T) =>
  schema.optional().catch(undefined);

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

export function audioChunk(pcm: Buffer): string {
  return JSON.stringify({
    message_type: 'input_audio_chunk',
    audio_base_64: pcm.toString('base64'),
    commit: false,
    sample_rate: SCRIBE_SAMPLE_RATE,
  });
}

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
