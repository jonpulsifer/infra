import { z } from 'zod';
import { Sequence, type VoiceSample } from './sequence.ts';
import {
  CONNECTING,
  type Connect,
  OPEN,
  type SpeechLog,
  type SpeechSocket,
  socketUrl,
} from './socket.ts';
import type { SpeechPlayback, SpeechStream } from './tts.ts';

export const REALTIME_PATH = '/v1/convai/realtime';
export const REALTIME_SAMPLE_RATE = 24_000;
export const REALTIME_CHUNK_MS = 100;
export const REALTIME_CHUNK_BYTES =
  (REALTIME_SAMPLE_RATE * 2 * REALTIME_CHUNK_MS) / 1_000;
export const REALTIME_DEFAULT_MAX_DURATION_SECS = 3_600;
export const REALTIME_MODELS = [
  'eleven_realtime_v1_mini',
  'eleven_realtime_v1_max',
] as const;
export type RealtimeModel = (typeof REALTIME_MODELS)[number];
export type RealtimeEagerness = 'low' | 'medium' | 'high' | 'auto';

const SILENCE = Buffer.alloc(REALTIME_CHUNK_BYTES);
const AUDIO_TAG = /\[[a-z][a-z\s-]{0,24}\]/gi;
const TRAILING_TAG = /\[[a-z][a-z\s-]{0,24}$/i;

export function isRealtimeModel(value: string): value is RealtimeModel {
  return (REALTIME_MODELS as readonly string[]).includes(value);
}

export function realtimeUrl(api: string): string {
  return socketUrl(api, REALTIME_PATH).toString();
}

export function stripAudioTags(text: string, streaming = false): string {
  let out = text.replace(AUDIO_TAG, ' ');
  if (streaming) out = out.replace(TRAILING_TAG, '');
  return out.replace(/\s+/g, ' ').trim();
}

export function downsample48kTo24k(mono48k: Buffer): Buffer {
  const samples = Math.floor(mono48k.length / 4);
  const out = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    const a = mono48k.readInt16LE(i * 4);
    const b = mono48k.readInt16LE(i * 4 + 2);
    out.writeInt16LE(Math.round((a + b) / 2), i * 2);
  }
  return out;
}

export interface RealtimeToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
}

export interface RealtimeHistoryItem {
  readonly role: 'user' | 'agent';
  readonly content: string;
}

export interface RealtimeSessionPatch {
  readonly instructions?: string;
  readonly tools?: readonly RealtimeToolDefinition[];
  readonly eagerness?: RealtimeEagerness;
}

export interface RealtimeSessionOptions {
  api: string;
  model: RealtimeModel;
  voiceId: string;
  instructions: string;
  tools?: readonly RealtimeToolDefinition[];
  history?: readonly RealtimeHistoryItem[];
  language?: string;
  eagerness?: RealtimeEagerness;
  eagernessOverride?: RealtimeEagerness;
  interruptResponse?: boolean;
  speakingGuidance?: string;
  maxDurationSecs?: number;
  sendSilence?: boolean;
  readKey(): Promise<string>;
  connect: Connect;
  playback: SpeechPlayback;
  log: SpeechLog;
  connectTimeoutMs: number;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
  setTicker?: typeof setInterval;
  clearTicker?: typeof clearInterval;
  now?: () => number;
  observe?(sample: VoiceSample): void;
  onReady?(): void;
  onBargeIn?(): void;
  onUserSpeechCommitted?(): void;
  onUserTranscript?(text: string, final: boolean): void;
  onAgentTranscript?(text: string, final: boolean): void;
  onToolCall?(name: string, args: Record<string, unknown>): Promise<string>;
  onToolStart?(name: string): void;
  onToolEnd?(name: string, isError: boolean): void;
  onToolBatchDone?(
    results: readonly {
      readonly callId: string;
      readonly name: string;
      readonly output: string;
      readonly isError: boolean;
    }[],
  ): boolean | undefined;
  onEnd(reason: string): void;
}

export interface RealtimeCounts {
  heardFrames: number;
  sentChunks: number;
  silentChunks: number;
  audioChunks: number;
  bargeIns: number;
  userTurns: number;
  agentTurns: number;
  toolCalls: number;
  errors: number;
}

