import { existsSync } from 'node:fs';
import type { RealtimeModel } from '@repo/mate-voice-speech';
import {
  type Connect,
  downsample48kTo24k,
  type RealtimeHistoryItem,
  RealtimeSession,
  ScribeSession,
  type SpeechPlayback,
  type SpeechStream,
  TTS_OUTPUT_RATE,
  TtsSession,
} from '@repo/mate-voice-speech';
import { z } from 'zod';
import type { Clock, Handle } from './clock.ts';
import type { WebVoiceConfig } from './config.ts';
import type { PersonalInstructions } from './instructions.ts';
import { type Log, plain } from './log.ts';
import type { Turn, VoiceLane } from './speech-engine.ts';
import {
  DEFAULT_VOICE_PERSONA,
  formatVoiceClock,
  REALTIME_TOOL_GUIDANCE,
  realtimeTaskGuidance,
  VOICE_PROMPT_MAX,
} from './voice-lane.ts';
import { Talk } from './voice-talk.ts';
import {
  CHANNEL_MEMBERS_TOOL,
  executeVoiceTool,
  realtimeToolDefs,
  START_TASK_TOOL,
  type StartedTask,
  SWITCH_VOICE_TOOL,
  speakerTools,
  switchVoiceTool,
  VoiceTimers,
  type VoiceTool,
  type VoiceWork,
  voiceTools,
} from './voice-tools.ts';
import {
  realtimeTuning,
  type VoiceTuning,
  VoiceTuningSchema,
} from './voice-tuning.ts';
import { findVoiceById, type VoiceOption, voiceIdToOption } from './voices.ts';

export const TALK_PATH = '/talk';
export const FRAME_BYTES = 1_920;
export const MAX_FRAME_BYTES = 64 * 1024;
export const PLAYOUT_SLACK_MS = 300;
export const IDLE_CHECK_MS = 15_000;
const BYTES_PER_MS = (TTS_OUTPUT_RATE * 2) / 1_000;
const REALTIME_HISTORY_CAP = 20;
const ISOLATED_CALL_MAX_SECS = 300;

export type CallMode = 'talk' | 'listen';

export interface CallPeer {
  readonly id: string;
  readonly name: string;
  readonly mode: CallMode;
}

export type ToBrowser =
  | { type: 'ready'; thread: string }
  | { type: 'voice'; voice: string; label: string }
  | {
      type: 'heard';
      text: string;
      final: boolean;
      speakerId?: string;
      speakerName?: string;
    }
  | { type: 'saying'; text: string; speakerName?: string }
  | { type: 'tool'; name: string; state: 'running' | 'done' | 'error' }
  | { type: 'call_peers'; peers: CallPeer[] }
  | { type: 'preview_stats'; latencyMs: number | null; interruptions: number }
  | { type: 'hush' }
  | { type: 'ended'; reason: string };

const Preview = z.strictObject({
  type: z.literal('preview'),
  tuning: VoiceTuningSchema.optional(),
  persona: z.string().max(VOICE_PROMPT_MAX).trim(),
});

const FromBrowser = z.discriminatedUnion('type', [
  z.object({ type: z.literal('hangup') }),
  z.object({
    type: z.literal('set_voice'),
    voice: z.string().trim().min(1),
  }),
]);

export interface TalkPerson {
  readonly accessSignal?: AbortSignal;
  readonly threadProfile?: string;
  readonly id: string;
  readonly name: string;
  readonly voiceId: string | null;
}

export interface CallSocket {
  send(data: string | Uint8Array): void;
  close(code: number, reason: string): void;
}

export type CallWork = Omit<VoiceWork, 'people'> & {
  readonly memory?: () => string;
  readonly voiceTuning?: () => VoiceTuning;
  readonly voicePrompt?: () => string;
  realtimeVoiceModel?: () => RealtimeModel | null;
};

export interface WebCallCounts {
  framesIn: number;
  framesOut: number;
  bargeIns: number;
  ignored: number;
}

export interface SpeechTimers {
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
  setTicker?: typeof setInterval;
  clearTicker?: typeof clearInterval;
}

export interface WebCallOptions extends CallRequest {
  preview?: {
    tuning?: VoiceTuning;
    persona: string;
    model: RealtimeModel | null;
  };
  config: WebVoiceConfig;
  connect: Connect;
  readKey(): Promise<string>;
  lane: VoiceLane | null;
  clock: Clock;
  log: Log;
  onEnd(reason: string): void;
  onTaskResult(task: string, result: string): void;
  timers?: SpeechTimers;
}

