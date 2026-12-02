/**
 * mate's side of the voice bridge. mate stays the only gateway session: the
 * bridge dials mate's `/voice` WebSocket, asks for each gateway send through
 * it, and mate relays the bot's own voice state and the voice server update
 * back. At most one call is open, in the voice channel the owner is in.
 *
 * mate leaves when the owner leaves the channel, when the channel empties,
 * and when the bridge goes quiet; the bridge leaves on its own when mate is
 * gone for too long.
 */
import {
  type CallState as BridgeCallState,
  decodeFromBridge,
  encode,
  type FromBridge,
  type FromMate,
  PROTOCOL_VERSION,
} from '@repo/mate-voice-protocol';
import type {
  APIBaseVoiceState,
  GatewayOpcodes,
  GatewaySendPayload,
  GatewayVoiceServerUpdateDispatchData,
} from 'discord-api-types/v10';
import type { Clock, Handle } from './clock.ts';
import type { PersonalInstructions } from './instructions.ts';
import { type Log, plain } from './log.ts';
import type { RecallSource } from './recall.ts';
import type { VoiceLane } from './speech-engine.ts';
import { type Inbound, type ThreadRef, threadKey } from './surface.ts';
import type { ThreadState } from './threads.ts';
import { Talk } from './voice-talk.ts';
import {
  type StartedTask,
  type VoiceTool,
  type VoiceToolContext,
  voiceTools,
} from './voice-tools.ts';

export const VOICE_PATH = '/voice';
/** The bridge beats at the same cadence; three missed beats end the link. */
export const HEARTBEAT_MS = 5_000;
export const QUIET_BEATS = 3;
/** Codes mate closes the link with. */
export const CLOSE_QUIET = 4000;
export const CLOSE_REPLACED = 4001;
export const CLOSE_PROTOCOL = 4002;
export const CLOSE_RESTARTING = 1001;

/** One bridge connection, as mate sees it. */
export interface LinkSocket {
  send(text: string): void;
  close(code: number, reason: string): void;
}

export interface VoiceGateway {
  /** Sends a payload on the shard that holds mate's guild. */
  send(payload: GatewaySendPayload): Promise<void>;
}

export interface Call {
  guildId: string;
  channelId: string;
  ownerId: string;
  /** The text channel the join came from, where status lines go. */
  originChannelId: string | null;
  /** The call's thread in that channel, opened at the first spoken turn. */
  threadId: string | null;
  status: BridgeCallState['status'];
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
  transcriptReplies?: boolean;
  allowedUserIds: ReadonlySet<string>;
  /** The text channels a call's words and work may go to; voice channels are not gated. */
  allowedChannelIds: ReadonlySet<string>;
  gateway: VoiceGateway;
  clock: Clock;
  log: Log;
  /** A status line for the humans in the text channel the call came from. */
  post(channelId: string, line: string): Promise<void>;
  /**
   * Where a member is, asked of the API when the gateway has not said: a
   * resumed session replays no GUILD_CREATE, so the map starts cold.
   */
  voiceChannelOf?(userId: string, guildId: string): Promise<string | null>;
  /** Posts a message in a text channel or thread and resolves to its id. */
  rootMessage?(channelId: string, content: string): Promise<string>;
  /** Opens a thread off a message and resolves to the thread's id. */
  openThread?(
    channelId: string,
    messageId: string,
    name: string,
  ): Promise<string>;
  /** A guild member's names and roles, for who is in the channel. */
  member?(userId: string, guildId: string): Promise<Member>;
  heartbeatMs?: number;
}

export interface Member {
  /** The display name in the guild. */
  name: string;
  username: string;
  roles: readonly string[];
}

/** How long after their last packet someone still counts as talking. */
export const SPOKE_RECENTLY_MS = 15_000;

/** What the Speech Engine path gets of a call, per reply. */
export interface EngineCallContext {
  readonly call: Call;
  readonly tools: VoiceTool[];
  /** The owner's last words, set before each reply. */
  readonly heard: { value: string };
  /** Results of work started from the call, told on the next turn. */
  readonly news: string[];
  preferences?(): Promise<string | null>;
  command?(line: string): Promise<string | null>;
  transcript(role: 'user' | 'agent', text: string): void;
  /** A line about the channel, before the owner's latest words; null for nothing to say. */
  context(): string | null;
}

