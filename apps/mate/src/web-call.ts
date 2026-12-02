/**
 * Browser voice calls on the web port's `/talk`. The browser sends its
 * microphone as binary frames of PCM s16le mono at 48 kHz, 20 ms each, and
 * `{ "type": "hangup" }` as text. mate sends the voice back as binary frames
 * of PCM s16le mono at 24 kHz, and these text frames:
 *
 * - `{ type: 'ready', thread }`: the call is up, and its lines land in `thread`.
 * - `{ type: 'heard', text, final }`: the person's words, interim or committed.
 * - `{ type: 'saying', text }`: mate's reply so far, which replaces the last one.
 * - `{ type: 'hush' }`: the person spoke over mate; stop playback now.
 * - `{ type: 'ended', reason }`: the call is over; the socket closes next.
 *
 * Each call runs one Scribe session and one text-to-speech session and a
 * `Talk` with the voice lane and the voice tools. The browser cancels its own
 * echo, so there is no echo guard: any words while mate is speaking are a
 * barge-in. A person has one call at a time; a new one replaces the old.
 * Logs carry the person's id and counts, never words and never a login.
 */
import { existsSync } from 'node:fs';
import {
  type Connect,
  ScribeSession,
  type SpeechPlayback,
  type SpeechStream,
  TTS_OUTPUT_RATE,
  TtsSession,
} from '@repo/mate-voice-speech';
import { z } from 'zod';
import type { Clock, Handle } from './clock.ts';
import type { WebVoiceConfig } from './config.ts';
import { type Log, plain } from './log.ts';
import type { VoiceLane } from './speech-engine.ts';
import { VOICE_PROFILES, type VoiceProfile } from './voice-profiles.ts';
import { Talk } from './voice-talk.ts';
import {
  CHANNEL_MEMBERS_TOOL,
  type StartedTask,
  type VoiceTool,
  type VoiceWork,
  voiceTools,
} from './voice-tools.ts';

export const TALK_PATH = '/talk';
/** One 20 ms frame of 48 kHz s16le mono, the unit Scribe's chunks count. */
export const FRAME_BYTES = 1_920;
/** The largest binary or text frame a browser may send. */
export const MAX_FRAME_BYTES = 64 * 1024;
/** How long the browser's player lags what was sent: its jitter buffer. */
export const PLAYOUT_SLACK_MS = 300;
/** How often a call checks whether it went quiet. */
export const IDLE_CHECK_MS = 15_000;
const BYTES_PER_MS = (TTS_OUTPUT_RATE * 2) / 1_000;

export type ToBrowser =
  | { type: 'ready'; thread: string }
  | { type: 'heard'; text: string; final: boolean }
  | { type: 'saying'; text: string }
  | { type: 'hush' }
  | { type: 'ended'; reason: string };

const FromBrowser = z.object({ type: z.literal('hangup') });

/** Who is calling: an entry of the people registry. */
export interface TalkPerson {
  /** Public-safe; it goes into logs. */
  readonly id: string;
  readonly name: string;
  /** The person's ElevenLabs voice; null takes the configured default. */
  readonly voiceId: string | null;
}

/** The browser's end of a call. */
export interface CallSocket {
  send(data: string | Uint8Array): void;
  close(code: number, reason: string): void;
}

/**
 * What the call's tools reach in mate, for one person's thread: `startTask`
 * posts the task in the thread as the person and runs a turn there, under
 * the thread's profile; `recall` is null unless that profile grants recall.
 */
export type CallWork = Omit<VoiceWork, 'people'>;

export interface WebCallCounts {
  framesIn: number;
  framesOut: number;
  bargeIns: number;
  ignored: number;
}

/** Test seams for the sessions' own timers. */
export interface SpeechTimers {
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
  setTicker?: typeof setInterval;
  clearTicker?: typeof clearInterval;
}

export interface WebCallOptions extends CallRequest {
  config: WebVoiceConfig;
  connect: Connect;
  readKey(): Promise<string>;
  lane: VoiceLane | null;
  clock: Clock;
  log: Log;
  /** Called once, when the call ends for any reason. */
  onEnd(reason: string): void;
  timers?: SpeechTimers;
}