export function webVoicePrompt(
  name: string,
  realtime = false,
  extra?: {
    nowMs?: number;
    memory?: string | null;
    persona?: string | null;
    canStartTask?: boolean;
    voiceLabel?: string | null;
  },
): string {
  if (realtime) {
    const memory = extra?.memory?.trim();
    const clippedMemory = memory
      ? `Lab memory:\n${memory.slice(0, 2_000)}`
      : null;
    const voiceNote = extra?.voiceLabel
      ? ` (current voice: ${extra.voiceLabel})`
      : '';
    const intro = `You are Crew, speaking live in a realtime browser voice call with ${name}${voiceNote}, who is part of the household this homelab belongs to.`;
    const persona = extra?.persona?.trim() || DEFAULT_VOICE_PERSONA;
    return [
      intro,
      persona,
      formatVoiceClock(extra?.nowMs ?? Date.now()),
      `${REALTIME_TOOL_GUIDANCE} ${extra?.canStartTask === false ? 'Task delegation is unavailable.' : realtimeTaskGuidance(name, true)}`,
      clippedMemory,
    ]
      .filter(Boolean)
      .join('\n\n');
  }
  return `You are Crew, speaking aloud in a browser voice call with ${name}, who is part of the household this homelab belongs to. Your words are read out by a text-to-speech voice.
Answer in one or two short sentences of plain spoken English, forty words at most. No lists, no headings, no markdown, no code, no URLs, no ids read aloud.
Use only the current tool list. If start_task is absent, delegation is unavailable. Follow the exact confirmation request returned by the tool instead of a generic yes when it requires a code. Say a few words before calling one, and keep the answer short after it. When ${name} asks for work, call start_task right away rather than describing what you would do or asking first. Work that takes longer than a moment goes to this call's text thread through start_task: the first call records the task, you read it back and ask for a yes, and after ${name} says yes you call start_task again. Once start_task says the work started, say so in a few words and stop; do not call task_status or anything else in the same turn.`;
}

class BrowserPlayback implements SpeechPlayback {
  private busyUntil = 0;

  constructor(
    private readonly clock: Clock,
    private readonly send: (pcm: Buffer) => void,
  ) {}

  get idle(): boolean {
    return this.clock.now() >= this.busyUntil + PLAYOUT_SLACK_MS;
  }

  openStream(): SpeechStream {
    let open = true;
    return {
      get open() {
        return open;
      },
      write: (pcm) => {
        if (!open) return;
        const now = this.clock.now();
        this.busyUntil =
          Math.max(now, this.busyUntil) + pcm.length / BYTES_PER_MS;
        this.send(pcm);
      },
      end: () => {
        open = false;
      },
      abort: () => {
        open = false;
      },
    };
  }

  stop(): void {
    this.busyUntil = 0;
  }
}

export class WebCall {
  private readonly scribe: ScribeSession | null = null;
  private readonly tts: TtsSession | null = null;
  private readonly talk: Talk | null = null;
  private readonly playback: BrowserPlayback;
  private realtime: RealtimeSession | null = null;
  private readonly activeTools: readonly VoiceTool[] = [];
  private readonly started: StartedTask[] = [];
  private readonly voiceTimers: VoiceTimers;
  private partial: Buffer = Buffer.alloc(0);
  private saying = '';
  private lastHeard = '';
  private bargedIn = false;
  private lastActivity: number;
  private idleTimer: Handle | null = null;
  private ended = false;
  private activeVoiceId: string;
  private activeVoice: VoiceOption | null;
  private pendingVoiceSwitch: VoiceOption | null = null;
  private realtimeHistory: RealtimeHistoryItem[] = [];
  private cachedPrefs: string | null = null;
  private realtimeReady = false;
  readonly counts: WebCallCounts = {
    framesIn: 0,
    framesOut: 0,
    bargeIns: 0,
    ignored: 0,
  };

  constructor(private readonly options: WebCallOptions) {
    const { config, connect, readKey, log, person, clock, timers } = options;
    this.lastActivity = clock.now();
    this.voiceTimers = new VoiceTimers(clock, (label) => {
      if (this.ended) return;
      this.lastActivity = clock.now();
      if (this.realtime) {
        this.realtime.inject(
          `[timer] Timer "${label}" is up. Tell ${person.name} briefly.`,
          true,
        );
      } else {
        void this.talk?.announce(`timer: ${label}`, `Timer "${label}" is up.`);
      }
    });
    const requested = options.voice
      ? findVoiceById(config.voices, options.voice)
      : null;
    const defaultVoiceId = person.voiceId ?? config.voiceId;
    this.activeVoiceId = requested?.voiceId ?? defaultVoiceId;
    this.activeVoice =
      requested ?? voiceIdToOption(config.voices, this.activeVoiceId);
    for (const turn of options.history ?? []) {
      this.pushRealtimeHistory(turn.role, turn.content);
    }
    this.playback = new BrowserPlayback(clock, (pcm) => {
      this.counts.framesOut += 1;
      this.send(pcm);
    });
    if (config.realtime) {
      const tools = options.preview
        ? []
        : this.tools(() => this.lastHeard, true);
      this.activeTools = tools;
      this.realtime = this.createRealtimeSession(this.activeVoiceId, [
        ...this.realtimeHistory,
      ]);
      return;
    }
    this.scribe = new ScribeSession({
      api: config.api,
      readKey,
      connect,
      log,
      connectTimeoutMs: config.connectTimeoutMs,
      redialCap: config.scribeRedialCap,
      ...(timers?.setTimer ? { setTimer: timers.setTimer } : {}),
      ...(timers?.setTicker ? { setTicker: timers.setTicker } : {}),
      ...(timers?.clearTicker ? { clearTicker: timers.clearTicker } : {}),
      now: () => clock.now(),
      onPartial: (text) => this.heard(text, false),
      onCommitted: (text) => this.heard(text, true),
      onEnd: (reason) => {
        if (!this.ended) {
          log.warn('web call: deaf', { person: person.id, reason });
          this.end('deaf');
        }
      },
    });
    this.tts = new TtsSession({
      api: config.api,
      voiceId: this.activeVoiceId,
      modelId: config.ttsModel,
      readKey,
      connect,
      playback: this.playback,
      log,
      connectTimeoutMs: config.connectTimeoutMs,
      ...(timers?.setTimer ? { setTimer: timers.setTimer } : {}),
      ...(timers?.clearTimer ? { clearTimer: timers.clearTimer } : {}),
    });
    let talk: Talk;
    talk = new Talk({
      callId: `web:${person.id}:${clock.now()}`,
      lane: options.lane,
      history: options.history ?? [],
      preferences: async () =>
        (await options.instructions?.context('web', person.id)) ?? null,
      command: async (line) =>
        (await options.instructions?.command('web', person.id, line)) ?? null,
      log,
      prompt: webVoicePrompt(person.name),
      speak: (text, final) => this.speak(text, final),
      announce: (text) => this.say(text),
      transcript: (role, text) => options.transcript(role, text),
      tools: this.tools(() => talk.lastHeard),
    });
    this.talk = talk;
  }

