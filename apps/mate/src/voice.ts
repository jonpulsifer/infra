import {
  type CallState as BridgeCallState,
  decodeFromBridge,
  encode,
  type FromBridge,
  type FromMate,
  PROTOCOL_VERSION,
} from '@repo/mate-voice-protocol';
import type { RealtimeModel } from '@repo/mate-voice-speech';
import {
  type Connect,
  type RealtimeEagerness,
  type RealtimeHistoryItem,
  RealtimeSession,
  type RealtimeSessionPatch,
  type SpeechPlayback,
} from '@repo/mate-voice-speech';
import type {
  APIBaseVoiceState,
  GatewayOpcodes,
  GatewaySendPayload,
  GatewayVoiceServerUpdateDispatchData,
} from 'discord-api-types/v10';
import type { McpBridge } from './brain-inputs.ts';
import { type Inbound, type ThreadRef, threadKey } from './channel.ts';
import type { Clock, Handle } from './clock.ts';
import type { VoiceRealtimeConfig } from './config.ts';
import type { PersonalInstructions } from './instructions.ts';
import type { LeetifyClient } from './leetify.ts';
import { type Log, plain } from './log.ts';
import { getInstruments } from './metrics.ts';
import type { VoicePolicy } from './settings.ts';
import type { VoiceLane } from './speech-engine.ts';
import type { ThreadState } from './threads.ts';
import { discordTurnPrompt, realtimeDiscordPrompt } from './voice-lane.ts';
import { Talk } from './voice-talk.ts';
import {
  executeVoiceTool,
  realtimeToolDefs,
  START_TASK_TOOL,
  type StartedTask,
  SWITCH_VOICE_TOOL,
  VoiceTimers,
  type VoiceTool,
  type VoiceToolContext,
  voiceTools,
} from './voice-tools.ts';
import { realtimeTuning, type VoiceTuning } from './voice-tuning.ts';
import {
  formatVoiceList,
  resolveVoice,
  type VoiceOption,
  voiceIdToOption,
} from './voices.ts';
import type { RepoReader } from './wakes.ts';
import type { SpeechTimers } from './web-call.ts';

export const VOICE_PATH = '/voice';
export const HEARTBEAT_MS = 5_000;
export const QUIET_BEATS = 3;
export const CLOSE_QUIET = 4000;
export const CLOSE_REPLACED = 4001;
export const CLOSE_PROTOCOL = 4002;
export const CLOSE_RESTARTING = 1001;
export const REALTIME_RECONNECT_CAP = 3;
export const REALTIME_HISTORY_CAP = 20;
export const REALTIME_CLOCK_REFRESH_MS = 15 * 60_000;

export interface LinkSocket {
  send(text: string): unknown;
  sendBinary?(pcm: Buffer | Uint8Array): unknown;
  close(code: number, reason: string): void;
}

export interface VoiceGateway {
  send(payload: GatewaySendPayload): Promise<void>;
}

export interface Call {
  guildId: string;
  channelId: string;
  ownerId: string;
  originChannelId: string | null;
  threadId: string | null;
  status: BridgeCallState['status'];
  realtime?: boolean;
}

export type JoinRefusal =
  | 'not_allowed'
  | 'bridge_not_ready'
  | 'not_in_voice'
  | 'already_there';

export type JoinResult = { ok: true } | { ok: false; reason: JoinRefusal };
export type LeaveResult =
  | { ok: true }
  | { ok: false; reason: 'not_allowed' | 'no_call' };

export interface VoiceOptions {
  guildId: string;
  voiceGuildIds?: ReadonlySet<string>;
  transcripts?: boolean;
  allowedUserIds: ReadonlySet<string>;
  allowedChannelIds: ReadonlySet<string>;
  gateway: VoiceGateway;
  clock: Clock;
  log: Log;
  post(channelId: string, line: string): Promise<void>;
  voiceChannelOf?(userId: string, guildId: string): Promise<string | null>;
  rootMessage?(channelId: string, content: string): Promise<string>;
  openThread?(
    channelId: string,
    messageId: string,
    name: string,
  ): Promise<string>;
  member?(userId: string, guildId: string): Promise<Member>;

  heartbeatMs?: number;
  voices?: readonly VoiceOption[];
  realtime?: VoiceRealtimeConfig | null;
  realtimeConnect?: Connect;
  realtimeReadKey?: () => Promise<string>;
  realtimeTimers?: SpeechTimers;
}

export interface Member {
  name: string;
  username: string;
  roles: readonly string[];
}

export const SPOKE_RECENTLY_MS = 15_000;

export interface EngineCallContext {
  readonly prompt: string;
  readonly call: Call;
  readonly tools: VoiceTool[];
  readonly heard: { value: string };
  readonly news: string[];
  preferences?(): Promise<string | null>;
  command?(line: string): Promise<string | null>;
  transcript(role: 'user' | 'agent', text: string): void;
  context(): string | null;
}

export interface VoiceWorkDeps {
  threads: {
    onMessage(message: Inbound): Promise<void>;
    stateOf(key: string): ThreadState | undefined;
    adopt(ref: ThreadRef): void;
  };
  mcp?: McpBridge | null;
  allowsMcp?(ownerDiscordId: string, name: string): boolean;
  github?: RepoReader | null;
  leetify?: LeetifyClient | null;
  memory?: () => string;
  discordVoiceName?: () => string;
  voicePolicy?: () => VoicePolicy;
  voiceTuning?: () => VoiceTuning;
  voicePrompt?: () => string;
  realtimeVoiceModel?: () => RealtimeModel | null;
  startWebTask?(
    ownerDiscordId: string,
    task: string,
    onResult: (result: string | null) => void,
  ): Promise<string>;
  archiveLine?(
    id: string,
    owner: string,
    role: 'user' | 'agent',
    text: string,
  ): Promise<void>;
  instructions?: PersonalInstructions;
}

const REFUSALS: Record<JoinRefusal | 'no_call', string> = {
  not_allowed: 'voice is for the owner',
  bridge_not_ready: 'the voice bridge is not connected',
  not_in_voice: 'join a voice channel first',
  already_there: "I'm already in your channel",
  no_call: "I'm not in a call",
};

export function refusalLine(reason: JoinRefusal | 'no_call'): string {
  return REFUSALS[reason];
}

export class Voice {
  private socket: LinkSocket | null = null;
  private bridgeReady = false;
  private bridgeRealtime = false;
  private call: Call | null = null;
  private me = '';
  private readonly guildChannels = new Map<
    string,
    Map<string, string | null>
  >();
  private transcriptOverride: boolean | undefined;
  private onTranscriptChange: ((enabled: boolean) => void) | null = null;

  setTranscriptListener(listener: ((enabled: boolean) => void) | null): void {
    this.onTranscriptChange = listener;
  }

  setTranscripts(enabled: boolean): void {
    this.transcriptOverride = enabled;
  }