/** The lane's system prompt for a browser call with `name`. */
export function webVoicePrompt(
  name: string,
  voiceProfile?: VoiceProfile | null,
): string {
  const direction = voiceProfile
    ? ` ${VOICE_PROFILES[voiceProfile].direction}`
    : '';
  return `You are mate, speaking aloud in a browser voice call with ${name}, who is part of the household this homelab belongs to. Your words are read out by a text-to-speech voice.
Answer in one or two short sentences of plain spoken English, forty words at most. No lists, no headings, no markdown, no code, no URLs, no ids read aloud.${direction}
You have a few tools. Say a few words before calling one, and keep the answer short after it. When ${name} asks for work, call start_task right away rather than describing what you would do or asking first. Work that takes longer than a moment goes to this call's text thread through start_task: the first call records the task, you read it back and ask for a yes, and after ${name} says yes you call start_task again. Once start_task says the work started, say so in a few words and stop; do not call task_status or anything else in the same turn.`;
}

/**
 * Where the voice plays: the browser. Audio goes out as it arrives, and the
 * call counts what it sent to know when the browser has played it all.
 */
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

  /** The browser was told to hush; nothing it holds plays. */
  stop(): void {
    this.busyUntil = 0;
  }
}

export class WebCall {
  private readonly scribe: ScribeSession;
  private readonly tts: TtsSession;
  private readonly talk: Talk;
  private readonly started: StartedTask[] = [];
  private readonly announced = new Set<StartedTask>();
  /** Bytes of a frame the browser split across messages. */
  private partial: Buffer = Buffer.alloc(0);
  private saying = '';
  private bargedIn = false;
  private lastActivity: number;
  private idleTimer: Handle | null = null;
  private ended = false;
  readonly counts: WebCallCounts = {
    framesIn: 0,
    framesOut: 0,
    bargeIns: 0,
    ignored: 0,
  };