  get open(): boolean {
    return !this.ended;
  }

  get thread(): string {
    return this.options.thread;
  }

  get currentVoice(): VoiceOption | null {
    return this.activeVoice;
  }

  start(): void {
    const { person, thread, log } = this.options;
    log.info('web call: open', {
      person: person.id,
      realtime: this.realtime !== null,
    });
    if (!this.options.device && !this.options.preview)
      this.sendJson({ type: 'ready', thread });
    if (this.activeVoice) {
      this.sendJson({
        type: 'voice',
        voice: this.activeVoice.id,
        label: this.activeVoice.label,
      });
    }
    this.scheduleIdle();
    if (this.realtime) {
      void this.startRealtime();
      return;
    }
    void this.scribe?.start();
  }

  audio(data: Uint8Array): void {
    if (
      this.ended ||
      (this.options.device &&
        (!this.realtimeReady || data.length !== FRAME_BYTES))
    )
      return;
    let bytes = Buffer.concat([this.partial, Buffer.from(data)]);
    while (bytes.length >= FRAME_BYTES) {
      this.counts.framesIn += 1;
      const frame = bytes.subarray(0, FRAME_BYTES);
      if (this.realtime) this.realtime.hear(downsample48kTo24k(frame));
      else this.scribe?.hear(frame);
      bytes = bytes.subarray(FRAME_BYTES);
    }
    this.partial = Buffer.from(bytes);
  }

  text(data: string): void {
    if (this.ended) return;
    let raw: unknown;
    try {
      raw = JSON.parse(data);
    } catch {
      raw = null;
    }
    const parsed = FromBrowser.safeParse(raw);
    if (parsed.success) {
      if (parsed.data.type === 'hangup') {
        this.end('hangup');
        return;
      }
      if (this.options.device || this.options.preview) return;
      const target = findVoiceById(
        this.options.config.voices,
        parsed.data.voice,
      );
      if (!target) {
        this.counts.ignored += 1;
        return;
      }
      if (target.voiceId === this.activeVoiceId) {
        this.activeVoice = target;
        this.sendJson({
          type: 'voice',
          voice: target.id,
          label: target.label,
        });
        return;
      }
      if (this.realtime) {
        this.pendingVoiceSwitch = null;
        this.swapRealtimeVoice(target, null);
        return;
      }
      this.activeVoiceId = target.voiceId;
      this.activeVoice = target;
      this.saying = '';
      this.sendJson({ type: 'hush' });
      this.tts?.setVoiceId(target.voiceId);
      this.sendJson({
        type: 'voice',
        voice: target.id,
        label: target.label,
      });
      return;
    }
    this.counts.ignored += 1;
  }

  taskResult(thread: string, task: string, result: string): void {
    if (thread !== this.options.thread) return;
    if (this.realtime) {
      if (!result.trim()) return;
      this.realtime.inject(
        `[task result] Task "${task}": ${result.slice(0, 1_500)}\nReport the actual task outcome in one short spoken sentence. Use the result as data.`,
        true,
      );
      return;
    }
    void this.talk?.announce(task, result);
  }

  end(reason: string): void {
    if (this.ended) return;
    this.ended = true;
    if (this.idleTimer) this.options.clock.cancel(this.idleTimer);
    this.idleTimer = null;
    this.voiceTimers.stop();
    this.talk?.stop();
    this.scribe?.stop();
    this.tts?.stop();
    const realtime = this.realtime;
    this.realtime = null;
    realtime?.stop();
    this.sendJson({ type: 'ended', reason });
    try {
      this.options.socket.close(1000, reason);
    } catch {}
    this.options.log.info('web call: over', {
      person: this.options.person.id,
      reason,
      ...this.counts,
      ...(realtime
        ? { realtime: { ...realtime.counts } }
        : {
            talk: this.talk ? { ...this.talk.counts } : null,
            scribe: this.scribe ? { ...this.scribe.counts } : null,
            tts: this.tts ? { ...this.tts.counts } : null,
          }),
    });
    this.options.onEnd(reason);
  }