/** mate's threads, for work started from a call; given once they are built. */
export interface VoiceWorkDeps {
  threads: {
    onMessage(message: Inbound): Promise<void>;
    stateOf(key: string): ThreadState | undefined;
    /** Registers the call's thread, so a message in it needs no mention. */
    adopt(ref: ThreadRef): void;
  };
  recall: RecallSource | null;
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
  private call: Call | null = null;
  private me = '';
  /** Who is in which voice channel of the guild, from the gateway. */
  private readonly guildChannels = new Map<
    string,
    Map<string, string | null>
  >();
  private transcriptOverride: boolean | undefined;

  transcriptReplies(enabled?: boolean): string {
    if (enabled !== undefined) this.transcriptOverride = enabled;
    return (this.transcriptOverride ?? this.options.transcriptReplies)
      ? 'Spoken replies are copied to the home call thread.'
      : 'Spoken replies are not copied.';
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
  /** The brain's voice lane, known once mate has built its models. */
  private lane: VoiceLane | null = null;
  /** The conversation of the current call, once the bridge hears. */
  private talk: Talk | null = null;
  private work: VoiceWorkDeps | null = null;
  /** Work started from the current call, by thread key. */
  private started: StartedTask[] = [];
  private engineContext: EngineCallContext | null = null;
  /** The call's thread being opened, so two first lines open one thread. */
  private readonly opening = new WeakMap<Call, Promise<string | null>>();
  /** Who transmitted when, from the bridge; the owner included. */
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
    this.work = work;
  }

  /**
   * The call's tools and gates for the Speech Engine path, where the
   * transcript comes whole from ElevenLabs: `heard` is set to the owner's
   * last words before each reply, and `news` holds results to tell.
   */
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

  /** The bot user, known at READY. On a fresh identify a held call is rejoined. */
  async onReady(me: string): Promise<void> {
    this.me = me;
    const call = this.call;
    if (!call) return;
    this.options.log.info('voice: fresh gateway session; rejoining the call');
    await this.sendVoiceState(call.guildId, call.channelId);
  }

  /** The bot user, learnt from the API when the session resumed without a READY. */
  onResumed(me: string): void {
    this.me = me;
  }

  /** The guild's voice states as GUILD_CREATE lists them. */
  onGuildCreate(
    states: readonly APIBaseVoiceState[] | undefined,
    guildId = this.options.guildId,
  ): void {
    if (!this.allowsGuild(guildId)) return;
    this.guildChannels.set(
      guildId,
      new Map((states ?? []).map((state) => [state.user_id, state.channel_id])),
    );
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
    if (data.user_id === call.ownerId && data.channel_id !== call.channelId) {
      await this.leaveCall('the owner left the channel');
      return;
    }
    if (this.inChannel(call).length === 0) {
      await this.leaveCall('the channel is empty');
    }
  }

  onVoiceServerUpdate(data: GatewayVoiceServerUpdateDispatchData): void {
    if (data.guild_id !== (this.call?.guildId ?? this.options.guildId)) return;
    this.send({ type: 'voice_server', data: data as never });
  }