interface PendingToolCall {
  readonly callId: string;
  readonly name: string;
  readonly rawArgs: string;
}

interface QueuedInjection {
  readonly text: string;
  readonly respond: boolean;
}

interface PendingTranscript {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

const maybe = <T extends z.ZodType>(schema: T) =>
  schema.optional().catch(undefined);

export const RealtimeEvent = z.looseObject({
  type: maybe(z.string()),
  delta: maybe(z.string()),
  transcript: maybe(z.string()),
  response_id: maybe(z.string().max(256)),
  item_id: maybe(z.string()),
  call_id: maybe(z.string()),
  name: maybe(z.string()),
  arguments: maybe(z.string()),
  response: maybe(
    z.looseObject({
      id: maybe(z.string().max(256)),
      status: maybe(z.string()),
    }),
  ),
  error: maybe(
    z.looseObject({
      type: maybe(z.string()),
      code: maybe(z.string()),
      message: maybe(z.string()),
    }),
  ),
});
export type RealtimeEvent = z.infer<typeof RealtimeEvent>;

export function parseRealtimeEvent(text: string): RealtimeEvent | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = RealtimeEvent.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function wireTools(
  tools: readonly RealtimeToolDefinition[],
): Record<string, unknown>[] {
  return tools.map((tool) => ({
    type: 'function',
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  }));
}

function parseArgs(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed)
    ) {
      return parsed as Record<string, unknown>;
    }
  } catch {}
  return {};
}

export class RealtimeSession {
  private socket: SpeechSocket | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private stream: SpeechStream | null = null;
  private pendingAudio: Buffer = Buffer.alloc(0);
  private ticker: ReturnType<typeof setInterval> | null = null;
  private lastSentAt = 0;
  private initialUpdateSent = false;
  private dirtySession = false;
  private dirtyEagerness = false;
  private configured = false;
  private responseActive = false;
  private responsePending = false;
  private hushedResponse = false;
  private runningTools = false;
  private needsToolResponse = false;
  private rawSaying = '';
  private partialUser = new Map<string, string>();
  private pendingTools: PendingToolCall[] = [];
  private queued: QueuedInjection[] = [];
  private pendingTranscripts = new Map<string, PendingTranscript>();
  private instructions: string;
  private tools: readonly RealtimeToolDefinition[];
  private eagerness: RealtimeEagerness;
  private ended = false;
  readonly counts: RealtimeCounts = {
    heardFrames: 0,
    sentChunks: 0,
    silentChunks: 0,
    audioChunks: 0,
    bargeIns: 0,
    userTurns: 0,
    agentTurns: 0,
    toolCalls: 0,
    errors: 0,
  };

  private readonly sequence?: Sequence;
  constructor(private readonly options: RealtimeSessionOptions) {
    if (options.observe)
      this.sequence = new Sequence(() => this.now(), options.observe);
    this.instructions = options.instructions;
    this.tools = options.tools ?? [];
    this.eagerness = options.eagerness ?? 'medium';
  }

  get open(): boolean {
    return this.socket?.readyState === OPEN && this.configured;
  }

  get speaking(): boolean {
    return (
      this.responseActive || this.responsePending || !this.options.playback.idle
    );
  }

  async start(): Promise<void> {
    if (this.ended) return;
    const { log, connectTimeoutMs } = this.options;
    let key: string;
    try {
      key = await this.options.readKey();
    } catch (error) {
      log.warn('realtime: no key', { error: (error as Error).message });
      this.end('no_key');
      return;
    }
    if (this.ended) return;
    let socket: SpeechSocket;
    try {
      socket = this.options.connect(realtimeUrl(this.options.api), {
        'xi-api-key': key,
      });
    } catch (error) {
      log.warn('realtime: dial failed', { error: (error as Error).message });
      this.end('dial_failed');
      return;
    }
    this.socket = socket;
    const setTimer = this.options.setTimer ?? setTimeout;
    this.connectTimer = setTimer(() => {
      this.connectTimer = null;
      if (socket.readyState === CONNECTING) {
        log.warn('realtime: connect timed out', { ms: connectTimeoutMs });
        socket.close(4000, 'connect timeout');
      }
    }, connectTimeoutMs);
    socket.onopen = () => {
      this.clearConnectTimer();
      if (this.ended || this.socket !== socket) {
        socket.close(1000, 'stopped');
        return;
      }
      log.info('realtime: socket open', { model: this.options.model });
    };
    socket.onmessage = (event) => {
      if (typeof event.data === 'string') this.receive(socket, event.data);
    };
    socket.onerror = () => {
      log.warn('realtime: socket error');
    };
    socket.onclose = (event) => {
      this.clearConnectTimer();
      if (this.socket !== socket) return;
      this.socket = null;
      log.info('realtime: socket closed', {
        code: event.code,
        reason: event.reason.slice(0, 120) || null,
        ...this.counts,
      });
      this.end(`closed_${event.code}`);
    };
  }