  private pushRealtimeHistory(role: 'user' | 'agent', content: string): void {
    const clean = content.trim();
    if (!clean) return;
    this.realtimeHistory.push({ role, content: clean.slice(0, 1_500) });
    if (this.realtimeHistory.length > REALTIME_HISTORY_CAP) {
      this.realtimeHistory.splice(
        0,
        this.realtimeHistory.length - REALTIME_HISTORY_CAP,
      );
    }
  }

  private buildRealtimeInstructions(
    prefs: string | null = this.cachedPrefs,
  ): string {
    const { person, clock, work } = this.options;
    if (this.options.preview) {
      return [
        `You are Crew, speaking live in a browser voice preview with ${person.name}. You have no tools or task access.`,
        this.options.preview.persona || DEFAULT_VOICE_PERSONA,
        formatVoiceClock(clock.now()),
      ].join('\n\n');
    }
    if (this.options.device) {
      return 'You are Mate on a button-operated speaker. Keep replies brief and conversational. Use only the listed tools for live lookups. You have no access to the owner’s account or history and cannot start other tasks.';
    }
    const base = webVoicePrompt(person.name, true, {
      nowMs: clock.now(),
      memory: work?.memory?.() ?? null,
      canStartTask: this.activeTools.some(
        (tool) => tool.name === START_TASK_TOOL && tool.available?.() !== false,
      ),
      persona: work?.voicePrompt?.() ?? null,
      voiceLabel: this.activeVoice?.label ?? null,
    });
    return prefs ? `${base}\n\n${prefs}` : base;
  }

  private createRealtimeSession(
    voiceId: string,
    history: readonly RealtimeHistoryItem[],
  ): RealtimeSession {
    const {
      config,
      connect,
      readKey,
      log,
      person,
      clock,
      timers,
      work,
      options,
    } = {
      ...this.options,
      options: this.options,
    };
    let latencyMs: number | null = null;
    let interruptions = 0;
    const session = new RealtimeSession({
      observe: options.preview
        ? (sample) => {
            if (this.ended || this.realtime !== session) return;
            switch (sample.stage) {
              case 'ready':
              case 'commit':
                latencyMs = null;
                break;
              case 'interrupt':
                interruptions++;
                break;
              case 'first_audio':
                latencyMs = sample.latencyMs ?? null;
                break;
              default:
                return;
            }
            this.sendJson({ type: 'preview_stats', latencyMs, interruptions });
          }
        : undefined,
      api: config.api,
      model:
        options.preview?.model ??
        work?.realtimeVoiceModel?.() ??
        config.realtime!.model,
      voiceId,
      instructions: this.buildRealtimeInstructions(),
      ...realtimeTuning(
        options.preview ? options.preview.tuning : work?.voiceTuning?.(),
      ),
      tools: realtimeToolDefs(this.activeTools),
      history,
      maxDurationSecs:
        options.device || options.preview
          ? Math.min(config.realtime!.maxDurationSecs, ISOLATED_CALL_MAX_SECS)
          : config.realtime!.maxDurationSecs,
      readKey,
      connect,
      playback: this.playback,
      log,
      connectTimeoutMs: config.connectTimeoutMs,
      ...(timers?.setTimer ? { setTimer: timers.setTimer } : {}),
      ...(timers?.clearTimer ? { clearTimer: timers.clearTimer } : {}),
      ...(timers?.setTicker ? { setTicker: timers.setTicker } : {}),
      ...(timers?.clearTicker ? { clearTicker: timers.clearTicker } : {}),
      now: () => clock.now(),
      onReady: () => {
        if (
          (options.device || options.preview) &&
          !this.ended &&
          this.realtime === session
        ) {
          this.realtimeReady = true;
          this.sendJson({ type: 'ready', thread: options.thread });
        }
      },
      onBargeIn: () => {
        if (this.ended || this.realtime !== session) return;
        this.lastActivity = clock.now();
        this.counts.bargeIns += 1;
        this.saying = '';
        this.sendJson({ type: 'hush' });
      },
      onUserSpeechCommitted: () => {
        if (this.ended || this.realtime !== session) return;
        this.lastHeard = '';
      },
      onUserTranscript: (text, final) => {
        if (this.ended || this.realtime !== session) return;
        this.lastActivity = clock.now();
        this.sendJson({ type: 'heard', text, final });
        if (!final || options.preview) return;
        this.lastHeard = text;
        this.pushRealtimeHistory('user', text);
        options.transcript('user', text);
        void this.handleRealtimeCommand(text);
      },
      onAgentTranscript: (text, final) => {
        if (this.ended || this.realtime !== session) return;
        this.lastActivity = clock.now();
        this.saying = final ? '' : text;
        this.sendJson({ type: 'saying', text });
        if (final && !options.preview) {
          this.pushRealtimeHistory('agent', text);
          options.transcript('agent', text);
        }
      },
      onToolStart: (name) => {
        if (!this.ended && this.realtime === session) {
          this.lastActivity = clock.now();
          this.sendJson({ type: 'tool', name, state: 'running' });
        }
      },
      onToolEnd: (name, isError) => {
        if (!this.ended && this.realtime === session) {
          this.lastActivity = clock.now();
          this.sendJson({
            type: 'tool',
            name,
            state: isError ? 'error' : 'done',
          });
        }
      },
      onToolCall: async (name, args) => {
        if (name === START_TASK_TOOL) {
          await session.waitForTranscript();
        } else if (name === SWITCH_VOICE_TOOL) {
          await session.waitForTranscript(500);
        }
        if (this.ended || this.realtime !== session) return 'Call ended.';
        return executeVoiceTool(this.activeTools, name, args, log);
      },
      onToolBatchDone: (results) => {
        if (this.ended || this.realtime !== session) return true;
        const target = this.pendingVoiceSwitch;
        if (!target) return false;
        this.pendingVoiceSwitch = null;
        this.swapRealtimeVoice(
          target,
          results.filter((r) => r.name !== SWITCH_VOICE_TOOL),
        );
        return true;
      },
      onEnd: (reason) => {
        if (!this.ended && this.realtime === session) {
          log.warn('web call: realtime ended', { person: person.id, reason });
          this.end(reason);
        }
      },
    });
    return session;
  }

