import { z } from 'zod';
import {
  CONNECTING,
  type Connect,
  OPEN,
  type SpeechLog,
  type SpeechSocket,
  socketUrl,
} from './socket.ts';

export const TTS_OUTPUT_RATE = 24_000;
export const TTS_INACTIVITY_SECS = 180;
export const KEEPALIVE_MS = 10_000;
const KEEPALIVE_CONTEXT = 'keep';

export interface VoiceSettings {
  stability?: number;
  similarity_boost?: number;
  speed?: number;
}

export interface SpeechStream {
  write(pcm: Buffer): void;
  end(): void;
  abort(): void;
  readonly open: boolean;
}

export interface SpeechPlayback {
  readonly idle: boolean;
  readonly underruns?: number;
  openStream(): SpeechStream;
  stop(): void;
}

export interface TtsSessionOptions {
  api: string;
  voiceId: string;
  modelId: string;
  voiceSettings?: VoiceSettings;
  readKey(): Promise<string>;
  connect: Connect;
  playback: SpeechPlayback;
  log: SpeechLog;
  connectTimeoutMs: number;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
}

export interface TtsCounts {
  utterances: number;
  chars: number;
  audioChunks: number;
  droppedChunks: number;
  hushes: number;
  dials: number;
  failures: number;
}

interface Utterance {
  id: string;
  sent: number;
  held: string;
  final: boolean;
}

export const CLAUSE_MAX_CHARS = 120;
export const CLAUSE_MIN_CHARS = 40;
const SENTENCE_END = /[.!?…][)"']*\s/g;
const CLAUSE_END = /[,;:][)"']*\s/g;

export function clauseEnd(text: string): number {
  let last = 0;
  for (const match of text.matchAll(SENTENCE_END))
    last = match.index + match[0].length;
  if (last > 0) return last;
  if (text.length >= CLAUSE_MIN_CHARS) {
    for (const match of text.matchAll(CLAUSE_END)) {
      const end = match.index + match[0].length;
      if (end >= CLAUSE_MIN_CHARS) last = end;
    }
    if (last > 0) return last;
  }
  if (text.length >= CLAUSE_MAX_CHARS) {
    const space = text.lastIndexOf(' ');
    if (space > 0) return space + 1;
  }
  return 0;
}

export function ttsUrl(api: string, voiceId: string, modelId: string): string {
  const url = socketUrl(
    api,
    modelId.startsWith('eleven_v3') || modelId.startsWith('eleven_v4')
      ? '/v1/text-to-dialogue/multi-stream-input'
      : `/v1/text-to-speech/${encodeURIComponent(voiceId)}/multi-stream-input`,
  );
  url.searchParams.set('model_id', modelId);
  url.searchParams.set('output_format', `pcm_${TTS_OUTPUT_RATE}`);
  if (!modelId.startsWith('eleven_v3') && !modelId.startsWith('eleven_v4')) {
    url.searchParams.set('auto_mode', 'true');
    url.searchParams.set('inactivity_timeout', String(TTS_INACTIVITY_SECS));
  }
  return url.toString();
}

const maybe = <T extends z.ZodType>(schema: T) =>
  schema.optional().catch(undefined);

export const TtsMessage = z.looseObject({
  audio: maybe(z.string()),
  isFinal: maybe(z.boolean()),
  is_final: maybe(z.boolean()),
  contextId: maybe(z.string()),
  context_id: maybe(z.string()),
  error: maybe(z.string()),
  message: maybe(z.string()),
});
export type TtsMessage = z.infer<typeof TtsMessage>;