  hear(pcm24k: Buffer): void {
    if (this.ended || pcm24k.length === 0) return;
    this.counts.heardFrames += 1;
    if (!this.open) {
      if (this.sequence) this.sequence.beforeReady++;
      return;
    }
    this.pendingAudio =
      this.pendingAudio.length === 0
        ? pcm24k
        : Buffer.concat([this.pendingAudio, pcm24k]);
    while (this.pendingAudio.length >= REALTIME_CHUNK_BYTES) {
      const chunk = this.pendingAudio.subarray(0, REALTIME_CHUNK_BYTES);
      this.pendingAudio = Buffer.from(
        this.pendingAudio.subarray(REALTIME_CHUNK_BYTES),
      );
      if (this.sendAudio(chunk)) this.counts.sentChunks += 1;
    }
  }

  inject(text: string, respond = true): void {
    const trimmed = text.trim();
    if (this.ended || !trimmed) return;
    if (
      !this.open ||
      this.queued.length > 0 ||
      (respond &&
        (this.responseActive || this.responsePending || this.runningTools))
    ) {
      this.queued.push({ text: trimmed, respond });
      this.sequence?.emit('queued', { queued: this.queued.length });
      return;
    }
    this.sendMessageItem('user', trimmed);
    if (respond) this.requestResponse();
  }

  updateSession(patch: RealtimeSessionPatch): void {
    if (this.ended) return;
    if (patch.instructions !== undefined)
      this.instructions = patch.instructions;
    if (patch.tools !== undefined) this.tools = patch.tools;
    if (patch.eagerness !== undefined) this.eagerness = patch.eagerness;
    if (!this.open) {
      if (this.initialUpdateSent) {
        this.dirtySession = true;
        if (patch.eagerness !== undefined) this.dirtyEagerness = true;
      }
      return;
    }
    this.sendSessionPatch(
      patch.instructions !== undefined ? this.instructions : undefined,
      patch.tools !== undefined ? this.tools : undefined,
      patch.eagerness !== undefined ? this.eagerness : undefined,
    );
  }

  cancelResponse(): void {
    if (this.ended) return;
    if (this.responseActive || this.responsePending) {
      this.hushedResponse = true;
    }
    this.flushPlayback();
    if (this.open && (this.responseActive || this.responsePending)) {
      this.sequence?.emit('cancel');
      this.sendJson({ type: 'response.cancel' });
    }
  }

  waitForTranscript(timeoutMs = 1_500): Promise<void> {
    if (this.pendingTranscripts.size === 0 || timeoutMs <= 0) {
      return Promise.resolve();
    }
    const pending = [...this.pendingTranscripts.values()].map(
      (entry) => entry.promise,
    );
    const setTimer = this.options.setTimer ?? setTimeout;
    const clearTimer = this.options.clearTimer ?? clearTimeout;
    return new Promise((resolve) => {
      const timer = setTimer(resolve, timeoutMs);
      void Promise.all(pending).then(() => {
        clearTimer(timer);
        resolve();
      });
    });
  }

  stop(): void {
    this.end('stopped');
  }