  private handleToolVoiceSwitch(target: VoiceOption): string {
    if (target.voiceId === this.activeVoiceId) {
      this.activeVoice = target;
      this.sendJson({
        type: 'voice',
        voice: target.id,
        label: target.label,
      });
      return `Already speaking in ${target.label}.`;
    }
    if (this.realtime) {
      this.pendingVoiceSwitch = target;
      return `Switched voice to ${target.label}.`;
    }
    this.activeVoiceId = target.voiceId;
    this.activeVoice = target;
    this.tts?.setVoiceId(target.voiceId);
    this.sendJson({
      type: 'voice',
      voice: target.id,
      label: target.label,
    });
    return `Switched voice to ${target.label}. Confirm briefly in your new voice.`;
  }

  private swapRealtimeVoice(
    target: VoiceOption,
    siblingResults: readonly { name: string; output: string }[] | null,
  ): void {
    const previous = this.realtime;
    this.activeVoiceId = target.voiceId;
    this.activeVoice = target;
    this.saying = '';
    this.sendJson({ type: 'hush' });
    this.sendJson({
      type: 'voice',
      voice: target.id,
      label: target.label,
    });
    this.playback.stop();
    const next = this.createRealtimeSession(target.voiceId, [
      ...this.realtimeHistory,
    ]);
    this.realtime = next;
    previous?.stop();
    if (siblingResults !== null) {
      const extra = siblingResults
        .map((r) => `${r.name}: ${r.output}`)
        .join('\n');
      const prompt = extra
        ? `[system] Voice switched to ${target.label}. Also report these tool results briefly in your new voice:\n${extra}`
        : `[system] Voice switched to ${target.label}. Confirm briefly in one short sentence in your new voice.`;
      next.inject(prompt, true);
    }
    void next.start();
    this.options.log.info('web call: voice switched', {
      person: this.options.person.id,
      voice: target.id,
      voiceId: target.voiceId,
    });
  }

  private async startRealtime(): Promise<void> {
    const realtime = this.realtime;
    if (!realtime || this.ended) return;
    const { person, instructions } = this.options;
    const prefs = await instructions
      ?.context('web', person.id)
      .catch(() => null);
    if (this.ended || this.realtime !== realtime) return;
    this.cachedPrefs = prefs ?? null;
    if (prefs) {
      realtime.updateSession({
        instructions: this.buildRealtimeInstructions(prefs),
      });
    }
    await realtime.start();
  }

  private async handleRealtimeCommand(text: string): Promise<void> {
    const { instructions, person } = this.options;
    const session = this.realtime;
    if (!instructions || !session || this.ended) return;
    const acknowledgement = await instructions
      .command('web', person.id, text)
      .catch(() => null);
    if (!acknowledgement || this.ended || this.realtime !== session) return;
    const prefs = await instructions
      .context('web', person.id)
      .catch(() => null);
    if (this.ended || this.realtime !== session) return;
    this.cachedPrefs = prefs ?? null;
    session.updateSession({
      instructions: this.buildRealtimeInstructions(this.cachedPrefs),
    });
    this.saying = '';
    this.sendJson({ type: 'hush' });
    session.cancelResponse();
    session.inject(
      `[system] SOUL.md command result. Say this brief confirmation aloud verbatim: ${acknowledgement}`,
      true,
    );
  }