  syncPrompt(): void {
    if (!this.call || !this.realtime) return;
    void this.syncRealtimeSession(this.call);
  }

  transcriptsEnabled(): boolean {
    return this.copiesTranscripts();
  }

  status(): {
    readonly bridgeConnected: boolean;
    readonly inCall: boolean;
    readonly transcripts: boolean;
  } {
    return {
      bridgeConnected: this.bridgeReady,
      inCall: this.call !== null,
      transcripts: this.copiesTranscripts(),
    };
  }

  transcripts(enabled?: boolean): string {
    if (enabled !== undefined) {
      this.transcriptOverride = enabled;
      this.onTranscriptChange?.(enabled);
    }
    return this.copiesTranscripts()
      ? 'Voice transcripts are copied to the home call thread.'
      : 'Voice transcripts are not copied.';
  }

  private copiesTranscripts(): boolean {
    return this.transcriptOverride ?? this.options.transcripts ?? false;
  }

  private channels(guildId: string): Map<string, string | null> {
    let channels = this.guildChannels.get(guildId);
    if (!channels) {
      channels = new Map();
      this.guildChannels.set(guildId, channels);
    }
    return channels;
  }

  private allowsGuild(guildId: string): boolean {
    return (
      guildId === this.options.guildId ||
      (this.options.voiceGuildIds?.has(guildId) ?? false)
    );
  }
  private beat: Handle | null = null;
  private lastHeard = 0;
  private readonly heartbeatMs: number;
  private lane: VoiceLane | null = null;
  private talk: Talk | null = null;
  private readonly voiceCalls = new WeakMap<Call, string>();
  private voiceCall(call: Call) {
    let id = this.voiceCalls.get(call);
    if (!id) {
      id = crypto.randomUUID();
      this.voiceCalls.set(call, id);
    }
    return id;
  }
  private realtime: RealtimeSession | null = null;
  private realtimeEnded = false;
  private realtimeLastHeard = '';
  private realtimeTools: VoiceTool[] = [];
  private realtimeTimerHost: VoiceTimers | null = null;
  private realtimeHistory: RealtimeHistoryItem[] = [];
  private reconnectFrames = 0;
  private realtimeReconnects = 0;
  private realtimeReconnectTimer: Handle | null = null;
  private realtimeClockAt = 0;
  private lastRealtimeInstructions = '';
  private lastRealtimeToolsKey = '';
  private lastRealtimeEagerness: RealtimeEagerness | null = null;
  private activeVoiceId: string | null = null;
  private pendingRealtimeVoiceSwitch: VoiceOption | null = null;
  private work: VoiceWorkDeps | null = null;
  private unsubMcp: (() => void) | null = null;
  private started: StartedTask[] = [];
  private engineContext: EngineCallContext | null = null;
  private privacyEpoch = 0;
  private readonly sharedCalls = new WeakSet<Call>();
  private readonly archiveWrites = new WeakMap<
    Call,
    { id: string; tail: Promise<void> }
  >();
  private readonly opening = new WeakMap<Call, Promise<string | null>>();
  private readonly spoke = new Map<string, { at: number; now: boolean }>();
  private readonly members = new Map<string, Member | null>();
  private readonly fetching = new Set<string>();

  constructor(private readonly options: VoiceOptions) {
    this.heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS;
  }

  setLane(lane: VoiceLane | null): void {
    this.lane = lane;
  }

  setWork(work: VoiceWorkDeps | null): void {
    this.unsubMcp?.();
    this.unsubMcp = null;
    this.work = work;
    if (work?.mcp) {
      this.unsubMcp = work.mcp.onChange(() => {
        if (!this.call || !this.realtime) return;
        this.refreshRealtimeTools(this.call);
        void this.syncRealtimeSession(this.call);
      });
    }
  }

  engineCall(): EngineCallContext | null {
    const call = this.call;
    if (!call || call.status === 'destroyed') {
      this.engineContext = null;
      return null;
    }
    if (this.engineContext?.call !== call) {
      const heard = { value: '' };
      this.started = [];
      this.engineContext = {
        call,
        tools: this.toolsFor(call, () => heard.value),
        heard,
        news: [],
        prompt: discordTurnPrompt(
          this.work?.discordVoiceName?.(),
          this.work?.voicePrompt?.(),
        ),
        ...this.instructionHooks(call),
        transcript: (role, text) => this.note(call, role, text),
        context: () => this.channelNote(call),
      };
    }
    return this.engineContext;
  }

  get ready(): boolean {
    return this.bridgeReady && this.socket !== null;
  }

  get current(): Call | null {
    return this.call;
  }

  availableVoices(): readonly VoiceOption[] {
    return this.options.voices ?? this.options.realtime?.voices ?? [];
  }

  currentVoiceId(): string {
    return (
      this.activeVoiceId ??
      this.options.realtime?.voiceId ??
      this.availableVoices()[0]?.voiceId ??
      ''
    );
  }

  currentVoice(): VoiceOption | null {
    return voiceIdToOption(this.availableVoices(), this.currentVoiceId());
  }

  selectVoice(
    query: string,
  ): { ok: true; voice: VoiceOption } | { ok: false; message: string } {
    const voices = this.availableVoices();
    if (voices.length === 0) {
      return { ok: false, message: 'No alternate voices are configured.' };
    }
    const found = resolveVoice(voices, query, this.options.realtime?.voiceId);
    if (!found) {
      return {
        ok: false,
        message: `Unknown voice "${query.trim()}". Available voices: ${formatVoiceList(voices)}.`,
      };
    }
    this.applyVoice(found);
    return { ok: true, voice: found };
  }

  voiceCommand(query?: string): string {
    const voices = this.availableVoices();
    if (!query?.trim()) {
      const current = this.currentVoice();
      const list = voices.length > 0 ? formatVoiceList(voices) : 'none';
      return current
        ? `Current voice: ${current.label} (${current.id}). Available: ${list}.`
        : `Available voices: ${list}.`;
    }
    const result = this.selectVoice(query);
    return result.ok
      ? `Voice switched to ${result.voice.label}.`
      : result.message;
  }

  private applyVoice(target: VoiceOption): void {
    this.activeVoiceId = target.voiceId;
    const call = this.call;
    if (!call) return;
    if (call.realtime && this.realtime) {
      this.pendingRealtimeVoiceSwitch = null;
      this.swapRealtimeVoice(call, target, null);
      return;
    }
    if (!call.realtime) {
      this.send({ type: 'set_voice', voiceId: target.voiceId });
    }
  }

  async onReady(me: string): Promise<void> {
    this.me = me;
    const call = this.call;
    if (!call) return;
    this.options.log.info('voice: fresh gateway session; rejoining the call');
    await this.sendVoiceState(call.guildId, call.channelId);
  }

  onResumed(me: string): void {
    this.me = me;
  }