  private receive(socket: SpeechSocket, text: string): void {
    if (this.ended || this.socket !== socket) return;
    const event = parseRealtimeEvent(text);
    if (!event?.type) return;
    switch (event.type) {
      case 'session.created':
        this.sendInitialUpdate();
        return;
      case 'session.updated':
        if (!this.configured) {
          this.configured = true;
          if (this.dirtySession) {
            const sendEagerness = this.dirtyEagerness;
            this.dirtySession = false;
            this.dirtyEagerness = false;
            this.sendSessionPatch(
              this.instructions,
              this.tools,
              sendEagerness ? this.eagerness : undefined,
            );
          }
          this.seedHistory();
          this.lastSentAt = this.now();
          this.startTicker();
          this.sequence?.emit('ready');
          this.options.onReady?.();
          this.drainQueued();
        }
        return;
      case 'input_audio_buffer.speech_started':
        this.sequence?.emit('speech');
        if (this.options.interruptResponse === false) return;
        if (!this.responseActive && this.options.playback.idle) return;
        this.sequence?.emit('interrupt');
        this.counts.bargeIns += 1;
        this.hushedResponse = true;
        this.flushPlayback();
        this.options.onBargeIn?.();
        return;
      case 'input_audio_buffer.committed':
        if (event.item_id) this.trackTranscript(event.item_id);
        this.sequence?.commit();
        this.options.onUserSpeechCommitted?.();
        return;
      case 'conversation.item.input_audio_transcription.delta': {
        const id = event.item_id ?? '';
        const delta = event.delta ?? '';
        if (!delta) return;
        const next = `${this.partialUser.get(id) ?? ''}${delta}`;
        this.partialUser.set(id, next);
        const words = next.trim();
        if (words) this.options.onUserTranscript?.(words, false);
        return;
      }
      case 'conversation.item.input_audio_transcription.completed': {
        if (event.item_id) this.partialUser.delete(event.item_id);
        const words = (event.transcript ?? '').trim();
        if (words) {
          this.counts.userTurns += 1;
          this.options.onUserTranscript?.(words, true);
        }
        this.resolveTranscript(event.item_id);
        return;
      }
      case 'conversation.item.input_audio_transcription.failed':
        if (event.item_id) this.partialUser.delete(event.item_id);
        this.resolveTranscript(event.item_id);
        return;
      case 'response.created':
        this.sequence?.created(event.response?.id);
        this.responseActive = true;
        this.responsePending = false;
        this.hushedResponse = false;
        this.rawSaying = '';
        this.pendingTools = [];
        return;
      case 'response.output_audio.delta': {
        if (event.delta)
          this.sequence?.audio(this.hushedResponse, event.response_id);
        if (this.hushedResponse) return;
        const delta = event.delta;
        if (!delta) return;
        this.counts.audioChunks += 1;
        if (!this.stream?.open) {
          this.stream = this.options.playback.openStream();
        }
        this.stream.write(Buffer.from(delta, 'base64'));
        return;
      }
      case 'response.output_audio.done':
        this.sequence?.finish('audio_end', event.response_id);
        this.stream?.end();
        this.stream = null;
        return;
      case 'response.output_audio_transcript.delta': {
        if (this.hushedResponse) return;
        const delta = event.delta;
        if (!delta) return;
        this.rawSaying += delta;
        const clean = stripAudioTags(this.rawSaying, true);
        if (clean) this.options.onAgentTranscript?.(clean, false);
        return;
      }
      case 'response.output_audio_transcript.done': {
        if (this.hushedResponse) {
          this.rawSaying = '';
          return;
        }
        const clean = stripAudioTags(event.transcript ?? this.rawSaying, false);
        this.rawSaying = '';
        if (!clean) return;
        this.counts.agentTurns += 1;
        this.options.onAgentTranscript?.(clean, true);
        return;
      }
      case 'response.function_call_arguments.done':
        if (event.call_id && event.name) {
          this.pendingTools.push({
            callId: event.call_id,
            name: event.name,
            rawArgs: event.arguments ?? '',
          });
        }
        return;
      case 'response.done': {
        this.sequence?.finish(
          event.response?.status === 'cancelled' ? 'cancelled' : 'done',
          event.response?.id,
        );
        this.responseActive = false;
        this.responsePending = false;
        this.hushedResponse = false;
        this.stream?.end();
        this.stream = null;
        const calls = this.pendingTools;
        this.pendingTools = [];
        const cancelled = event.response?.status === 'cancelled';
        if (!cancelled && calls.length > 0) {
          void this.runTools(socket, calls);
          return;
        }
        if (this.needsToolResponse) {
          this.needsToolResponse = false;
          this.requestResponse();
          return;
        }
        this.drainQueued();
        return;
      }
      case 'error': {
        this.counts.errors += 1;
        this.responsePending = false;
        this.options.log.warn('realtime: server error', {
          type: event.error?.type ?? null,
          code: event.error?.code ?? null,
          message: event.error?.message?.slice(0, 120) ?? null,
        });
        this.drainQueued();
        return;
      }
      default:
        return;
    }
  }