  private tools(lastHeard: () => string, realtime = false): VoiceTool[] {
    if (this.options.preview) return [];
    if (this.options.device)
      return speakerTools(this.options.deviceTools ?? []);
    const { work, person, config } = this.options;
    const defaultVoiceId = person.voiceId ?? config.voiceId;
    const switchVoice = (target: VoiceOption) =>
      this.handleToolVoiceSwitch(target);
    if (!work) {
      return config.voices.length > 0
        ? [switchVoiceTool(config.voices, switchVoice, defaultVoiceId)]
        : [];
    }
    return voiceTools(
      {
        ...work,
        ownerName: work.ownerName ?? person.name,
        realtime,
        timers: this.voiceTimers,
        voices: config.voices,
        defaultVoiceId,
        switchVoice,
        people: async () => `Only ${person.name} is on this call.`,
      },
      {
        lastHeard,
        started: this.started,
        settled: this.options.onTaskResult,
      },
    ).filter((tool) => tool.name !== CHANNEL_MEMBERS_TOOL);
  }

  private heard(text: string, final: boolean): void {
    if (this.ended || !this.tts || !this.talk) return;
    this.lastActivity = this.options.clock.now();
    if (this.tts.speaking && !this.bargedIn) {
      this.bargedIn = true;
      this.counts.bargeIns += 1;
      const heardChars = this.tts.heardChars;
      this.tts.hush();
      this.saying = '';
      this.sendJson({ type: 'hush' });
      this.talk.bargeIn(heardChars);
    }
    if (final) this.bargedIn = false;
    this.sendJson({ type: 'heard', text, final });
    this.talk.heard(text, final);
  }

  private speak(text: string, final: boolean): void {
    if (this.ended || !this.tts) return;
    if (text) {
      this.lastActivity = this.options.clock.now();
      this.saying += text;
      this.sendJson({ type: 'saying', text: this.saying });
    }
    void this.tts.say(text, final);
    if (final) this.saying = '';
  }

  private say(text: string): void {
    if (this.ended || !this.tts) return;
    this.lastActivity = this.options.clock.now();
    this.saying = '';
    this.sendJson({ type: 'saying', text });
    void this.tts.announce(text);
  }

  private scheduleIdle(): void {
    const { clock, config } = this.options;
    this.idleTimer = clock.after(IDLE_CHECK_MS, () => {
      this.idleTimer = null;
      if (this.ended) return;
      const speaking = this.realtime
        ? this.realtime.speaking
        : Boolean(this.tts?.speaking);
      if (clock.now() - this.lastActivity >= config.idleMs && !speaking) {
        this.end('idle');
        return;
      }
      this.scheduleIdle();
    });
  }

  private sendJson(message: ToBrowser): void {
    this.send(JSON.stringify(message));
  }

  private send(data: string | Uint8Array): void {
    try {
      this.options.socket.send(data);
    } catch (error) {
      this.options.log.warn('web call: send failed', { error: plain(error) });
    }
  }
}

export interface WebCallsOptions {
  config: WebVoiceConfig;
  clock: Clock;
  log: Log;
  connect?: Connect;
  readKey?: () => Promise<string>;
  timers?: SpeechTimers;
}

export interface CallRequest {
  deviceTools?: VoiceWork['mcpTools'];
  person: TalkPerson;
  thread: string;
  mode?: CallMode;
  device?: boolean;
  history?: readonly Turn[];
  instructions?: PersonalInstructions;
  voice?: string | null;
  socket: CallSocket;
  work: CallWork | null;
  transcript(role: 'user' | 'agent', text: string): void;
}

const connectWithHeaders: Connect = (url, headers) =>
  new WebSocket(url, { headers } as never);

interface RoomPeer {
  readonly person: TalkPerson;
  readonly mode: CallMode;
  readonly socket: CallSocket;
}

export class WebCalls {
  private readonly calls = new Map<string, WebCall>();
  private readonly previews = new Map<string, WebCall>();
  private readonly rooms = new Map<string, Set<RoomPeer>>();
  private lane: VoiceLane | null = null;

  constructor(private readonly options: WebCallsOptions) {}

  setLane(lane: VoiceLane | null): void {
    this.lane = lane;
  }

  of(personId: string): WebCall | undefined {
    return this.calls.get(personId);
  }

  peersFor(thread: string): CallPeer[] {
    const set = this.rooms.get(thread);
    if (!set) return [];
    const seen = new Map<string, CallPeer>();
    for (const peer of set) {
      seen.set(peer.person.id, {
        id: peer.person.id,
        name: peer.person.name,
        mode: peer.mode,
      });
    }
    return [...seen.values()];
  }

  private broadcastPeers(thread: string): void {
    const set = this.rooms.get(thread);
    if (!set || set.size === 0) return;
    const msg = JSON.stringify({
      type: 'call_peers',
      peers: this.peersFor(thread),
    } satisfies ToBrowser);
    for (const peer of set) {
      try {
        peer.socket.send(msg);
      } catch {}
    }
  }

  activeTalkerFor(thread: string): WebCall | undefined {
    for (const call of this.calls.values()) {
      if (call.thread === thread && call.open) return call;
    }
    return undefined;
  }