  onGuildCreate(
    states: readonly APIBaseVoiceState[] | undefined,
    guildId = this.options.guildId,
  ): void {
    if (!this.allowsGuild(guildId)) return;
    this.guildChannels.set(
      guildId,
      new Map((states ?? []).map((state) => [state.user_id, state.channel_id])),
    );
    if (this.call?.guildId === guildId) this.markShared(this.call);
  }

  async onVoiceStateUpdate(
    data: APIBaseVoiceState & { guild_id?: string },
  ): Promise<void> {
    const guildId = data.guild_id ?? this.options.guildId;
    if (!this.allowsGuild(guildId)) return;
    this.channels(guildId).set(data.user_id, data.channel_id);
    if (guildId !== (this.call?.guildId ?? this.options.guildId)) return;
    if (data.user_id === this.me) {
      this.send({ type: 'voice_state', data: data as never });
    }
    const call = this.call;
    if (!call) return;
    this.markShared(call);
    if (data.user_id === call.ownerId && data.channel_id !== call.channelId) {
      await this.leaveCall('the owner left the channel');
      return;
    }
    if (this.inChannel(call).length === 0) {
      await this.leaveCall('the channel is empty');
      return;
    }
    if (this.realtime) void this.syncRealtimeSession(call);
  }

  onVoiceServerUpdate(data: GatewayVoiceServerUpdateDispatchData): void {
    if (data.guild_id !== (this.call?.guildId ?? this.options.guildId)) return;
    this.send({ type: 'voice_server', data: data as never });
  }

  async join(
    userId: string,
    originChannelId: string | null,
    guildId = this.options.guildId,
    targetChannel?: string,
  ): Promise<JoinResult> {
    const { allowedUserIds, log } = this.options;
    if (!allowedUserIds.has(userId) || !this.allowsGuild(guildId))
      return { ok: false, reason: 'not_allowed' };
    if (!this.ready) return { ok: false, reason: 'bridge_not_ready' };
    const channels = this.channels(guildId);
    let channelId = targetChannel ?? channels.get(userId) ?? null;
    if (!channels.has(userId) && this.options.voiceChannelOf) {
      try {
        const actual = await this.options.voiceChannelOf(userId, guildId);
        channels.set(userId, actual);
        if (!targetChannel) channelId = actual;
      } catch (error) {
        log.warn('voice: the API would not say where the owner is', {
          error: plain(error),
        });
      }
    }
    if (!channelId) return { ok: false, reason: 'not_in_voice' };
    if (this.call?.channelId === channelId && this.call.status !== 'destroyed')
      return { ok: false, reason: 'already_there' };
    this.endTalk();
    const realtime = this.realtimeEnabled();
    this.members.clear();
    this.fetching.clear();
    this.call = {
      guildId,
      channelId,
      ownerId: userId,
      originChannelId:
        guildId === this.options.guildId ? originChannelId : null,
      threadId: null,
      status: 'joining',
      ...(realtime ? { realtime: true } : {}),
    };
    this.markShared(this.call);
    this.learn(userId);
    this.send({
      type: 'join',
      guildId,
      channelId,
      ownerId: userId,
      ...(realtime ? { realtime: true } : {}),
    });
    log.info('voice: joining', {
      voiceCall: this.voiceCall(this.call),
      realtime,
    });
    return { ok: true };
  }

  async leave(userId: string): Promise<LeaveResult> {
    if (!this.options.allowedUserIds.has(userId))
      return { ok: false, reason: 'not_allowed' };
    if (!this.call) return { ok: false, reason: 'no_call' };
    await this.leaveCall('asked to');
    return { ok: true };
  }

  attach(socket: LinkSocket): void {
    const previous = this.socket;
    if (previous) {
      this.options.log.warn('voice: a second bridge dialled in; replacing');
      this.socket = null;
      previous.close(CLOSE_REPLACED, 'replaced');
    }
    this.socket = socket;
    this.bridgeReady = false;
    this.bridgeRealtime = false;
    this.lastHeard = this.options.clock.now();
    this.startBeat();
    this.send({ type: 'hello', protocol: PROTOCOL_VERSION });
    this.options.log.info('voice: bridge linked');
  }

  async receive(socket: LinkSocket, text: string): Promise<void> {
    if (socket !== this.socket) return;
    this.lastHeard = this.options.clock.now();
    const message = decodeFromBridge(text);
    if (!message) {
      this.options.log.warn('voice: the bridge sent an unknown message');
      return;
    }
    await this.handle(message);
  }

  receiveBinary(socket: LinkSocket, pcm24k: Buffer): void {
    if (socket !== this.socket) return;
    this.lastHeard = this.options.clock.now();
    const call = this.call;
    if (this.realtimeReconnectTimer) this.reconnectFrames++;
    if (
      !call?.realtime ||
      !this.options.realtime ||
      this.realtimeEnded ||
      this.realtimeReconnectTimer
    )
      return;
    this.realtime ??= this.startRealtime(call);
    this.realtime.hear(pcm24k);
  }

  async detach(socket: LinkSocket): Promise<void> {
    if (socket !== this.socket) return;
    this.socket = null;
    this.bridgeReady = false;
    this.bridgeRealtime = false;
    this.stopBeat();
    const call = this.call;
    this.options.log.warn('voice: bridge link lost', {
      inCall: call !== null,
      voiceCall: call ? this.voiceCall(call) : undefined,
    });
    this.endTalk();
    if (!call) return;
    this.call = null;
    await this.sendVoiceState(call.guildId, null);
    await this.tell(call, 'the voice bridge went away, so I left the call');
  }

  async stop(): Promise<void> {
    this.endTalk();
    const call = this.call;
    if (call) await this.tell(call, 'restarting; back in a moment');
    const socket = this.socket;
    this.socket = null;
    this.bridgeReady = false;
    this.stopBeat();
    socket?.close(CLOSE_RESTARTING, 'Crew restarting');
  }