export function parseTtsMessage(text: string): TtsMessage | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = TtsMessage.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export class TtsSession {
  private socket: SpeechSocket | null = null;
  private opening: Promise<boolean> | null = null;
  private contexts = new Set<string>();
  private current: Utterance | null = null;
  private readonly hushed = new Set<string>();
  private readonly voicing = new Map<string, SpeechStream>();
  private sequence = 0;
  private keepalive: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private voiceId: string;
  readonly counts: TtsCounts = {
    utterances: 0,
    chars: 0,
    audioChunks: 0,
    droppedChunks: 0,
    hushes: 0,
    dials: 0,
    failures: 0,
  };

  constructor(private readonly options: TtsSessionOptions) {
    this.voiceId = options.voiceId;
  }

  private get dialogue(): boolean {
    return (
      this.options.modelId.startsWith('eleven_v3') ||
      this.options.modelId.startsWith('eleven_v4')
    );
  }

  get open(): boolean {
    return this.socket?.readyState === OPEN;
  }

  get speaking(): boolean {
    return this.current !== null || !this.options.playback.idle;
  }

  get heardChars(): number {
    return this.current?.sent ?? 0;
  }

  async say(text: string, final: boolean): Promise<void> {
    if (this.stopped) return;
    if (!text && !this.current && !this.opening) return;
    if (!(await this.ensureOpen())) {
      this.counts.failures += 1;
      return;
    }
    const utterance = this.current ?? this.begin();
    utterance.held += text;
    if (final) {
      const rest = utterance.held.trim();
      utterance.held = '';
      if (rest) this.sendText(utterance, `${rest} `);
      this.finish(utterance);
      return;
    }
    for (
      let cut = clauseEnd(utterance.held);
      cut > 0;
      cut = clauseEnd(utterance.held)
    ) {
      const chunk = utterance.held.slice(0, cut).trim();
      utterance.held = utterance.held.slice(cut);
      if (chunk) this.sendText(utterance, `${chunk} `);
    }
  }

  announce(text: string): Promise<void> {
    return this.say(text, true);
  }

  hush(): void {
    const utterance = this.current;
    this.current = null;
    this.options.playback.stop();
    if (utterance) this.closeContext(utterance.id);
    if (this.voicing.size === 0) return;
    this.counts.hushes += 1;
    for (const id of this.voicing.keys()) this.hushed.add(id);
    this.voicing.clear();
  }

  setVoiceId(voiceId: string): void {
    if (this.stopped || !voiceId || voiceId === this.voiceId) return;
    this.voiceId = voiceId;
    this.hush();
    if (!this.dialogue && this.socket) {
      const socket = this.socket;
      this.socket = null;
      this.clearKeepalive();
      this.contexts.clear();
      socket.close(1000, 'voice switch');
    }
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.clearKeepalive();
    const socket = this.socket;
    this.socket = null;
    this.current = null;
    for (const stream of this.voicing.values()) stream.abort();
    this.voicing.clear();
    if (socket && socket.readyState === OPEN) {
      socket.send(JSON.stringify({ close_socket: true }));
      socket.close(1000, 'stopped');
    }
    this.options.log.info('tts: stopped', this.logCounts());
  }

  private begin(): Utterance {
    this.sequence += 1;
    const utterance: Utterance = {
      id: `u${this.sequence}`,
      sent: 0,
      held: '',
      final: false,
    };
    this.current = utterance;
    this.counts.utterances += 1;
    this.voicing.set(utterance.id, this.options.playback.openStream());
    this.initContext(utterance.id);
    return utterance;
  }

  private finish(utterance: Utterance): void {
    utterance.final = true;
    const socket = this.socket;
    if (socket?.readyState === OPEN) {
      if (!this.dialogue)
        socket.send(
          JSON.stringify({ context_id: utterance.id, text: '', flush: true }),
        );
      socket.send(
        JSON.stringify({ context_id: utterance.id, close_context: true }),
      );
    }
    this.contexts.delete(utterance.id);
    if (this.current === utterance) this.current = null;
  }

  private sendText(utterance: Utterance, text: string): void {
    const socket = this.socket;
    if (!text || socket?.readyState !== OPEN) return;
    socket.send(
      JSON.stringify(
        this.dialogue
          ? {
              context_id: utterance.id,
              inputs: [{ text, voice_id: this.voiceId }],
            }
          : { context_id: utterance.id, text },
      ),
    );
    utterance.sent += text.length;
    this.counts.chars += text.length;
  }

  private initContext(id: string): void {
    const socket = this.socket;
    if (socket?.readyState !== OPEN) return;
    socket.send(
      JSON.stringify(
        this.dialogue
          ? {
              context_id: id,
              voices: [this.voiceId],
              voice_settings: this.dialogueSettings(),
            }
          : {
              context_id: id,
              text: ' ',
              voice_settings: this.options.voiceSettings,
            },
      ),
    );
    this.contexts.add(id);
  }

  private dialogueSettings():
    | { stability?: number; similarity?: number }
    | undefined {
    const { stability, similarity_boost: similarity } =
      this.options.voiceSettings ?? {};
    return stability === undefined && similarity === undefined
      ? undefined
      : { stability, similarity };
  }

  private closeContext(id: string): void {
    const socket = this.socket;
    this.contexts.delete(id);
    if (socket?.readyState !== OPEN) return;
    socket.send(JSON.stringify({ context_id: id, close_context: true }));
  }

  private ensureOpen(): Promise<boolean> {
    if (this.open) return Promise.resolve(true);
    if (this.opening) return this.opening;
    this.opening = this.dial().finally(() => {
      this.opening = null;
    });
    return this.opening;
  }

  private async dial(): Promise<boolean> {
    const { log, connectTimeoutMs } = this.options;
    let key: string;
    try {
      key = await this.options.readKey();
    } catch (error) {
      log.warn('tts: no key', { error: (error as Error).message });
      return false;
    }
    if (this.stopped) return false;
    let socket: SpeechSocket;
    try {
      socket = this.options.connect(
        ttsUrl(this.options.api, this.voiceId, this.options.modelId),
        { 'xi-api-key': key },
      );
    } catch (error) {
      log.warn('tts: dial failed', { error: (error as Error).message });
      return false;
    }
    this.counts.dials += 1;
    if (this.current) this.counts.failures += 1;
    this.current = null;
    for (const stream of this.voicing.values()) stream.end();
    this.voicing.clear();
    this.hushed.clear();
    this.socket = socket;
    this.contexts = new Set();
    return new Promise<boolean>((resolve) => {
      const setTimer = this.options.setTimer ?? setTimeout;
      const timer = setTimer(() => {
        if (socket.readyState === CONNECTING) {
          log.warn('tts: connect timed out', { ms: connectTimeoutMs });
          socket.close(4000, 'connect timeout');
          resolve(false);
        }
      }, connectTimeoutMs);
      socket.onopen = () => {
        (this.options.clearTimer ?? clearTimeout)(timer);
        this.initContext(KEEPALIVE_CONTEXT);
        this.contexts.add(KEEPALIVE_CONTEXT);
        this.startKeepalive();
        log.info('tts: socket open', { dials: this.counts.dials });
        resolve(true);
      };
      socket.onmessage = (event) => {
        if (typeof event.data === 'string') this.receive(event.data);
      };
      socket.onerror = () => {
        log.warn('tts: socket error');
      };
      socket.onclose = (event) => {
        (this.options.clearTimer ?? clearTimeout)(timer);
        if (this.socket !== socket) return;
        this.socket = null;
        this.clearKeepalive();
        if (this.current) {
          this.counts.failures += 1;
          this.current = null;
        }
        for (const stream of this.voicing.values()) stream.end();
        this.voicing.clear();
        this.hushed.clear();
        log.info('tts: socket closed', {
          code: event.code,
          ...this.logCounts(),
        });
        resolve(false);
      };
    });
  }

  private receive(text: string): void {
    const message = parseTtsMessage(text);
    if (!message) return;
    if (message.audio) {
      const id =
        message.contextId ?? message.context_id ?? this.current?.id ?? '';
      if (this.hushed.has(id) || !this.voicing.has(id)) {
        this.counts.droppedChunks += 1;
        return;
      }
      this.counts.audioChunks += 1;
      let stream = this.voicing.get(id);
      if (!stream?.open) {
        stream = this.options.playback.openStream();
        this.voicing.set(id, stream);
      }
      stream.write(Buffer.from(message.audio, 'base64'));
      return;
    }
    if (
      (message.isFinal || message.is_final) &&
      (message.contextId || message.context_id)
    ) {
      const id = (message.contextId ?? message.context_id)!;
      this.hushed.delete(id);
      this.voicing.get(id)?.end();
      this.voicing.delete(id);
      return;
    }
    if (message.error || message.message) {
      this.counts.failures += 1;
      this.options.log.warn('tts: error');
    }
  }

  private logCounts(): Record<string, number> {
    return { ...this.counts, underruns: this.options.playback.underruns ?? 0 };
  }

  private startKeepalive(): void {
    this.clearKeepalive();
    const setTimer = this.options.setTimer ?? setTimeout;
    const tick = () => {
      const socket = this.socket;
      if (socket?.readyState !== OPEN) return;
      socket.send(
        JSON.stringify(
          this.dialogue
            ? { context_id: KEEPALIVE_CONTEXT, keep_alive: true }
            : { context_id: KEEPALIVE_CONTEXT, text: '' },
        ),
      );
      this.keepalive = setTimer(tick, KEEPALIVE_MS);
    };
    this.keepalive = setTimer(tick, KEEPALIVE_MS);
  }

  private clearKeepalive(): void {
    if (this.keepalive)
      (this.options.clearTimer ?? clearTimeout)(this.keepalive);
    this.keepalive = null;
  }
}