  /** Puts mate in the voice channel the user is in. */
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
    if (
      !targetChannel &&
      !channels.has(userId) &&
      this.options.voiceChannelOf
    ) {
      try {
        channelId = await this.options.voiceChannelOf(userId, guildId);
        channels.set(userId, channelId);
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
    this.call = {
      guildId,
      channelId,
      ownerId: userId,
      originChannelId:
        guildId === this.options.guildId ? originChannelId : null,
      threadId: null,
      status: 'joining',
    };
    this.send({ type: 'join', guildId, channelId, ownerId: userId });
    log.info('voice: joining', { channelId });
    return { ok: true };
  }

  async leave(userId: string): Promise<LeaveResult> {
    if (!this.options.allowedUserIds.has(userId))
      return { ok: false, reason: 'not_allowed' };
    if (!this.call) return { ok: false, reason: 'no_call' };
    await this.leaveCall('asked to');
    return { ok: true };
  }

  /** A bridge connected; a second one replaces the first. */
  attach(socket: LinkSocket): void {
    const previous = this.socket;
    if (previous) {
      this.options.log.warn('voice: a second bridge dialled in; replacing');
      this.socket = null;
      previous.close(CLOSE_REPLACED, 'replaced');
    }
    this.socket = socket;
    this.bridgeReady = false;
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

  /** The bridge's socket closed, by either side. */
  async detach(socket: LinkSocket): Promise<void> {
    if (socket !== this.socket) return;
    this.socket = null;
    this.bridgeReady = false;
    this.stopBeat();
    const call = this.call;
    this.options.log.warn('voice: bridge link lost', { inCall: call !== null });
    this.endTalk();
    if (!call) return;
    // The bridge cannot ask for the leave any more, so mate sends it itself.
    this.call = null;
    await this.sendVoiceState(call.guildId, null);
    await this.tell(call, 'the voice bridge went away, so I left the call');
  }

  /** mate is restarting: the bridge keeps the call for the next process. */
  async stop(): Promise<void> {
    this.endTalk();
    const call = this.call;
    if (call) await this.tell(call, 'restarting; back in a moment');
    const socket = this.socket;
    this.socket = null;
    this.bridgeReady = false;
    this.stopBeat();
    socket?.close(CLOSE_RESTARTING, 'mate restarting');
  }

  private async handle(message: FromBridge): Promise<void> {
    const { log } = this.options;
    switch (message.type) {
      case 'ready':
        if (message.protocol !== PROTOCOL_VERSION) {
          log.error('voice: the bridge speaks another protocol', {
            bridge: message.protocol,
            mate: PROTOCOL_VERSION,
          });
          this.socket?.close(CLOSE_PROTOCOL, 'protocol');
          return;
        }
        this.bridgeReady = true;
        log.info('voice: bridge ready', { version: message.version });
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
        // Anyone in the channel may talk to mate; who they are rides along,
        // and only the owner's words reach a tool.
        const owner = message.speakerId === call.ownerId;
        if (!owner) this.learn(message.speakerId);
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
        // A resumed gateway session lists no voice states, so someone who
        // was already in the channel is unknown until they move; a packet
        // from them is proof enough that they are here.
        const call = this.call;
        if (call && !this.channels(call.guildId).has(message.userId))
          this.channels(call.guildId).set(message.userId, call.channelId);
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
    let talk: Talk;
    talk = new Talk({
      callId: `voice:${call.channelId}:${clock.now()}`,
      lane: this.lane,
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
    return talk;
  }

  private toolsFor(call: Call, lastHeard: () => string): VoiceTool[] {
    const work = this.work;
    const { rootMessage } = this.options;
    if (!work || call.guildId !== this.options.guildId) return [];
    const context: VoiceToolContext = {
      lastHeard,
      started: this.started,
      settled: (task, result) => {
        if (this.call !== call || !this.privateCall(call)) return;
        if (this.talk) void this.talk.announce(task, result);
        else
          this.engineContext?.news.push(
            `Task "${task}": ${result.slice(0, 1_500)}`,
          );
      },
    };
    return voiceTools(
      {
        startTask: async (task, onResult) => {
          if (!this.privateCall(call)) throw new Error('the call is shared');
          const threadId = await this.callThread(call);
          if (!threadId || !call.originChannelId || !rootMessage) {
            throw new Error('the call has no text channel');
          }
          const id = await rootMessage(threadId, `voice: ${task}`);
          // The thread is adopted, so the owner's message in it runs a turn.
          // A message in a thread is addressed by the thread, as Discord
          // delivers it, so the marks on it land.
          await work.threads.onMessage({
            surface: 'discord',
            id,
            channelId: threadId,
            threadId,
            authorId: call.ownerId,
            authorIsBot: false,
            content: task,
            onResult,
            mentionsMe: false,
          });
          return threadKey({
            surface: 'discord',
            channelId: threadId,
            id: threadId,
          });
        },
        threadState: (key) => work.threads.stateOf(key),
        recall: work.recall,
        now: () => this.options.clock.now(),
        people: () => this.people(call),
      },
      context,
    ).map((tool) =>
      tool.name === 'channel_members'
        ? tool
        : {
            ...tool,
            execute: (args) =>
              this.privateCall(call)
                ? tool.execute(args)
                : Promise.resolve(
                    'That tool is available when the owner is alone.',
                  ),
          },
    );
  }

  /** Everyone in the call's channel but mate, the owner first. */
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
    const guildId = this.call?.guildId;
    if (
      !guildId ||
      !member ||
      this.members.has(userId) ||
      this.fetching.has(userId)
    )
      return;
    this.fetching.add(userId);
    void member(userId, guildId)
      .then((found) => this.members.set(userId, found))
      .catch((error) => {
        this.members.set(userId, null);
        this.options.log.warn('voice: a member could not be read', {
          error: plain(error),
        });
      })
      .finally(() => this.fetching.delete(userId));
  }

  private nameOf(userId: string, call: Call): string {
    if (userId === call.ownerId) return 'the owner';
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

  /**
   * A line for the lane when others are in the channel: who they are and
   * who is talking, by name. Nothing when it is just the owner.
   */
  private channelNote(call: Call): string | null {
    const others = this.inChannel(call).filter((id) => id !== call.ownerId);
    if (others.length === 0) return null;
    for (const id of others) this.learn(id);
    const parts = others.map((id) => {
      const state = this.talking(id);
      const name = this.nameOf(id, call);
      return state ? `${name} (${state})` : name;
    });
    return `[channel] With the owner in the channel: ${parts.join(', ')}. Anyone may talk to you; only the owner can ask you for work.`;
  }

  /** The channel_members tool's answer. */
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
          this.members.set(id, found);
        }
        const who =
          id === call.ownerId
            ? `the owner${found ? ` (${found.name})` : ''}`
            : (found?.name ?? `someone (${id.slice(-4)})`);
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

  /**
   * The call's thread in the text channel the join came from, opened once
   * at the first spoken line and registered with the threads, so work from
   * the call runs in it and the words of the call are kept there.
   */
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
        // A join from inside a thread, or from a voice channel's own chat:
        // Discord opens no thread there, so the call keeps to that channel.
        log.info('voice: the call keeps to its channel', {
          channelId,
          error: plain(error),
        });
      }
      try {
        work.threads.adopt({ surface: 'discord', channelId, id: threadId });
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

  /** A line of the call, in its thread. Never throws. */
  private note(
    call: Call,
    role: 'user' | 'agent',
    text: string,
    speaker?: string,
  ): void {
    const { rootMessage } = this.options;
    if (
      !rootMessage ||
      (role === 'agent' &&
        !(this.transcriptOverride ?? this.options.transcriptReplies))
    )
      return;
    void this.callThread(call)
      .then((threadId) => {
        if (!threadId) return;
        const who = speaker ?? (role === 'user' ? 'you' : 'mate');
        return rootMessage(threadId, `${who}: ${text.slice(0, 1_800)}`);
      })
      .catch((error) =>
        this.options.log.warn('voice: transcript post failed', {
          error: plain(error),
        }),
      );
  }

  private endTalk(): void {
    this.engineContext = null;
    this.spoke.clear();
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
    // The old call's last state, when a join replaced it on the bridge.
    if (
      call &&
      call.channelId !== state.channelId &&
      state.status === 'destroyed'
    )
      return;
    if (!call || call.channelId !== state.channelId) {
      // The bridge held a call across a mate restart.
      this.endTalk();
      log.info('voice: adopting the call the bridge holds', {
        channelId: state.channelId,
        status: state.status,
      });
      this.call = {
        guildId: state.guildId,
        channelId: state.channelId,
        ownerId: state.ownerId,
        originChannelId: null,
        threadId: null,
        status: state.status,
      };
      return;
    }
    const was = call.status;
    call.status = state.status;
    if (state.status === 'destroyed') this.endTalk();
    if (was !== state.status) {
      log.info('voice: call state', {
        status: state.status,
        ownerFrames: state.ownerFrames,
        rejoins: state.rejoins,
        resubscribes: state.resubscribes,
      });
      if (state.status === 'ready' && was === 'joining')
        await this.tell(call, 'joined the voice channel');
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
      socket.send(encode(message));
      return true;
    } catch (error) {
      this.options.log.warn('voice: send to the bridge failed', {
        error: plain(error),
      });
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
        // Bun reports the close back through `detach`; a fake may not.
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

/** `join` or `leave` when a message to mate is only that word. */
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

/** Bun's handlers for the `/voice` upgrade. */
export function voiceHandlers(
  voice: Voice,
): Bun.WebSocketHandler<VoiceSocketData> {
  return {
    open(ws) {
      const link: LinkSocket = {
        send: (text) => ws.send(text),
        close: (code, reason) => ws.close(code, reason),
      };
      ws.data.link = link;
      voice.attach(link);
    },
    message(ws, data) {
      const link = ws.data.link;
      if (!link || typeof data !== 'string') return;
      void voice.receive(link, data);
    },
    close(ws) {
      const link = ws.data.link;
      ws.data.link = null;
      if (link) void voice.detach(link);
    },
  };
}