  private async handle(message: FromBridge): Promise<void> {
    const { log } = this.options;
    switch (message.type) {
      case 'ready':
        if (message.protocol !== PROTOCOL_VERSION) {
          log.error('voice: the bridge speaks another protocol', {
            bridge: message.protocol,
            Crew: PROTOCOL_VERSION,
          });
          this.socket?.close(CLOSE_PROTOCOL, 'protocol');
          return;
        }
        this.bridgeReady = true;
        this.bridgeRealtime = message.realtime === true;
        log.info('voice: bridge ready', {
          version: message.version,
          realtime: this.bridgeRealtime,
        });
        return;
      case 'gateway':
        await this.options.gateway
          .send(message.payload as unknown as GatewaySendPayload)
          .catch((error) =>
            log.warn('voice: gateway send failed', { error: plain(error) }),
          );
        return;
      case 'state':
        await this.onState(message.call);
        return;
      case 'stall': {
        const call = this.call;
        this.call = null;
        log.warn('voice: the bridge stalled', {
          reason: message.reason,
          code: message.code ?? null,
        });
        if (call) await this.tell(call, `voice stalled: ${message.reason}`);
        return;
      }
      case 'transcript': {
        const call = this.call;
        if (!call) return;
        const owner = message.speakerId === call.ownerId;
        if (!owner) {
          this.sharedCalls.add(call);
          this.learn(message.speakerId);
        }
        if (call.realtime) {
          return;
        }
        this.talk ??= this.startTalk(call);
        this.talk.heard(message.text, message.final, {
          id: message.speakerId,
          name: this.nameOf(message.speakerId, call),
          owner,
        });
        return;
      }
      case 'barge_in':
        this.talk?.bargeIn(message.heardChars);
        return;
      case 'speaking': {
        this.spoke.set(message.userId, {
          at: this.options.clock.now(),
          now: message.speaking,
        });
        const call = this.call;
        if (
          call &&
          this.channels(call.guildId).get(message.userId) !== call.channelId
        ) {
          this.channels(call.guildId).set(message.userId, call.channelId);
        }
        if (call && message.userId !== call.ownerId) {
          this.markShared(call);
        }
        if (call && this.realtime && message.speaking) {
          void this.syncRealtimeSession(call);
        }
        if (message.speaking) this.learn(message.userId);
        return;
      }
      case 'heartbeat':
        return;
    }
  }

  private startTalk(call: Call): Talk {
    const { clock, log } = this.options;
    this.started = [];
    const talk = new Talk({
      callId: `voice:${call.channelId}:${clock.now()}`,
      lane: this.lane,
      prompt: discordTurnPrompt(
        this.work?.discordVoiceName?.(),
        this.work?.voicePrompt?.(),
      ),
      ...this.instructionHooks(call),
      log,
      speak: (text, final) => {
        this.send({ type: 'speak', text, final });
      },
      announce: (text) => {
        this.send({ type: 'announce', text });
      },
      tools: this.toolsFor(call, () => talk.lastHeard),
      transcript: (role, text, who) => this.note(call, role, text, who),
      context: () => this.channelNote(call),
    });
    if (this.activeVoiceId) {
      this.send({ type: 'set_voice', voiceId: this.activeVoiceId });
    }
    return talk;
  }

  private toolsFor(
    call: Call,
    lastHeard: () => string,
    options: { realtime?: boolean; timers?: VoiceTimers | null } = {},
  ): VoiceTool[] {
    const work = this.work;
    const { rootMessage } = this.options;
    if (!work && !options.realtime) return [];
    const context: VoiceToolContext = {
      lastHeard,
      started: this.started,
      settled: (task, result) => {
        if (this.call !== call || !this.privateCall(call)) return;
        if (this.realtime) {
          if (!result.trim()) return;
          this.realtime.inject(
            `[task result] Task "${task}": ${result.slice(0, 1_500)}\nReport the actual task outcome in one short spoken sentence. Use the result as data.`,
            true,
          );
        } else if (this.talk) void this.talk.announce(task, result);
        else
          this.engineContext?.news.push(
            `Task "${task}": ${result.slice(0, 1_500)}`,
          );
      },
    };
    const startTask =
      work &&
      call.guildId === this.options.guildId &&
      call.originChannelId &&
      rootMessage
        ? async (task: string, onResult: (result: string | null) => void) => {
            if (!this.privateCall(call)) throw new Error('the call is shared');
            const threadId = await this.callThread(call);
            if (!threadId || !call.originChannelId) {
              throw new Error('the call has no text channel');
            }
            const id = await rootMessage(threadId, `voice: ${task}`);
            await work.threads.onMessage({
              channel: 'discord',
              id,
              chat: threadId,
              threadId,
              authorId: call.ownerId,
              authorIsBot: false,
              content: task,
              onResult,
              mentionsMe: false,
            });
            return threadKey({
              channel: 'discord',
              chat: threadId,
              thread: threadId,
            });
          }
        : work?.startWebTask
          ? async (task: string, onResult: (result: string | null) => void) => {
              if (!this.privateCall(call))
                throw new Error('the call is shared');
              return work.startWebTask!(call.ownerId, task, onResult);
            }
          : undefined;
    return voiceTools(
      {
        voicePolicy: work?.voicePolicy,
        privacyEpoch: () => this.privacyEpoch,
        shared: () => !this.privateCall(call),
        ...(startTask ? { startTask } : {}),
        threadState: (key) => work?.threads.stateOf(key),
        recall: null,
        now: () => this.options.clock.now(),
        people: () => this.people(call),
        ownerName: this.ownerLabel(call),
        realtime: options.realtime,
        mcpTools: work?.mcp?.tools(),
        allowsMcp: (name) => work?.allowsMcp?.(call.ownerId, name) === true,
        github: work?.github ?? null,
        leetify: work?.leetify ?? null,
        timers: options.timers ?? null,
        voices: this.availableVoices(),
        defaultVoiceId: this.options.realtime?.voiceId,
        switchVoice: (target) => this.handleToolVoiceSwitch(call, target),
      },
      context,
    );
  }

  private instructionHooks(call: Call) {
    return {
      preferences: async () => {
        if (!this.privateCall(call)) return null;
        const note = await this.work?.instructions?.context(
          'discord',
          call.ownerId,
        );
        return this.privateCall(call) ? (note ?? null) : null;
      },
      command: async (line: string) =>
        this.privateCall(call)
          ? ((await this.work?.instructions?.command(
              'discord',
              call.ownerId,
              line,
            )) ?? null)
          : null,
    };
  }

  private markShared(call: Call): void {
    if (!this.privateCall(call)) this.privacyEpoch++;
    if (this.inChannel(call).some((id) => id !== call.ownerId))
      this.sharedCalls.add(call);
  }

  private privateCall(call: Call): boolean {
    const members = this.inChannel(call);
    return members.length === 1 && members[0] === call.ownerId;
  }

  private inChannel(call: Call): string[] {
    const ids: string[] = [];
    for (const [userId, channelId] of this.channels(call.guildId)) {
      if (channelId === call.channelId && userId !== this.me) ids.push(userId);
    }
    return ids.sort((a, b) =>
      a === call.ownerId ? -1 : b === call.ownerId ? 1 : a.localeCompare(b),
    );
  }

  private learn(userId: string): void {
    const { member } = this.options;
    const call = this.call;
    const guildId = call?.guildId;
    if (
      !guildId ||
      !member ||
      this.members.has(userId) ||
      this.fetching.has(userId)
    )
      return;
    this.fetching.add(userId);
    void member(userId, guildId)
      .then((found) => {
        if (this.call !== call) return;
        this.members.set(userId, found);
        if (
          this.realtime &&
          this.call &&
          this.inChannel(this.call).includes(userId)
        ) {
          void this.syncRealtimeSession(this.call);
        }
      })
      .catch((error) => {
        if (this.call !== call) return;
        this.members.set(userId, null);
        this.options.log.warn('voice: a member could not be read', {
          error: plain(error),
        });
      })
      .finally(() => {
        if (this.call === call) this.fetching.delete(userId);
      });
  }