  private withGuidance(instructions: string): string {
    return this.options.speakingGuidance
      ? `${instructions}\n\n${this.options.speakingGuidance}`
      : instructions;
  }

  private turnDetection(eagerness: RealtimeEagerness) {
    return {
      type: 'semantic_vad',
      eagerness: this.options.eagernessOverride ?? eagerness,
      create_response: true,
      interrupt_response: this.options.interruptResponse ?? true,
    };
  }

  private sendInitialUpdate(): void {
    this.initialUpdateSent = true;
    this.dirtySession = false;
    this.dirtyEagerness = false;
    this.sendJson({
      type: 'session.update',
      session: {
        type: 'realtime',
        model: this.options.model,
        instructions: this.withGuidance(this.instructions),
        output_modalities: ['audio'],
        max_duration_seconds:
          this.options.maxDurationSecs ?? REALTIME_DEFAULT_MAX_DURATION_SECS,
        audio: {
          input: {
            format: { type: 'audio/pcm', rate: REALTIME_SAMPLE_RATE },
            transcription: { language: this.options.language ?? 'en' },
            turn_detection: this.turnDetection(this.eagerness),
          },
          output: {
            format: { type: 'audio/pcm' },
            voice: this.options.voiceId,
          },
        },
        tools: wireTools(this.tools),
        tool_choice: 'auto',
      },
    });
  }

  private sendSessionPatch(
    instructions?: string,
    tools?: readonly RealtimeToolDefinition[],
    eagerness?: RealtimeEagerness,
  ): void {
    this.sendJson({
      type: 'session.update',
      session: {
        type: 'realtime',
        ...(instructions !== undefined
          ? { instructions: this.withGuidance(instructions) }
          : {}),
        ...(tools !== undefined
          ? {
              tools: wireTools(tools),
              ...(tools.length > 0 ? { tool_choice: 'auto' } : {}),
            }
          : {}),
        ...(eagerness !== undefined
          ? {
              audio: {
                input: {
                  turn_detection: this.turnDetection(eagerness),
                },
              },
            }
          : {}),
      },
    });
  }

  private seedHistory(): void {
    for (const turn of this.options.history ?? []) {
      const content = turn.content.trim();
      if (!content) continue;
      this.sendMessageItem(
        turn.role === 'agent' ? 'assistant' : 'user',
        content,
      );
    }
  }