  constructor(private readonly options: WebCallOptions) {
    const { config, connect, readKey, log, person, clock, timers } = options;
    this.lastActivity = clock.now();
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
      voiceId: person.voiceId ?? config.voiceId,
      modelId: config.ttsModel,
      readKey,
      connect,
      playback: new BrowserPlayback(clock, (pcm) => {
        this.counts.framesOut += 1;
        this.send(pcm);
      }),
      log,
      connectTimeoutMs: config.connectTimeoutMs,
      ...(timers?.setTimer ? { setTimer: timers.setTimer } : {}),
      ...(timers?.clearTimer ? { clearTimer: timers.clearTimer } : {}),
    });
    let talk: Talk;
    talk = new Talk({
      callId: `web:${person.id}:${clock.now()}`,
      lane: options.lane,
      log,
      prompt: webVoicePrompt(person.name, options.voiceProfile),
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

  /** Tells the browser the call is up and starts hearing. */
  start(): void {
    const { person, thread, log } = this.options;
    log.info('web call: open', { person: person.id });
    this.sendJson({ type: 'ready', thread });
    this.scheduleIdle();
    void this.scribe.start();
  }

  /** A binary frame from the browser: microphone PCM. */
  audio(data: Uint8Array): void {
    if (this.ended) return;
    let bytes = Buffer.concat([this.partial, Buffer.from(data)]);
    while (bytes.length >= FRAME_BYTES) {
      this.counts.framesIn += 1;
      this.scribe.hear(bytes.subarray(0, FRAME_BYTES));
      bytes = bytes.subarray(FRAME_BYTES);
    }
    this.partial = Buffer.from(bytes);
  }

  /** A text frame from the browser. */
  text(data: string): void {
    if (this.ended) return;
    let raw: unknown;
    try {
      raw = JSON.parse(data);
    } catch {
      raw = null;
    }
    if (FromBrowser.safeParse(raw).success) {
      this.end('hangup');
      return;
    }
    this.counts.ignored += 1;
  }

  /** Work started from this call settled in `key`: the call says so. */
  settled(key: string, result: string | null): void {
    const task = this.started.find(
      (one) => one.key === key && !this.announced.has(one),
    );
    if (!task || this.ended) return;
    this.announced.add(task);
    void this.talk.announce(task.task, result);
  }

  /** Whether work from this call runs in `key` and has not been announced. */
  awaits(key: string): boolean {
    return this.started.some(
      (one) => one.key === key && !this.announced.has(one),
    );
  }

  /** Ends the call: tells the browser why and closes its socket. Idempotent. */
  end(reason: string): void {
    if (this.ended) return;
    this.ended = true;
    if (this.idleTimer) this.options.clock.cancel(this.idleTimer);
    this.idleTimer = null;
    this.talk.stop();
    this.scribe.stop();
    this.tts.stop();
    this.sendJson({ type: 'ended', reason });
    try {
      this.options.socket.close(1000, reason);
    } catch {}
    this.options.log.info('web call: over', {
      person: this.options.person.id,
      reason,
      ...this.counts,
      talk: { ...this.talk.counts },
      scribe: { ...this.scribe.counts },
      tts: { ...this.tts.counts },
    });
    this.options.onEnd(reason);
  }

  private tools(lastHeard: () => string): VoiceTool[] {
    const { work, person } = this.options;
    if (!work) return [];
    return voiceTools(
      { ...work, people: async () => `Only ${person.name} is on this call.` },
      { lastHeard, started: this.started },
    ).filter((tool) => tool.name !== CHANNEL_MEMBERS_TOOL);
  }

  /** Scribe's words. Any while mate is speaking are a barge-in. */
  private heard(text: string, final: boolean): void {
    if (this.ended) return;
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
    if (this.ended) return;
    if (text) {
      this.lastActivity = this.options.clock.now();
      this.saying += text;
      this.sendJson({ type: 'saying', text: this.saying });
    }
    void this.tts.say(text, final);
    if (final) this.saying = '';
  }

  /** A whole line outside a reply: the result of work started from the call. */
  private say(text: string): void {
    if (this.ended) return;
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
      if (
        clock.now() - this.lastActivity >= config.idleMs &&
        !this.tts.speaking
      ) {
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
  /** Reads the last assistant line of a thread, for an announcement; null for none. */
  lastLine?: (key: string) => Promise<string | null>;
  timers?: SpeechTimers;
}

export interface CallRequest {
  person: TalkPerson;
  thread: string;
  voiceProfile?: VoiceProfile | null;
  socket: CallSocket;
  work: CallWork | null;
  /** Each committed line of the call, for its thread. */
  transcript(role: 'user' | 'agent', text: string): void;
}

// Bun's WebSocket takes request headers; the standard constructor does not.
const connectWithHeaders: Connect = (url, headers) =>
  new WebSocket(url, { headers } as never);

/** Every open browser call, one per person. */
export class WebCalls {
  private readonly calls = new Map<string, WebCall>();
  private lane: VoiceLane | null = null;

  constructor(private readonly options: WebCallsOptions) {}

  setLane(lane: VoiceLane | null): void {
    this.lane = lane;
  }

  /** The person's call, if one is open. */
  of(personId: string): WebCall | undefined {
    return this.calls.get(personId);
  }

  get size(): number {
    return this.calls.size;
  }

  /** Opens a call; the person's open call, if any, ends as `replaced`. */
  open(request: CallRequest): WebCall {
    const { config, clock, log, timers } = this.options;
    const { person } = request;
    this.calls.get(person.id)?.end('replaced');
    const readKey =
      this.options.readKey ??
      (async () => (await Bun.file(config.keyFile).text()).trim());
    const call: WebCall = new WebCall({
      ...request,
      config,
      connect: this.options.connect ?? connectWithHeaders,
      readKey,
      lane: this.lane,
      clock,
      log,
      onEnd: () => {
        if (this.calls.get(person.id) === call) this.calls.delete(person.id);
      },
      ...(timers ? { timers } : {}),
    });
    this.calls.set(person.id, call);
    call.start();
    return call;
  }

  /** A thread's turn ended: a call whose work ran there says how it went. */
  onThreadSettled(key: string): void {
    for (const call of this.calls.values()) {
      if (!call.awaits(key)) continue;
      const read = this.options.lastLine?.(key) ?? Promise.resolve(null);
      void read.catch(() => null).then((result) => call.settled(key, result));
    }
  }

  /** Ends every call, as mate stops. */
  stop(reason = 'restarting'): void {
    for (const call of [...this.calls.values()]) call.end(reason);
  }
}

/** What a `/talk` socket carries from the upgrade to its handlers. */
export interface TalkSocketData {
  kind: 'talk';
  voiceProfile: VoiceProfile | null;
  person: TalkPerson;
  thread: string;
  call: WebCall | null;
}

/** What the web listener's server offers an upgrade. */
export interface Upgrader {
  upgrade(request: Request, options: { data: TalkSocketData }): boolean;
}

export interface TalkDeps {
  /** null: browser calls are off, and `/talk` answers 503. */
  config: WebVoiceConfig | null;
  clock: Clock;
  log: Log;
  /** The tools' reach for one person's thread, under that thread's profile; null for none. */
  work(person: TalkPerson, thread: string): CallWork | null;
  /** A committed line of a call, for its thread. */
  transcript(
    person: TalkPerson,
    thread: string,
    role: 'user' | 'agent',
    text: string,
  ): void;
  lastLine?: (key: string) => Promise<string | null>;
  connect?: Connect;
  readKey?: () => Promise<string>;
  /** Whether the key file is there; a missing one answers 503 too. */
  keyPresent?: () => boolean;
  timers?: SpeechTimers;
}

export interface TalkHandlers {
  /** null while browser calls are off. */
  readonly calls: WebCalls | null;
  /** Whether a call can open now: browser calls are on and the key file is there. */
  available(): boolean;
  readonly websocket: Bun.WebSocketHandler<TalkSocketData>;
  /**
   * Upgrades a `/talk` request for a person the web listener resolved and a
   * thread it checked is theirs. Undefined once upgraded, as Bun's fetch
   * expects; else the answer to send.
   */
  upgrade(
    request: Request,
    server: Upgrader,
    person: TalkPerson,
    thread: string,
    voiceProfile?: VoiceProfile | null,
  ): Response | undefined;
}

/** Bun's handlers for `/talk` on the web port, and the upgrade that leads to them. */
export function talkHandlers(deps: TalkDeps): TalkHandlers {
  const { config, log } = deps;
  const calls = config
    ? new WebCalls({
        config,
        clock: deps.clock,
        log,
        ...(deps.connect ? { connect: deps.connect } : {}),
        ...(deps.readKey ? { readKey: deps.readKey } : {}),
        ...(deps.lastLine ? { lastLine: deps.lastLine } : {}),
        ...(deps.timers ? { timers: deps.timers } : {}),
      })
    : null;
  const keyPresent =
    deps.keyPresent ?? (() => (config ? existsSync(config.keyFile) : false));
  const available = () => calls !== null && keyPresent();
  return {
    calls,
    available,
    upgrade(request, server, person, thread, voiceProfile = null) {
      if (!available()) {
        return Response.json(
          { error: 'Voice calls are off: mate has no ElevenLabs key.' },
          { status: 503 },
        );
      }
      const data: TalkSocketData = {
        kind: 'talk',
        person,
        thread,
        voiceProfile,
        call: null,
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
        const { person, thread, voiceProfile } = ws.data;
        ws.data.call = calls.open({
          person,
          thread,
          voiceProfile,
          socket: {
            send: (data) => {
              ws.send(data);
            },
            close: (code, reason) => ws.close(code, reason),
          },
          work: deps.work(person, thread),
          transcript: (role, text) =>
            deps.transcript(person, thread, role, text),
        });
      },
      message(ws, data) {
        const call = ws.data.call;
        if (!call) return;
        if (typeof data === 'string') call.text(data);
        else call.audio(data);
      },
      close(ws) {
        const call = ws.data.call;
        ws.data.call = null;
        call?.end('closed');
      },
    },
  };
}