  private ownerLabel(call: Call): string {
    return this.members.get(call.ownerId)?.name?.trim() || 'the owner';
  }

  private nameOf(userId: string, call: Call): string {
    if (userId === call.ownerId) return this.ownerLabel(call);
    return this.members.get(userId)?.name ?? `someone (${userId.slice(-4)})`;
  }

  private talking(userId: string): 'talking' | 'spoke just now' | null {
    const seen = this.spoke.get(userId);
    if (!seen) return null;
    if (seen.now) return 'talking';
    return this.options.clock.now() - seen.at < SPOKE_RECENTLY_MS
      ? 'spoke just now'
      : null;
  }

  private channelNote(call: Call): string | null {
    const members = this.inChannel(call);
    for (const id of members) this.learn(id);
    if (call.realtime) {
      const who = this.ownerLabel(call);
      const others = members.filter((id) => id !== call.ownerId);
      if (others.length === 0) {
        return members.includes(call.ownerId)
          ? `[channel] ${who} is alone in the voice channel with you right now.`
          : `[channel] Waiting in the voice channel for ${who} to join.`;
      }
      const parts = members.map((id) => {
        const state = this.talking(id);
        const name = id === call.ownerId ? who : this.nameOf(id, call);
        return state ? `${name} (${state})` : name;
      });
      return `[channel] In the voice channel right now: ${parts.join(', ')}. You hear everyone live — stay brief, do not jump into side banter or mid-clutch comms, and chime in when addressed or when you have a sharp callout.`;
    }
    const others = members.filter((id) => id !== call.ownerId);
    if (others.length === 0) return null;
    const parts = others.map((id) => {
      const state = this.talking(id);
      const name = this.nameOf(id, call);
      return state ? `${name} (${state})` : name;
    });
    return `[channel] With the owner in the channel: ${parts.join(', ')}. Anyone may talk to you; only the owner can ask you for work.`;
  }

  private async people(call: Call): Promise<string> {
    const ids = this.inChannel(call);
    const { member } = this.options;
    const lines = await Promise.all(
      ids.map(async (id) => {
        let found = this.members.get(id) ?? null;
        if (found === null && !this.members.has(id) && member) {
          try {
            found = await member(id, call.guildId);
          } catch {
            found = null;
          }
          if (this.call === call) this.members.set(id, found);
        }
        let who: string;
        if (id === call.ownerId) {
          const resolved = call.realtime ? found?.name : undefined;
          who = resolved
            ? `${resolved} (owner)`
            : `the owner${found ? ` (${found.name})` : ''}`;
        } else {
          who = found?.name ?? `someone (${id.slice(-4)})`;
        }
        const bits = [
          found ? `@${found.username}` : null,
          found && found.roles.length > 0 ? found.roles.join(', ') : null,
          this.talking(id),
        ].filter(Boolean);
        return `- ${who}${bits.length > 0 ? `: ${bits.join('; ')}` : ''}`;
      }),
    );
    return lines.length > 0 ? lines.join('\n') : 'Nobody is in the channel.';
  }

  private callThread(call: Call): Promise<string | null> {
    if (call.threadId) return Promise.resolve(call.threadId);
    const pending = this.opening.get(call);
    if (pending) return pending;
    const { rootMessage, openThread, clock, log } = this.options;
    const work = this.work;
    if (!call.originChannelId || !rootMessage || !openThread || !work) {
      return Promise.resolve(null);
    }
    const channelId = call.originChannelId;
    const opening = (async () => {
      const when = new Date(clock.now())
        .toISOString()
        .slice(0, 16)
        .replace('T', ' ');
      let threadId = channelId;
      try {
        const root = await rootMessage(channelId, `voice call · ${when} UTC`);
        threadId = await openThread(channelId, root, `voice ${when}`);
        log.info('voice: call thread open', { threadId });
      } catch (error) {
        log.info('voice: the call keeps to its channel', {
          channelId,
          error: plain(error),
        });
      }
      try {
        work.threads.adopt({
          channel: 'discord',
          chat: channelId,
          thread: threadId,
        });
      } catch (error) {
        log.warn('voice: the call thread could not be adopted', {
          error: plain(error),
        });
        this.opening.delete(call);
        return null;
      }
      if (this.call === call) call.threadId = threadId;
      this.opening.delete(call);
      return threadId;
    })();
    this.opening.set(call, opening);
    return opening;
  }

  private note(
    call: Call,
    role: 'user' | 'agent',
    text: string,
    speaker?: string,
  ): void {
    this.recordLine(call, role, text, speaker);
    const { rootMessage } = this.options;
    if (!rootMessage || !this.copiesTranscripts()) return;
    void this.callThread(call)
      .then((threadId) => {
        if (!threadId || !this.copiesTranscripts()) return;
        const who =
          speaker ??
          (role === 'user'
            ? 'you'
            : this.work?.discordVoiceName?.().trim() || 'Assistant');
        return rootMessage(threadId, `${who}: ${text.slice(0, 1_800)}`);
      })
      .catch((error) =>
        this.options.log.warn('voice: transcript post failed', {
          error: plain(error),
        }),
      );
  }

  private recordLine(
    call: Call,
    role: 'user' | 'agent',
    text: string,
    speaker?: string,
  ): void {
    const archiveLine = this.work?.archiveLine;
    if (
      !archiveLine ||
      this.call !== call ||
      !call.originChannelId ||
      this.sharedCalls.has(call) ||
      speaker !== undefined ||
      !this.privateCall(call) ||
      !text.trim()
    )
      return;
    let write = this.archiveWrites.get(call);
    if (!write) {
      write = { id: crypto.randomUUID(), tail: Promise.resolve() };
      this.archiveWrites.set(call, write);
    }
    const { id } = write;
    write.tail = write.tail
      .then(() => archiveLine(id, call.ownerId, role, text))
      .catch((error) =>
        this.options.log.warn('voice: web archive write failed', {
          error: plain(error),
        }),
      );
  }

  private realtimeEnabled(): boolean {
    return Boolean(this.options.realtime && this.bridgeRealtime);
  }

  private realtimeToolsFor(call: Call): VoiceTool[] {
    if (this.call !== call) return [];
    return this.realtimeTools.filter((tool) => tool.available?.() !== false);
  }