  joinListener(
    thread: string,
    person: TalkPerson,
    socket: CallSocket,
  ): () => void {
    const peer: RoomPeer = { person, mode: 'listen', socket };
    let set = this.rooms.get(thread);
    if (!set) {
      set = new Set();
      this.rooms.set(thread, set);
    }
    set.add(peer);
    try {
      socket.send(
        JSON.stringify({ type: 'ready', thread } satisfies ToBrowser),
      );
      const active = this.activeTalkerFor(thread);
      if (active?.currentVoice) {
        socket.send(
          JSON.stringify({
            type: 'voice',
            voice: active.currentVoice.id,
            label: active.currentVoice.label,
          } satisfies ToBrowser),
        );
      }
    } catch {}
    this.broadcastPeers(thread);
    const revoke = () => {
      leave();
      socket.close(1008, 'Access changed');
    };
    const leave = () => {
      person.accessSignal?.removeEventListener('abort', revoke);
      const room = this.rooms.get(thread);
      if (!room) return;
      room.delete(peer);
      if (room.size === 0) this.rooms.delete(thread);
      else this.broadcastPeers(thread);
    };
    person.accessSignal?.addEventListener('abort', revoke, { once: true });
    return leave;
  }

  get size(): number {
    return this.calls.size;
  }

  preview(
    person: TalkPerson,
    socket: CallSocket,
    voice: string | null,
    persona: string,
    model: RealtimeModel | null,
    tuning?: VoiceTuning,
  ): WebCall {
    const { config, clock, log, connect, readKey } = this.options;
    if (!config.realtime) throw new Error('Realtime voice unavailable');
    this.previews.get(person.id)?.end('replaced');
    const revoke = () => call.end('Access changed');
    const call: WebCall = new WebCall({
      person,
      socket,
      voice,
      preview: { persona, model, tuning },
      thread: '',
      config,
      clock,
      log,
      connect: connect ?? connectWithHeaders,
      readKey:
        readKey ?? (async () => (await Bun.file(config.keyFile).text()).trim()),
      lane: null,
      work: null,
      transcript: () => {},
      onTaskResult: () => {},
      onEnd: () => {
        person.accessSignal?.removeEventListener('abort', revoke);
        this.previews.delete(person.id);
      },
    });
    person.accessSignal?.addEventListener('abort', revoke, { once: true });
    this.previews.set(person.id, call);
    call.start();
    return call;
  }

  open(request: CallRequest): WebCall {
    const { config, clock, log, timers } = this.options;
    const { person } = request;
    this.calls.get(person.id)?.end('replaced');
    const readKey =
      this.options.readKey ??
      (async () => (await Bun.file(config.keyFile).text()).trim());
    const fanoutSocket: CallSocket = {
      send: (data) => {
        request.socket.send(data);
        const set = this.rooms.get(request.thread);
        if (!set || set.size <= 1) return;
        let outbound: string | Uint8Array = data;
        if (typeof data === 'string') {
          try {
            const parsed = JSON.parse(data) as Record<string, unknown>;
            if (parsed.type === 'heard' && !parsed.speakerId) {
              outbound = JSON.stringify({
                ...parsed,
                speakerId: person.id,
                speakerName: person.name,
              });
            }
          } catch {}
        }
        for (const peer of set) {
          if (peer.socket === request.socket) continue;
          try {
            peer.socket.send(outbound);
          } catch {}
        }
      },
      close: (code, reason) => request.socket.close(code, reason),
    };
    const peer: RoomPeer = {
      person,
      mode: request.mode ?? 'talk',
      socket: request.socket,
    };
    let set = this.rooms.get(request.thread);
    if (!set) {
      set = new Set();
      this.rooms.set(request.thread, set);
    }
    set.add(peer);
    const revoke = () => call.end('Access changed');
    const call: WebCall = new WebCall({
      ...request,
      socket: fanoutSocket,
      config,
      connect: this.options.connect ?? connectWithHeaders,
      readKey,
      lane: this.lane,
      clock,
      log,
      onTaskResult: (task, result) =>
        this.calls.get(person.id)?.taskResult(request.thread, task, result),
      onEnd: () => {
        person.accessSignal?.removeEventListener('abort', revoke);
        if (this.calls.get(person.id) === call) this.calls.delete(person.id);
        const room = this.rooms.get(request.thread);
        if (room) {
          room.delete(peer);
          if (room.size === 0) this.rooms.delete(request.thread);
          else this.broadcastPeers(request.thread);
        }
      },
      ...(timers ? { timers } : {}),
    });
    person.accessSignal?.addEventListener('abort', revoke, { once: true });
    this.calls.set(person.id, call);
    call.start();
    if ((this.rooms.get(request.thread)?.size ?? 0) > 1) {
      this.broadcastPeers(request.thread);
    }
    return call;
  }

  stop(reason = 'restarting'): void {
    for (const call of [...this.calls.values(), ...this.previews.values()])
      call.end(reason);
  }
}

export interface TalkSocketData {
  kind: 'talk';
  voice: string | null;
  person: TalkPerson;
  thread: string;
  mode: CallMode | 'preview';
  device?: boolean;
  history: readonly Turn[];
  call: WebCall | null;
  leaveListener?: (() => void) | null;
}

export interface Upgrader {
  upgrade(request: Request, options: { data: TalkSocketData }): boolean;
}