  private sendMessageItem(role: 'user' | 'assistant', text: string): void {
    this.sendJson({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role,
        content: [
          {
            type: role === 'assistant' ? 'output_text' : 'input_text',
            text,
          },
        ],
      },
    });
  }

  private requestResponse(): void {
    if (!this.open || this.responseActive || this.responsePending) return;
    this.sequence?.emit('request');
    this.responsePending = true;
    this.sendJson({ type: 'response.create' });
  }

  private async runTools(
    socket: SpeechSocket,
    calls: readonly PendingToolCall[],
  ): Promise<void> {
    this.runningTools = true;
    try {
      const execute = async (call: PendingToolCall) => {
        const finishTool = this.sequence?.tool();
        this.counts.toolCalls += 1;
        if (!this.ended && this.socket === socket) {
          this.options.onToolStart?.(call.name);
        }
        let output: string;
        let isError = false;
        if (!this.options.onToolCall) {
          output = `There is no tool named ${call.name}.`;
          isError = true;
        } else {
          try {
            output = await this.options.onToolCall(
              call.name,
              parseArgs(call.rawArgs),
            );
          } catch (error) {
            output = `${call.name} failed: ${(error as Error).message}`;
            isError = true;
          }
        }
        if (!this.ended && this.socket === socket) {
          this.options.onToolEnd?.(call.name, isError);
        }
        finishTool?.(isError);
        return {
          callId: call.callId,
          name: call.name,
          output,
          isError,
        };
      };
      const results =
        calls.length === 1
          ? [await execute(calls[0]!)]
          : await Promise.all(calls.map(execute));
      if (this.ended || this.socket !== socket) return;
      if (this.options.onToolBatchDone?.(results) === true) return;
      if (this.ended || this.socket !== socket) return;
      for (const result of results) {
        this.sendJson({
          type: 'conversation.item.create',
          item: {
            type: 'function_call_output',
            call_id: result.callId,
            output: result.output,
          },
        });
      }
      if (!this.ended && this.socket === socket) {
        if (this.responseActive || this.responsePending) {
          this.needsToolResponse = true;
        } else {
          this.requestResponse();
        }
      }
    } finally {
      this.runningTools = false;
      if (
        !this.ended &&
        this.socket === socket &&
        !this.responseActive &&
        !this.responsePending
      ) {
        this.drainQueued();
      }
    }
  }

  private drainQueued(): void {
    if (
      !this.open ||
      this.responseActive ||
      this.responsePending ||
      this.runningTools ||
      this.queued.length === 0
    ) {
      return;
    }
    this.sequence?.emit('drain', { queued: this.queued.length });
    let respond = false;
    while (this.queued.length > 0) {
      const next = this.queued.shift()!;
      this.sendMessageItem('user', next.text);
      if (next.respond) {
        respond = true;
        break;
      }
    }
    if (respond) this.requestResponse();
  }

  private trackTranscript(itemId: string): void {
    if (this.pendingTranscripts.has(itemId)) return;
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    this.pendingTranscripts.set(itemId, { promise, resolve });
  }

  private resolveTranscript(itemId?: string): void {
    if (!itemId) {
      for (const entry of this.pendingTranscripts.values()) entry.resolve();
      this.pendingTranscripts.clear();
      return;
    }
    const entry = this.pendingTranscripts.get(itemId);
    if (!entry) return;
    this.pendingTranscripts.delete(itemId);
    entry.resolve();
  }

  private sendAudio(pcm: Buffer): boolean {
    if (!this.open) return false;
    const sent = this.sendJson({
      type: 'input_audio_buffer.append',
      audio: pcm.toString('base64'),
    });
    if (sent) this.lastSentAt = this.now();
    return sent;
  }

  private sendJson(payload: Record<string, unknown>): boolean {
    const socket = this.socket;
    if (!socket || socket.readyState !== OPEN) return false;
    socket.send(JSON.stringify(payload));
    return true;
  }

  private startTicker(): void {
    this.stopTicker();
    const tick = () => {
      if (!this.open) return;
      if (this.now() - this.lastSentAt < REALTIME_CHUNK_MS) return;
      if (this.pendingAudio.length > 0) {
        const chunk = this.pendingAudio;
        this.pendingAudio = Buffer.alloc(0);
        if (this.sendAudio(chunk)) this.counts.sentChunks += 1;
        return;
      }
      if (this.options.sendSilence !== false && this.sendAudio(SILENCE)) {
        this.counts.silentChunks += 1;
      }
    };
    this.ticker = (this.options.setTicker ?? setInterval)(
      tick,
      REALTIME_CHUNK_MS,
    );
  }

  private stopTicker(): void {
    if (this.ticker) (this.options.clearTicker ?? clearInterval)(this.ticker);
    this.ticker = null;
  }

  private clearConnectTimer(): void {
    if (this.connectTimer) {
      (this.options.clearTimer ?? clearTimeout)(this.connectTimer);
      this.connectTimer = null;
    }
  }

  private flushPlayback(): void {
    this.stream?.abort();
    this.stream = null;
    this.options.playback.stop();
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private end(reason: string): void {
    if (this.ended) return;
    this.sequence?.emit('end');
    this.ended = true;
    this.clearConnectTimer();
    this.stopTicker();
    this.resolveTranscript();
    this.flushPlayback();
    this.pendingAudio = Buffer.alloc(0);
    this.queued = [];
    this.pendingTools = [];
    const socket = this.socket;
    this.socket = null;
    if (
      socket &&
      (socket.readyState === OPEN || socket.readyState === CONNECTING)
    ) {
      socket.close(1000, reason);
    }
    this.options.onEnd(reason);
  }
}