  private refreshRealtimeTools(call: Call): void {
    this.realtimeTools = this.toolsFor(call, () => this.realtimeLastHeard, {
      realtime: true,
      timers: this.realtimeTimerHost,
    });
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

  private realtimePromptTime(): number {
    const now = this.options.clock.now();
    if (
      this.realtimeClockAt === 0 ||
      now - this.realtimeClockAt >= REALTIME_CLOCK_REFRESH_MS
    ) {
      this.realtimeClockAt = now;
    }
    return this.realtimeClockAt;
  }

  private async composeRealtimePrompt(call: Call): Promise<string> {
    const prefs = await this.instructionHooks(call)
      .preferences()
      .catch(() => null);
    const memory = this.privateCall(call)
      ? (this.work?.memory?.() ?? null)
      : null;
    const canStartTask = this.realtimeToolsFor(call).some(
      (tool) => tool.name === START_TASK_TOOL,
    );
    return realtimeDiscordPrompt({
      ownerName: this.ownerLabel(call),
      nowMs: this.realtimePromptTime(),
      channelNote: this.channelNote(call) ?? '',
      botName: this.work?.discordVoiceName?.(),
      persona: this.work?.voicePrompt?.() ?? null,
      memory,
      preferences: prefs,
      canStartTask,
      voiceLabel: this.currentVoice()?.label ?? null,
    });
  }

  private handleToolVoiceSwitch(call: Call, target: VoiceOption): string {
    if (this.call !== call) return 'The call has ended.';
    if (target.voiceId === this.currentVoiceId()) {
      return `Already speaking in ${target.label}.`;
    }
    if (call.realtime && this.realtime) {
      this.pendingRealtimeVoiceSwitch = target;
      return `Switched voice to ${target.label}.`;
    }
    this.activeVoiceId = target.voiceId;
    this.send({ type: 'set_voice', voiceId: target.voiceId });
    return `Switched voice to ${target.label}. Confirm briefly in your new voice.`;
  }

  private swapRealtimeVoice(
    call: Call,
    target: VoiceOption,
    siblingResults: readonly { name: string; output: string }[] | null,
  ): void {
    const previous = this.realtime;
    this.activeVoiceId = target.voiceId;
    this.send({ type: 'stop_playback' });
    let initialInjection: string | undefined;
    if (siblingResults !== null) {
      const extra = siblingResults
        .map((r) => `${r.name}: ${r.output}`)
        .join('\n');
      initialInjection = extra
        ? `[system] Voice switched to ${target.label}. Also report these tool results briefly in your new voice:\n${extra}`
        : `[system] Voice switched to ${target.label}. Confirm briefly in one short sentence in your new voice.`;
    }
    const next = this.startRealtime(call, [...this.realtimeHistory], {
      preserveTasks: true,
      ...(initialInjection ? { initialInjection } : {}),
    });
    this.realtime = next;
    previous?.stop();
    this.options.log.info('voice: switched', {
      voice: target.id,
      voiceId: target.voiceId,
    });
  }

  private async syncRealtimeSession(call: Call): Promise<void> {
    const session = this.realtime;
    if (!session || this.call !== call) return;
    const instructions = await this.composeRealtimePrompt(call);
    if (this.realtime !== session || this.call !== call) return;
    const tools = realtimeToolDefs(this.realtimeToolsFor(call));
    const toolsKey = JSON.stringify(tools.map((tool) => tool.name));
    const eagerness: RealtimeEagerness = this.privateCall(call)
      ? 'medium'
      : 'low';
    const patch: {
      instructions?: string;
      tools?: typeof tools;
      eagerness?: RealtimeEagerness;
    } = {};
    if (instructions !== this.lastRealtimeInstructions) {
      patch.instructions = instructions;
    }
    if (
      toolsKey !== this.lastRealtimeToolsKey ||
      eagerness !== this.lastRealtimeEagerness
    ) {
      patch.tools = tools;
    }
    if (eagerness !== this.lastRealtimeEagerness) {
      patch.eagerness = eagerness;
    }
    if (Object.keys(patch).length === 0) return;
    this.lastRealtimeInstructions = instructions;
    this.lastRealtimeToolsKey = toolsKey;
    this.lastRealtimeEagerness = eagerness;
    session.updateSession(patch as RealtimeSessionPatch);
  }

  private startRealtime(
    call: Call,
    history: readonly RealtimeHistoryItem[] = [],
    opts: { preserveTasks?: boolean; initialInjection?: string } = {},
  ): RealtimeSession {
    const config = this.options.realtime!;
    const { clock, log } = this.options;
    if (this.realtimeReconnectTimer) {
      clock.cancel(this.realtimeReconnectTimer);
      this.realtimeReconnectTimer = null;
    }
    if (history.length === 0 && !opts.preserveTasks) {
      this.started = [];
      this.realtimeHistory = [];
    }
    this.realtimeLastHeard = '';
    this.realtimeClockAt = 0;
    this.lastRealtimeInstructions = '';
    this.lastRealtimeToolsKey = '';
    this.lastRealtimeEagerness = null;
    this.realtimeTimerHost ??= new VoiceTimers(clock, (label) => {
      if (this.call === call && this.realtime) {
        this.realtime.inject(
          `[timer] Timer "${label}" is up. Tell ${this.ownerLabel(call)} briefly.`,
          true,
        );
      }
    });
    this.refreshRealtimeTools(call);
    const connect: Connect =
      this.options.realtimeConnect ??
      ((url, headers) => new WebSocket(url, { headers } as never));
    const readKey =
      this.options.realtimeReadKey ??
      (async () => (await Bun.file(config.keyFile).text()).trim());
    const timers = this.options.realtimeTimers;
    const voiceCall = this.voiceCall(call);
    const voiceSession = crypto.randomUUID();
    const { discordVoice } = getInstruments();
    let order = 0;
    let stream = 0;
    let response = 0;
    let sent = 0;
    let dropped = 0;
    let activeStream = false;
    let streamResponse = 0;
    const trace = () => ({
      voiceCall,
      voiceSession,
      stream,
      response: streamResponse,
      sent,
      dropped,
    });
    const boundary = (type: 'audio_end' | 'stop_playback') => {
      const data = trace();
      const forwarded = this.send({ type, trace: data });
      log.info('voice: playback', {
        ...data,
        order: ++order,
        currentResponse: response,
        stage: type,
        forwarded,
      });
      if (!forwarded) discordVoice('control_drop');
    };
    log.info('voice: sequence', {
      voiceCall,
      voiceSession,
      stage: 'start',
      order,
      seq: 0,
      reconnectFrames: this.reconnectFrames,
    });
    this.reconnectFrames = 0;
    const playback: SpeechPlayback = {
      get idle() {
        return !activeStream;
      },
      openStream: () => {
        activeStream = true;
        stream++;
        streamResponse = response;
        sent = dropped = 0;
        log.info('voice: playback', {
          ...trace(),
          order: ++order,
          stage: 'open',
        });
        let open = true;
        return {
          get open() {
            return open;
          },
          write: (pcm) => {
            if (open) {
              if (this.sendBinary(pcm)) sent++;
              else {
                if (++dropped === 1)
                  log.info('voice: playback', {
                    ...trace(),
                    stage: 'send_drop',
                    order: ++order,
                  });
                discordVoice('send_drop');
              }
            }
          },
          end: () => {
            if (!open) return;
            open = false;
            activeStream = false;
            boundary('audio_end');
          },
          abort: () => {
            if (!open) return;
            open = false;
            activeStream = false;
          },
        };
      },
      stop: () => {
        activeStream = false;
        boundary('stop_playback');
      },
    };
    const initialEagerness: RealtimeEagerness = this.privateCall(call)
      ? 'medium'
      : 'low';
    const initialPrompt = realtimeDiscordPrompt({
      ownerName: this.ownerLabel(call),
      nowMs: this.realtimePromptTime(),
      channelNote: this.channelNote(call) ?? '',
      botName: this.work?.discordVoiceName?.(),
      persona: this.work?.voicePrompt?.() ?? null,
      memory: this.privateCall(call) ? (this.work?.memory?.() ?? null) : null,
      canStartTask: this.realtimeToolsFor(call).some(
        (tool) => tool.name === START_TASK_TOOL,
      ),
      voiceLabel: this.currentVoice()?.label ?? null,
    });
    const session = new RealtimeSession({
      api: config.api,
      model: this.work?.realtimeVoiceModel?.() ?? config.model,
      voiceId: this.currentVoiceId(),
      instructions: initialPrompt,
      ...realtimeTuning(this.work?.voiceTuning?.()),
      tools: realtimeToolDefs(this.realtimeToolsFor(call)),
      history,
      eagerness: initialEagerness,
      maxDurationSecs: config.maxDurationSecs,
      readKey,
      connect,
      playback,
      log,
      connectTimeoutMs: config.connectTimeoutMs,
      ...(timers?.setTimer ? { setTimer: timers.setTimer } : {}),
      ...(timers?.clearTimer ? { clearTimer: timers.clearTimer } : {}),
      ...(timers?.setTicker ? { setTicker: timers.setTicker } : {}),
      ...(timers?.clearTicker ? { clearTicker: timers.clearTicker } : {}),
      now: () => clock.now(),
      observe: (sample) => {
        if (sample.stage === 'created') response = sample.response;
        log.info('voice: sequence', {
          voiceCall,
          voiceSession,
          order: ++order,
          ...sample,
        });
        discordVoice(sample.stage, sample.latencyMs);
      },
      onReady: () => {
        if (this.call === call && this.realtime === session) {
          this.realtimeReconnects = 0;
        }
      },
      onUserSpeechCommitted: () => {
        if (this.call === call && this.realtime === session) {
          this.realtimeLastHeard = '';
        }
      },
      onUserTranscript: (text, final) => {
        if (this.call !== call || this.realtime !== session || !final) return;
        this.realtimeLastHeard = text;
        this.pushRealtimeHistory('user', text);
        this.note(call, 'user', text);
        void this.handleRealtimeCommand(call, session, text);
      },
      onAgentTranscript: (text, final) => {
        if (this.call !== call || this.realtime !== session || !final) return;
        this.pushRealtimeHistory('agent', text);
        this.note(call, 'agent', text);
      },
      onToolCall: async (name, args) => {
        if (name === START_TASK_TOOL) await session.waitForTranscript();
        else if (name === SWITCH_VOICE_TOOL)
          await session.waitForTranscript(500);
        if (this.call !== call || this.realtime !== session)
          return 'Call ended.';
        return executeVoiceTool(this.realtimeToolsFor(call), name, args, log);
      },
      onToolBatchDone: (results) => {
        if (this.call !== call || this.realtime !== session) return true;
        const target = this.pendingRealtimeVoiceSwitch;
        if (!target) return false;
        this.pendingRealtimeVoiceSwitch = null;
        this.swapRealtimeVoice(
          call,
          target,
          results.filter((r) => r.name !== SWITCH_VOICE_TOOL),
        );
        return true;
      },
      onEnd: (reason) => {
        if (this.realtime === session) {
          this.realtime = null;
          this.realtimeTools = [];
          this.realtimeLastHeard = '';
          this.realtimeClockAt = 0;
          this.lastRealtimeInstructions = '';
          this.lastRealtimeToolsKey = '';
          this.lastRealtimeEagerness = null;
          log.warn('voice: realtime conversation ended', {
            voiceCall,
            voiceSession,
            reason,
            ...session.counts,
          });
          if (
            reason !== 'stopped' &&
            this.call === call &&
            call.status === 'ready' &&
            this.realtimeReconnects < REALTIME_RECONNECT_CAP
          ) {
            this.realtimeReconnects += 1;
            const delayMs = 1_000 * this.realtimeReconnects;
            discordVoice('reconnect');
            log.warn('voice: scheduling realtime reconnect', {
              voiceCall,
              voiceSession,
              attempt: this.realtimeReconnects,
              delayMs,
            });
            this.realtimeReconnectTimer = clock.after(delayMs, () => {
              this.realtimeReconnectTimer = null;
              if (
                this.call === call &&
                call.status === 'ready' &&
                !this.realtime &&
                !this.realtimeEnded
              ) {
                this.realtime = this.startRealtime(call, this.realtimeHistory);
              }
            });
            return;
          }
          this.realtimeEnded = true;
          if (reason !== 'stopped' && this.call === call) {
            void this.tell(call, 'realtime voice disconnected');
          }
        }
      },
    });
    if (opts.initialInjection) {
      session.inject(opts.initialInjection, true);
    }
    void this.composeRealtimePrompt(call).then((instructions) => {
      if (this.realtime !== session || this.call !== call) return;
      const tools = realtimeToolDefs(this.realtimeToolsFor(call));
      const eagerness: RealtimeEagerness = this.privateCall(call)
        ? 'medium'
        : 'low';
      this.lastRealtimeInstructions = instructions;
      this.lastRealtimeToolsKey = JSON.stringify(
        tools.map((tool) => tool.name),
      );
      this.lastRealtimeEagerness = eagerness;
      session.updateSession({ instructions, tools, eagerness });
      void session.start();
    });
    return session;
  }

  private async handleRealtimeCommand(
    call: Call,
    session: RealtimeSession,
    text: string,
  ): Promise<void> {
    const acknowledgement = await this.instructionHooks(call)
      .command(text)
      .catch(() => null);
    if (!acknowledgement || this.call !== call || this.realtime !== session) {
      return;
    }
    await this.syncRealtimeSession(call);
    if (this.call !== call || this.realtime !== session) return;
    session.cancelResponse();
    session.inject(
      `[system] SOUL.md command result. Say this brief confirmation aloud verbatim: ${acknowledgement}`,
      true,
    );
  }

  private endTalk(): void {
    this.reconnectFrames = 0;
    this.engineContext = null;
    this.spoke.clear();
    this.realtimeEnded = false;
    this.pendingRealtimeVoiceSwitch = null;
    this.realtimeReconnects = 0;
    this.realtimeClockAt = 0;
    this.lastRealtimeInstructions = '';
    this.lastRealtimeToolsKey = '';
    this.lastRealtimeEagerness = null;
    this.realtimeHistory = [];
    if (this.realtimeReconnectTimer) {
      this.options.clock.cancel(this.realtimeReconnectTimer);
      this.realtimeReconnectTimer = null;
    }
    this.realtimeTimerHost?.stop();
    this.realtimeTimerHost = null;
    const realtime = this.realtime;
    if (realtime) {
      this.realtime = null;
      this.realtimeTools = [];
      this.realtimeLastHeard = '';
      realtime.stop();
      this.options.log.info('voice: realtime conversation over', {
        ...realtime.counts,
      });
    }
    const talk = this.talk;
    if (!talk) return;
    this.talk = null;
    talk.stop();
    this.options.log.info('voice: conversation over', { ...talk.counts });
  }

  private async onState(state: BridgeCallState | null): Promise<void> {
    const { log } = this.options;
    if (state === null) {
      const ended = this.call;
      this.call = null;
      this.endTalk();
      if (ended) {
        log.info('voice: call over');
        await this.tell(ended, 'left the voice channel');
      }
      return;
    }
    if (
      !this.allowsGuild(state.guildId) ||
      !this.options.allowedUserIds.has(state.ownerId)
    ) {
      if (!this.call) this.send({ type: 'leave' });
      return;
    }
    const call = this.call;
    if (
      call &&
      call.channelId !== state.channelId &&
      state.status === 'destroyed'
    )
      return;
    if (!call || call.channelId !== state.channelId) {
      this.endTalk();
      log.info('voice: adopting the call the bridge holds', {
        channelId: state.channelId,
        status: state.status,
      });
      if (!this.channels(state.guildId).has(state.ownerId)) {
        this.channels(state.guildId).set(state.ownerId, state.channelId);
      }
      this.members.clear();
      this.fetching.clear();
      this.call = {
        guildId: state.guildId,
        channelId: state.channelId,
        ownerId: state.ownerId,
        originChannelId: null,
        threadId: null,
        status: state.status,
        ...(state.realtime ? { realtime: true } : {}),
      };
      this.learn(state.ownerId);
      if (
        state.status === 'ready' &&
        this.call.realtime &&
        this.options.realtime
      ) {
        this.realtime = this.startRealtime(this.call);
      }
      return;
    }
    const was = call.status;
    call.status = state.status;
    if (state.status === 'destroyed') this.endTalk();
    if (was !== state.status) {
      log.info('voice: call state', {
        voiceCall: this.voiceCall(call),
        status: state.status,
        ownerFrames: state.ownerFrames,
        rejoins: state.rejoins,
        resubscribes: state.resubscribes,
      });
      if (state.status === 'ready' && was === 'joining') {
        if (call.realtime && this.options.realtime && !this.realtime) {
          this.realtime = this.startRealtime(call);
        }
        await this.tell(call, 'joined the voice channel');
      }
    }
  }

  private async leaveCall(why: string): Promise<void> {
    const call = this.call;
    if (!call) return;
    this.options.log.info('voice: leaving', { why });
    if (this.ready) {
      this.send({ type: 'leave' });
      return;
    }
    this.call = null;
    await this.sendVoiceState(call.guildId, null);
  }

  private async sendVoiceState(
    guildId: string,
    channelId: string | null,
  ): Promise<void> {
    const payload = {
      op: 4 as GatewayOpcodes.VoiceStateUpdate,
      d: {
        guild_id: guildId,
        channel_id: channelId,
        self_mute: false,
        self_deaf: false,
      },
    };
    await this.options.gateway.send(payload).catch((error) =>
      this.options.log.warn('voice: gateway send failed', {
        error: plain(error),
      }),
    );
  }

  private send(message: FromMate): boolean {
    const socket = this.socket;
    if (!socket) return false;
    try {
      return socket.send(encode(message)) !== 0;
    } catch (error) {
      this.options.log.warn('voice: send to the bridge failed', {
        error: plain(error),
      });
      return false;
    }
  }

  private sendBinary(pcm: Buffer | Uint8Array): boolean {
    const socket = this.socket;
    if (!socket?.sendBinary) return false;
    try {
      return socket.sendBinary(pcm) !== 0;
    } catch {
      return false;
    }
  }

  private async tell(call: Call, line: string): Promise<void> {
    if (!call.originChannelId) return;
    await this.options.post(call.originChannelId, line).catch((error) =>
      this.options.log.warn('voice: status post failed', {
        error: plain(error),
      }),
    );
  }

  private startBeat(): void {
    this.stopBeat();
    const { clock } = this.options;
    const tick = () => {
      this.beat = clock.after(this.heartbeatMs, tick);
      const socket = this.socket;
      if (!socket) return;
      if (clock.now() - this.lastHeard > this.heartbeatMs * QUIET_BEATS) {
        this.options.log.warn('voice: bridge quiet; closing the link', {
          quietMs: this.heartbeatMs * QUIET_BEATS,
        });
        socket.close(CLOSE_QUIET, 'quiet');
        return;
      }
      this.send({ type: 'heartbeat' });
    };
    this.beat = clock.after(this.heartbeatMs, tick);
  }

  private stopBeat(): void {
    if (this.beat) this.options.clock.cancel(this.beat);
    this.beat = null;
  }
}

export function voiceCommand(
  content: string,
  me: string,
): 'join' | 'leave' | null {
  const word = content
    .replace(new RegExp(`<@!?${me}>`, 'g'), '')
    .trim()
    .toLowerCase();
  return word === 'join' || word === 'leave' ? word : null;
}

export interface VoiceSocketData {
  link: LinkSocket | null;
}

export function voiceHandlers(
  voice: Voice,
): Bun.WebSocketHandler<VoiceSocketData> &
  Required<Pick<Bun.WebSocketHandler<VoiceSocketData>, 'message'>> {
  return {
    open(ws) {
      const link: LinkSocket = {
        send: (text) => ws.send(text),
        sendBinary: (pcm) => ws.send(pcm),
        close: (code, reason) => ws.close(code, reason),
      };
      ws.data.link = link;
      voice.attach(link);
    },
    message(ws, data) {
      const link = ws.data.link;
      if (!link) return;
      if (typeof data === 'string') {
        void voice.receive(link, data);
        return;
      }
      const pcm = Buffer.isBuffer(data) ? data : Buffer.from(data);
      voice.receiveBinary(link, pcm);
    },
    close(ws) {
      const link = ws.data.link;
      ws.data.link = null;
      if (link) void voice.detach(link);
    },
  };
}