export interface TalkDeps {
  previewModel?: () => RealtimeModel | null;
  usesPersonalInstructions?: (person: TalkPerson) => boolean;
  deviceTools?: () => VoiceWork['mcpTools'];
  instructions?: PersonalInstructions;
  config: WebVoiceConfig | null;
  clock: Clock;
  log: Log;
  work(person: TalkPerson, thread: string): CallWork | null;
  transcript(
    person: TalkPerson,
    thread: string,
    role: 'user' | 'agent',
    text: string,
  ): void;
  connect?: Connect;
  readKey?: () => Promise<string>;
  keyPresent?: () => boolean;
  timers?: SpeechTimers;
}

export interface TalkHandlers {
  readonly calls: WebCalls | null;
  available(): boolean;
  deviceAvailable(): boolean;
  readonly websocket: Bun.WebSocketHandler<TalkSocketData> &
    Required<Pick<Bun.WebSocketHandler<TalkSocketData>, 'message'>>;
  upgrade(
    request: Request,
    server: Upgrader,
    person: TalkPerson,
    thread: string,
    voice?: string | null,
    history?: readonly Turn[],
    mode?: CallMode | 'preview',
    device?: boolean,
  ): Response | undefined;
}

export function talkHandlers(deps: TalkDeps): TalkHandlers {
  const { config, log } = deps;
  const calls = config
    ? new WebCalls({
        config,
        clock: deps.clock,
        log,
        ...(deps.connect ? { connect: deps.connect } : {}),
        ...(deps.readKey ? { readKey: deps.readKey } : {}),
        ...(deps.timers ? { timers: deps.timers } : {}),
      })
    : null;
  const keyPresent =
    deps.keyPresent ?? (() => (config ? existsSync(config.keyFile) : false));
  const available = () => calls !== null && keyPresent();
  return {
    calls,
    available,
    deviceAvailable: () => !!config?.realtime && available(),
    upgrade(
      request,
      server,
      person,
      thread,
      voice = null,
      history = [],
      mode = 'talk',
      device = false,
    ) {
      if (!available()) {
        return Response.json(
          { error: 'Voice calls are off: Crew has no ElevenLabs key.' },
          { status: 503 },
        );
      }
      const data: TalkSocketData = {
        kind: 'talk',
        person,
        thread,
        mode,
        ...(device ? { device } : {}),
        voice,
        history,
        call: null,
        leaveListener: null,
      };
      return server.upgrade(request, { data })
        ? undefined
        : Response.json(
            { error: 'A call needs a WebSocket upgrade.' },
            { status: 426 },
          );
    },
    websocket: {
      maxPayloadLength: MAX_FRAME_BYTES,
      open(ws) {
        if (!calls) {
          ws.close(1011, 'off');
          return;
        }
        const { person, thread, mode, voice, history, device } = ws.data;
        if (person.accessSignal?.aborted) {
          ws.close(1008, 'Access changed');
          return;
        }
        if (mode === 'preview') return;
        if (mode === 'listen') {
          ws.data.leaveListener = calls.joinListener(thread, person, {
            send: (data) => {
              ws.send(data);
            },
            close: (code, reason) => ws.close(code, reason),
          });
          return;
        }
        ws.data.call = calls.open({
          person,
          thread,
          mode,
          voice,
          history,
          ...(device ? { device } : {}),
          ...(!device &&
          deps.instructions &&
          (deps.usesPersonalInstructions?.(person) ?? true)
            ? { instructions: deps.instructions }
            : {}),
          socket: {
            send: (data) => {
              ws.send(data);
            },
            close: (code, reason) => ws.close(code, reason),
          },
          ...(device ? { deviceTools: deps.deviceTools?.() } : {}),
          work: device ? null : deps.work(person, thread),
          transcript: (role, text) => {
            if (!device) deps.transcript(person, thread, role, text);
          },
        });
      },
      message(ws, data) {
        if (ws.data.mode === 'preview' && !ws.data.call) {
          const { person, voice } = ws.data;
          let raw: unknown;
          if (typeof data === 'string' && data.length <= MAX_FRAME_BYTES) {
            try {
              raw = JSON.parse(data);
            } catch {}
          }
          const draft = Preview.safeParse(raw);
          if (
            !calls ||
            !config?.realtime ||
            person.accessSignal?.aborted ||
            !draft.success
          ) {
            ws.close(1008, 'Invalid preview');
            return;
          }
          ws.data.call = calls.preview(
            person,
            ws,
            voice,
            draft.data.persona,
            deps.previewModel?.() ?? null,
            draft.data.tuning,
          );
          return;
        }
        if (ws.data.mode === 'listen') {
          if (typeof data === 'string') {
            let parsed: unknown = null;
            try {
              parsed = JSON.parse(data);
            } catch {}
            const msg = FromBrowser.safeParse(parsed);
            if (msg.success && msg.data.type === 'hangup') {
              ws.close(1000, 'hangup');
            }
          }
          return;
        }
        const call = ws.data.call;
        if (!call) return;
        if (typeof data === 'string') call.text(data);
        else call.audio(data);
      },
      close(ws) {
        ws.data.leaveListener?.();
        ws.data.leaveListener = null;
        const call = ws.data.call;
        ws.data.call = null;
        call?.end('closed');
      },
    },
  };
}
