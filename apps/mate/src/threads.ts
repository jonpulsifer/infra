import {
  type Brain,
  type BrainSession,
  BrainUnavailable,
  TurnAbandoned,
  type TurnContext,
} from './brain-port.ts';
import {
  type AddOptions,
  type Canvas,
  type Channel,
  type ChannelName,
  type Inbound,
  type InboundDropReason,
  type Mark,
  type MessageRef,
  type Notice,
  type Outcome,
  type Person,
  type ReplyAuthor,
  type ThreadRef,
  type ToolCall,
  threadKey,
} from './channel.ts';
import type { Clock, Handle } from './clock.ts';
import type { Config } from './config.ts';
import {
  narrowEnginePolicy,
  narrowGithubPolicy,
  narrowSitePolicy,
} from './github-policy.ts';
import { resolveTurnIdentity } from './identity.ts';
import type { PersonalInstructions } from './instructions.ts';
import type { TeardownReason, TurnIdentityContext } from './lease.ts';
import {
  type EffectivePrincipalLimits,
  effectiveProfileTurnsPerDay,
  effectiveTurnsPerThread,
  resolvePrincipalLimits,
  type SessionLimitsSettings,
} from './limits.ts';
import { type Log, plain } from './log.ts';
import {
  type Instruments,
  inboundIgnored,
  lazyInstruments,
  type StoreOp,
} from './metrics.ts';
import {
  DAY_SPENT,
  GAVE_UP_WAITING,
  HARNESS_FAILED,
  NEVER_STARTED,
  NOT_A_PERSON,
  NOTHING_TO_STOP,
  PERSON_DAY_SPENT,
  PROFILE_CEILING,
  PROFILE_GONE,
  PROFILE_PLACE,
  PROFILE_UNKNOWN,
  RECORD_GONE,
  RECOVERING_WORKSPACE,
  RESTARTED,
  RESUMING,
  RUNS_AS,
  SANDBOX_RELEASED,
  SANDBOX_SNAPSHOTTED,
  SANDBOX_SUSPENDED,
  SESSION_PAUSED,
  STORE_DOWN,
  THREAD_CLOSED,
  THREAD_SPENT,
  TURN_WAITING,
  UNDELIVERED,
  UNRUN,
} from './notices.ts';
import { type PersonEntry, personalChatFor, WEB_ME } from './people.ts';
import {
  AUTOMATION_CONCURRENCY,
  authorizationId,
  LANES,
  type Lane,
  laneOf,
  type Profile,
  profileTag,
  runProfile,
  strayTag,
  sweepable,
} from './profiles.ts';
import { Progress } from './progress.ts';
import { EDIT_CADENCE_MS, Reply, RUN_GRACE_MS } from './reply.ts';
import type { PromptResult } from './sandbox.ts';
import type { SessionStreams } from './session-stream.ts';
import { storedModel } from './stored-model.ts';
import { chatAddress } from './team-chat.ts';
import { teamTurn } from './team-recovery.ts';
import { canRunThreadProfile, threadProfile } from './thread-access.ts';
import type {
  AutomationOrigin,
  MemberStore,
  QueuedPrompt,
  ThreadRow,
  ThreadRowPatch,
  ThreadStore,
  TurnMark,
  TurnTraceStore,
} from './thread-store.ts';
import { assignmentPost, replayPreamble } from './transcript.ts';
import type { Wakes } from './wakes.ts';

export type { Inbound };

export interface Start {
  readonly ref: ThreadRef;
  readonly profile: string;
  readonly asker: string;
  readonly text: string;
  readonly automation?: AutomationOrigin;
}

export type ThreadState =
  | 'new'
  | 'waiting'
  | 'opening'
  | 'idle'
  | 'turn'
  | 'releasing'
  | 'closed'
  | 'rehydrating';

export interface ThreadInput extends Inbound {
  readonly crewOwner?: true;
  readonly authorize?: (row: ThreadRow) => Promise<boolean>;
}

interface Prompt {
  readonly crewOwner?: true;
  readonly authorize?: ThreadInput['authorize'];
  durable?: boolean;
  recovered?: QueuedPrompt;
  readonly human?: boolean;
  readonly rex?: Inbound['rex'];
  text: string;
  raw: string;
  authorId: string;
  message: MessageRef;
  readonly asked: string | null;
  readonly model?: string;
  readonly effort?: ThreadRow['effort'];
  readonly image?: Inbound['image'];
  readonly images?: Inbound['images'];
  readonly onResult?: NonNullable<Inbound['onResult']>;
}

function promptData(prompt: Prompt | QueuedPrompt) {
  const { text, raw, authorId, message, asked, model, effort, image, images } =
    prompt;
  return { text, raw, authorId, message, asked, model, effort, image, images };
}

interface Thread {
  key: string;
  ref: ThreadRef;
  channel: Channel;
  profile: Profile;
  state: ThreadState;
  row: ThreadRow | null;
  automationOrigin?: AutomationOrigin;
  session: BrainSession | null;
  pending: Prompt[];
  writes?: Promise<void>;
  cancellation?: number;
  turns: number;
  quiet: Handle | null;
  progress: Progress | null;
  replay: boolean;
  stopRequested: boolean;
  marks: Promise<void>;
  task: Promise<void> | null;
  restoreAttempts: number;
  removed: boolean;
  unrun: boolean;
}

export const THREAD_NAME_MAX = 100;
export const MAX_RESUMES = 2;
export const RESTORE_RETRY_MS = 30_000;
export const RESTORE_ATTEMPTS = 10;
export const DRAIN_MS = 20_000;
export const ABANDON_MS = 8_000;
export const ABANDON_WAIT_MS = 3_000;
const DAY_MS = 86_400_000;

function holdsSlot(thread: Thread): boolean {
  return (
    thread.state === 'opening' ||
    thread.state === 'turn' ||
    (thread.state === 'rehydrating' && Boolean(thread.row?.turn))
  );
}

export interface CommandContext {
  readonly channel: Channel;
  readonly thread: ThreadRef;
  readonly authorId: string;
}

export interface Command {
  run(context: CommandContext): Promise<void>;
}

export interface Commands {
  parse(text: string): Command | null;
}

export type ThreadsConfig = Pick<
  Config,
  'quietMs' | 'maxTurnsPerThread' | 'maxTurnsPerDay' | 'maxConcurrent'
>;

export interface ThreadsDeps {
  opencodeRetired?: boolean;
  channels: readonly Channel[];
  brain: Brain;
  store: ThreadStore;
  members?: Pick<MemberStore, 'get'>;
  spaces?: () => readonly string[];
  storeReady?: Promise<void>;
  accepting?: () => boolean;
  inherited?: readonly ThreadRef[];
  clock: Clock;
  log: Log;
  config: ThreadsConfig;
  editCadenceMs?: number;
  runGraceMs?: number;
  progressCadenceMs?: number;
  metrics?: Instruments;
  commands?: Commands;
  profiles?: ReadonlyMap<string, Profile>;
  defaultProfile: () => string;
  wakes?: Pick<Wakes, 'cancel'> | null;
  instructions?: PersonalInstructions;
  streams?: SessionStreams;
  traces?: TurnTraceStore;
  authorName?: (channel: ChannelName, authorId: string) => string | undefined;
  resolveAuthor?: (
    channel: ChannelName,
    authorId: string,
  ) => PersonEntry | undefined;
  limits?: () => SessionLimitsSettings;
  identityDomain?: string;
}

export function buildThreadTurnContext(
  thread: {
    readonly profile: Profile;
    readonly row?: ThreadRow | null;
    readonly automationOrigin?: AutomationOrigin;
  },
  humanLogin: string | null,
  humanName: string | null,
  domain: string | undefined,
  coordinatorName?: string,
): TurnIdentityContext {
  const automation = thread.automationOrigin ?? thread.row?.automationOrigin;
  const { profile } = thread;
  const resolvedAutomation = automation
    ? { id: automation.id, slug: automation.slug, name: automation.title }
    : thread.row?.automationId
      ? {
          id: thread.row.automationId,
          slug: thread.row.automationSlug,
          name: thread.row.topic?.title ?? thread.row.automationId,
        }
      : null;
  const identity = resolveTurnIdentity({
    domain,
    agentId: authorizationId(profile),
    agentName: coordinatorName ?? profile.team?.coordinatorName ?? profile.id,
    automation: resolvedAutomation,
    humanLogin,
    humanName,
  });
  const githubPolicy = profile.githubPolicy
    ? narrowGithubPolicy(profile.githubPolicy, automation?.githubPolicy)
    : automation?.githubPolicy;
  const siteAccess = automation?.siteAccess
    ? narrowSitePolicy(profile.siteAccess ?? {}, automation.siteAccess)
    : profile.siteAccess;
  const enginePolicy = automation?.enginePolicy
    ? narrowEnginePolicy(
        profile.enginePolicy ?? {
          role: 'viewer',
        },
        automation.enginePolicy,
      )
    : profile.enginePolicy;
  return {
    identity,
    ...(githubPolicy ? { githubPolicy } : {}),
    ...(siteAccess ? { siteAccess } : {}),
    ...(enginePolicy ? { enginePolicy } : {}),
  };
}

export const STOP_WORD = 'stop';

export function stripMention(content: string, me: string): string {
  return content
    .replace(new RegExp(`<@!?${me}>`, 'g'), '')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

export function threadName(content: string, me: string): string {
  const first = stripMention(content, me).split('\n')[0]?.trim() ?? '';
  if (!first) return 'Crew';
  return first.length > THREAD_NAME_MAX
    ? `${first.slice(0, THREAD_NAME_MAX - 1)}…`
    : first;
}

function misplaced(stray: string): string {
  return `${PROFILE_PLACE} start the message with +${stray}`;
}

function keeps(profile: string, asked: string): string {
  return `${RUNS_AS} ${profile} — a thread keeps the agent it opened with; start a new thread for +${asked}`;
}

export function ceilingRefusal(asked: string, _ceiling: string): string {
  return `${PROFILE_CEILING} +${asked}`;
}

export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

function platformMessageTime(
  channel: ChannelName,
  id: string,
  fallbackMs: number,
): string {
  let ms = fallbackMs;
  if (channel === 'discord' && /^\d{15,22}$/.test(id)) {
    ms = Number(BigInt(id) >> 22n) + 1_420_070_400_000;
  } else if (channel === 'slack' && /^\d+\.\d+$/.test(id)) {
    ms = Number(id) * 1_000;
  }
  return new Date(ms).toISOString();
}

export class Threads {
  private readonly threads = new Map<string, Thread>();
  private readonly channels = new Map<ChannelName, Channel>();
  private readonly waiting: Record<Lane, string[]> = {
    interactive: [],
    automation: [],
  };
  private readonly dayTurns: number[] = [];
  private readonly backlog: (() => Promise<void>)[] = [];
  private readonly inheritedTold = new Set<string>();
  private readonly recalling = new Map<
    string,
    Promise<ThreadRow | undefined>
  >();
  private readonly refused = new Map<string, string>();
  private readonly metrics: Instruments;
  private readonly profiles: ReadonlyMap<string, Profile>;
  private readonly retiringAgents = new Set<string>();

  private hydrating = 0;
  private storeUp = false;
  private draining = false;
  private quiesced = false;
  private readonly forgetting: Record<Lane, number> = {
    interactive: 0,
    automation: 0,
  };

  constructor(private readonly deps: ThreadsDeps) {
    this.metrics = deps.metrics ?? lazyInstruments();
    this.profiles = deps.profiles ?? new Map<string, Profile>();
    if (!deps.storeReady) void this.byDefault;
    for (const channel of deps.channels) {
      this.channels.set(channel.name, channel);
    }
    void deps.storeReady?.then(() => {
      this.storeUp = true;
    });
  }

  private get defaultAgent(): Profile | undefined {
    if (this.deps.accepting?.() === false) return undefined;
    return this.profiles.get(this.deps.defaultProfile());
  }

  private get byDefault(): Profile {
    const id = this.deps.defaultProfile();
    const profile = this.profiles.get(id);
    if (!profile) throw new Error(`no profile ${id}`);
    return profile;
  }

  stateOf(key: string): ThreadState | undefined {
    return this.threads.get(key)?.state;
  }

  busyAgent(id: string): boolean {
    return [...this.threads.values()].some(
      (thread) =>
        holdsSlot(thread) &&
        (thread.profile.id === id ||
          thread.profile.team?.coordinator === id ||
          thread.pending[0]?.asked === id),
    );
  }

  async withAgentPaused<T>(id: string, action: () => Promise<T>): Promise<T> {
    this.retiringAgents.add(id);
    try {
      return await action();
    } finally {
      this.retiringAgents.delete(id);
    }
  }

  get waitingIds(): readonly string[] {
    return [...this.waiting.interactive, ...this.waiting.automation];
  }

  get channelNames(): ChannelName[] {
    return [...this.channels.keys()];
  }

  adopt(ref: ThreadRef): void {
    if (this.refused.has(threadKey(ref))) return;
    const channel = this.channels.get(ref.channel);
    if (channel && this.defaultAgent) this.ensure(channel, ref);
  }

  async add(channel: Channel, options: AddOptions = {}): Promise<void> {
    this.channels.set(channel.name, channel);
    if (options.rehydrate ?? true) await this.rehydrate(channel.name);
  }

  async rehydrate(only?: ChannelName): Promise<void> {
    if (!this.defaultAgent) {
      this.retryRehydrate(only);
      return;
    }
    const { store, log } = this.deps;
    this.hydrating += 1;
    try {
      let rows: ThreadRow[];
      try {
        rows = await store.list({ state: 'open', channel: only });
      } catch (error) {
        log.warn('rehydrate could not list the threads; it runs again', {
          channel: only ?? null,
          error: plain(error),
        });
        this.metrics.storeFailed('rows');
        this.retryRehydrate(only);
        return;
      }
      const restoring: Thread[] = [];
      for (const row of rows) {
        const channel = this.channels.get(row.ref.channel);
        if (!channel) continue;
        if (this.retiringAgents.has(row.profile)) continue;
        const declared = this.profiles.get(row.profile);
        if (!declared) {
          log.error('a thread names a profile this Crew does not declare', {
            threadId: row.ref.thread,
            profile: row.profile,
          });
          continue;
        }
        const profile = runProfile(declared, row.automationId);
        const thread = this.ensure(channel, row.ref, profile);
        if (thread.state !== 'new') {
          log.warn('rehydrate skipped a thread already in motion', {
            threadId: thread.ref.thread,
            state: thread.state,
          });
          continue;
        }
        thread.profile = profile;
        thread.row = row;
        if (row.ref.channel === 'web' && !row.archived && !row.automationId) {
          const seen = new Set([row.turn?.message.id]);
          for (const item of row.queued ?? []) {
            if (seen.has(item.message.id)) continue;
            seen.add(item.message.id);
            thread.pending.push({
              ...promptData(item),
              model:
                storedModel(item.model ?? null, this.deps.opencodeRetired) ??
                undefined,
              human: true,
              durable: true,
              recovered: item,
            });
          }
        }
        thread.turns = row.turns;
        thread.unrun = profile.mode === 'job' && row.turns === 0 && !row.turn;
        this.to(thread, 'rehydrating');
        restoring.push(thread);
      }
      const known = new Set(rows.map((row) => row.key));
      for (const ref of this.deps.inherited ?? []) {
        if (only && ref.channel !== only) continue;
        const key = threadKey(ref);
        if (known.has(key) || this.inheritedTold.has(key)) continue;
        this.inheritedTold.add(key);
        void this.restarted(ref);
      }
      void this.restore(restoring);
    } finally {
      this.hydrating -= 1;
      if (this.hydrating === 0) {
        for (const deliver of this.backlog.splice(0)) {
          await deliver();
        }
      }
    }
  }

  async start({
    ref,
    profile: id,
    asker,
    text,
    automation,
  }: Start): Promise<boolean> {
    const channel = this.channels.get(ref.channel);
    if (
      !channel?.allowedChannelIds.has(ref.chat) ||
      !channel.allowedUserIds.has(asker)
    ) {
      throw new Error('a start has no authorized destination or owner');
    }
    const declared = this.profiles.get(id);
    if (
      !declared ||
      declared.team ||
      this.retiringAgents.has(id) ||
      (!automation && declared.mode === 'interactive')
    ) {
      throw new Error(`a start runs an automation or job profile, not ${id}`);
    }
    const profile = runProfile(declared, automation?.id);
    if (
      automation &&
      (ref.channel !== 'web' ||
        this.beyond(
          channel,
          this.person(channel, asker),
          declared,
          undefined,
          true,
        ))
    ) {
      throw new Error('the automation has no authorized profile');
    }
    if (this.draining || this.quiesced)
      throw new Error('Crew is shutting down');
    const thread = this.ensure(channel, ref, profile);
    if (thread.row || thread.pending.length > 0 || thread.state !== 'new') {
      return false;
    }
    if (await this.deps.store.get(thread.key)) return false;
    thread.profile = profile;
    if (automation) thread.automationOrigin = automation;
    const row = await this.deps.store.open(
      ref,
      profile.id,
      channel.person?.(asker)?.id ?? null,
      automation,
    );
    thread.row = row;
    thread.turns = row.turns;
    await channel.post(ref, assignmentPost(text)).catch((error) =>
      this.deps.log.warn('the assignment could not be posted', {
        threadId: ref.thread,
        error: plain(error),
      }),
    );
    if (thread.pending.length > 0 || thread.state !== 'new') return false;
    this.accept(thread, {
      text,
      raw: text,
      authorId: asker,
      asked: null,
      message: { chat: ref.chat, id: ref.thread },
    });
    return true;
  }

  async onMessage(message: ThreadInput): Promise<void> {
    const { log } = this.deps;
    const channel = this.channels.get(message.channel);
    if (!channel || message.authorIsBot) return;
    if (message.authorId === channel.me) return;
    if (!channel.allowedUserIds.has(message.authorId)) return;
    if (!this.defaultAgent) {
      const line = 'Crew’s agent roster is unavailable. Try again shortly.';
      if (message.mentionsMe || message.threadId) {
        await this.say(
          channel,
          {
            channel: channel.name,
            chat: message.chat,
            thread: message.threadId ?? message.chat,
          },
          line,
        );
      }
      message.onResult?.(line);
      return;
    }
    if (this.hydrating > 0) {
      if (message.channel !== 'web') {
        this.backlog.push(() => this.onMessage(message));
        return;
      }
      return new Promise<void>((resolve, reject) => {
        this.backlog.push(() => this.onMessage(message).then(resolve, reject));
      });
    }
    const stripped =
      channel.name === 'web'
        ? message.content.trim()
        : stripMention(message.content, channel.me);
    const tag = profileTag(stripped);
    const prompt: Prompt = {
      human: true,
      authorize: message.authorize,
      ...(message.crewOwner ? { crewOwner: true } : {}),
      text: tag ? tag.text : stripped,
      raw: message.content,
      ...(message.rex ? { rex: message.rex } : {}),
      authorId: message.authorId,
      message: { chat: message.chat, id: message.id },
      asked: tag?.id ?? null,
      ...(message.effort ? { effort: message.effort } : {}),
      ...(message.model ? { model: message.model } : {}),
      ...(message.image ? { image: message.image } : {}),
      ...(message.images ? { images: message.images } : {}),
      ...(message.onResult ? { onResult: message.onResult } : {}),
    };
    const stray = tag ? null : strayTag(prompt.text, this.profiles.keys());
    const command = this.deps.commands?.parse(prompt.text) ?? null;
    const inside: ThreadRef | null = message.threadId
      ? {
          channel: channel.name,
          chat: message.chat,
          thread: message.threadId,
        }
      : null;
    const refusal = inside && this.refused.get(threadKey(inside));
    if (inside && refusal) {
      await this.refuse(channel, inside, prompt.message, refusal);
      prompt.onResult?.(refusal);
      return;
    }
    const recalled = inside
      ? (this.threads.get(threadKey(inside)) ??
        (await this.recall(channel, inside)))
      : undefined;
    if (typeof recalled === 'string' && inside) {
      await this.refuse(channel, inside, prompt.message, recalled);
      prompt.onResult?.(recalled);
      return;
    }
    const known = typeof recalled === 'string' ? undefined : recalled;
    if (
      known ||
      (message.mentionsMe && channel.allowedChannelIds.has(message.chat))
    ) {
      const line = await this.deps.instructions?.command(
        channel.name,
        message.authorId,
        stripped,
      );
      if (line) {
        const destination = inside ?? {
          channel: channel.name,
          chat: message.chat,
          thread: channel.name === 'discord' ? message.chat : message.id,
        };
        await this.say(channel, destination, line);
        message.onResult?.(line);
        return;
      }
    }
    if (known) {
      const stopping = prompt.text.trim().toLowerCase() === STOP_WORD;
      const checked =
        known.row && (known.profile.personalChat || stopping || command)
          ? this.checkedProfile(known, message.authorId)
          : null;
      const line =
        typeof checked === 'string'
          ? checked
          : this.knownRefusal(known, tag?.id ?? null, stray);
      if (line) {
        this.mark(known, [prompt.message], 'failed');
        await this.say(known.channel, known.ref, line);
        prompt.onResult?.(line);
        return;
      }
      if (stopping) {
        await this.stop(known, true);
        return;
      }
      if (command) this.command(command, known, message.authorId);
      else if (
        channel.name === 'web' &&
        known.row?.state === 'open' &&
        !known.row.automationId &&
        !prompt.onResult
      ) {
        await this.queueWeb(known, prompt);
      } else this.accept(known, prompt);
      return;
    }
    if (!message.mentionsMe) {
      this.ignored(message, 'no-mention');
      prompt.onResult?.(NEVER_STARTED);
      return;
    }
    if (!channel.allowedChannelIds.has(message.chat)) {
      this.ignored(message, 'channel');
      return;
    }
    const person = this.person(channel, message.authorId);
    if (
      (!person &&
        (this.deps.resolveAuthor ||
          channel.person ||
          this.byDefault.personalChat)) ||
      (person &&
        !personalChatFor(person, this.profiles) &&
        this.profiles.get(person.profile)?.mode !== 'interactive')
    ) {
      const line = person ? `${PROFILE_GONE} ${person.profile}` : NOT_A_PERSON;
      await this.say(
        channel,
        inside ?? {
          channel: channel.name,
          chat: message.chat,
          thread: message.id,
        },
        line,
      );
      prompt.onResult?.(line);
      return;
    }
    let profile =
      personalChatFor(person, this.profiles) ??
      (person && this.profiles.get(person.profile)) ??
      this.byDefault;
    let line: string | null = null;
    if (stray) line = misplaced(stray);
    else if (tag) {
      const asked = this.profiles.get(tag.id);
      if (asked?.personalChat)
        profile = personalChatFor(person, this.profiles)!;
      else if (asked?.mode === 'interactive') profile = asked;
      else line = this.unknown(tag.id);
    }
    let ref: ThreadRef;
    try {
      ref = await channel.openThread(
        message,
        threadName(message.content, channel.me),
      );
    } catch (error) {
      log.warn('thread create failed', {
        channel: channel.name,
        channelId: message.chat,
        messageId: message.id,
        error: plain(error),
      });
      this.ignored(message, 'thread-create');
      return;
    }
    if (line) {
      if (message.threadId && ref.thread === message.threadId) {
        await this.refuse(channel, ref, prompt.message, line);
        return;
      }
      const key = threadKey(ref);
      this.refused.set(key, line);
      const early = this.threads.get(key);
      if (early && !early.row && early.pending.length === 0) {
        this.threads.delete(key);
      }
      await this.refuse(channel, ref, prompt.message, line);
      await channel.archive?.(ref).catch((error) =>
        log.warn('archive failed', {
          threadId: ref.thread,
          error: plain(error),
        }),
      );
      return;
    }
    const thread = this.ensure(channel, ref, profile);
    if (!thread.row && thread.pending.length === 0) thread.profile = profile;
    if (command) this.command(command, thread, message.authorId);
    else this.accept(thread, prompt);
  }

  private async recall(
    channel: Channel,
    inside: ThreadRef,
  ): Promise<Thread | string | undefined> {
    const key = threadKey(inside);
    let lookup = this.recalling.get(key);
    if (!lookup) {
      lookup = this.deps.store
        .get(key)
        .finally(() => this.recalling.delete(key));
      this.recalling.set(key, lookup);
    }
    let row: ThreadRow | undefined;
    try {
      row = await lookup;
    } catch (error) {
      this.metrics.storeFailed('rows');
      this.deps.log.warn('a thread row could not be read', {
        threadId: inside.thread,
        error: plain(error),
      });
      return undefined;
    }
    const held = this.threads.get(key);
    if (held || !row) return held;
    const declared = this.profiles.get(row.profile);
    if (!declared) return `${PROFILE_GONE} ${row.profile}`;
    const thread = this.ensure(
      channel,
      row.ref,
      runProfile(declared, row.automationId),
    );
    thread.row = row;
    thread.turns = row.turns;
    return thread;
  }

  private ignored(message: Inbound, reason: InboundDropReason): void {
    inboundIgnored(
      this.metrics,
      this.deps.log,
      {
        channel: message.channel,
        chat: message.chat,
        threadId: message.threadId,
        messageId: message.id,
      },
      reason,
    );
  }

  private knownRefusal(
    thread: Thread,
    asked: string | null,
    stray: string | null,
  ): string | null {
    const loaded = Boolean(thread.row);
    if (stray && !(loaded && thread.profile.id === stray)) {
      return misplaced(stray);
    }
    if (!asked) return null;
    if (this.profiles.get(asked)?.mode !== 'interactive') {
      return this.unknown(asked);
    }
    if (loaded && thread.profile.id !== asked) {
      return keeps(thread.profile.id, asked);
    }
    return null;
  }

  private unknown(asked: string): string {
    const chat = [...this.profiles.values()]
      .filter((profile) => profile.mode === 'interactive')
      .map((profile) => `+${chatAddress(profile.id)}`)
      .join(', ');
    return `${PROFILE_UNKNOWN} +${asked} — open one with ${chat}`;
  }

  private async refuse(
    channel: Channel,
    ref: ThreadRef,
    message: MessageRef,
    line: string,
  ): Promise<void> {
    await this.say(channel, ref, line);
    await channel.mark?.(message, 'failed').catch((error) =>
      this.deps.log.warn('a message could not be marked', {
        threadId: ref.thread,
        mark: 'failed',
        error: plain(error),
      }),
    );
  }

  private async say(
    channel: Channel,
    ref: ThreadRef,
    line: string,
  ): Promise<void> {
    await channel.post(ref, line).catch((error) =>
      this.deps.log.warn('message failed', {
        threadId: ref.thread,
        error: plain(error),
      }),
    );
  }

  private command(command: Command, thread: Thread, authorId: string): void {
    void command
      .run({ channel: thread.channel, thread: thread.ref, authorId })
      .catch((error) =>
        this.deps.log.warn('a command failed', {
          threadId: thread.ref.thread,
          error: plain(error),
        }),
      );
  }

  async onStop(
    key: string,
    userId: string,
    ack: () => Promise<void>,
  ): Promise<void> {
    const { log } = this.deps;
    await ack().catch((error) =>
      log.warn('stop ack failed', { threadId: key, error: plain(error) }),
    );
    const thread = this.threads.get(key);
    if (!thread?.channel.allowedUserIds.has(userId)) return;
    if (typeof this.checkedProfile(thread, userId) === 'string') return;
    await this.stop(thread, false);
  }

  private async stop(thread: Thread, say: boolean): Promise<void> {
    const running = thread.state === 'turn';
    if (running) thread.stopRequested = true;
    let clear: Promise<void> | undefined;
    if (thread.ref.channel === 'web') {
      thread.cancellation = (thread.cancellation ?? 0) + 1;
      this.drop(thread, undefined, false);
      clear = this.serialize(thread, async () => {
        if (
          thread.row?.queued?.length &&
          !(await this.patch(thread, { queued: [] }))
        )
          throw new Error(STORE_DOWN);
      });
    }
    const [work, cancelled] = await Promise.all([
      thread.session && (running || thread.state === 'idle')
        ? this.deps.brain.cancel(thread.session)
        : false,
      this.deps.wakes?.cancel(thread.ref),
      clear,
    ]);
    if (say && !running && !work && !cancelled) {
      await this.say(thread.channel, thread.ref, NOTHING_TO_STOP);
    }
  }

  async wake({ ref, asker, text }: Omit<Start, 'profile'>): Promise<boolean> {
    const channel = this.channels.get(ref.channel);
    if (!channel?.allowedUserIds.has(asker)) return false;
    if (this.draining || this.quiesced) {
      throw new Error('Crew is shutting down');
    }
    const thread =
      this.threads.get(threadKey(ref)) ?? (await this.recall(channel, ref));
    if (
      typeof thread === 'string' ||
      !thread?.row ||
      thread.removed ||
      this.refreshAccess(thread, asker)
    )
      return false;
    if (ref.channel === 'web' && !(await this.deps.store.touchChat(thread.key)))
      return false;
    await this.say(channel, ref, text);
    this.accept(thread, {
      text,
      raw: text,
      authorId: asker,
      asked: null,
      message: { chat: ref.chat, id: ref.thread },
    });
    return true;
  }

  async post(ref: ThreadRef, text: string): Promise<void> {
    const channel = this.channels.get(ref.channel);
    if (channel) await this.say(channel, ref, text);
  }

  async onThreadArchived(ref: ThreadRef): Promise<void> {
    const thread = this.threads.get(threadKey(ref));
    if (!thread) return;
    if (thread.state === 'idle') {
      await this.release(thread, 'archived', { line: null, archive: true });
    } else if (thread.state === 'waiting') {
      await this.leaveQueue(thread, 'archived');
      await this.endProgress(thread, null);
    }
  }

  async onThreadDeleted(ref: ThreadRef): Promise<void> {
    const { brain, store, log } = this.deps;
    const key = threadKey(ref);
    const thread = this.threads.get(key);
    if (!thread) return;
    this.threads.delete(key);
    thread.removed = true;
    const held = holdsSlot(thread);
    const lane = laneOf(thread.profile);
    if (held) this.forgetting[lane] += 1;
    this.disarmQuiet(thread);
    await this.endProgress(thread, null);
    this.unqueue(key);
    this.report();
    try {
      await brain.forget(ref);
    } finally {
      if (held) this.forgetting[lane] -= 1;
    }
    await store
      .delete(key)
      .catch((error) => this.storeFailed(thread, 'rows', error));
    if (held) this.pumpWaiting();
    log.info('thread deleted', {
      channel: ref.channel,
      threadId: ref.thread,
      turns: thread.turns,
    });
  }

  async drain(ms: number): Promise<void> {
    this.draining = true;
    await this.within(this.tasks(), ms);
    await this.within(this.deps.brain.abandon(), ABANDON_MS);
    await this.within(this.tasks(), ABANDON_WAIT_MS);
    await this.quiesce();
  }

  async quiesce(): Promise<void> {
    this.quiesced = true;
    for (const thread of this.threads.values()) {
      await thread.writes;
      thread.pending = thread.pending.filter((prompt) => !prompt.durable);
      if (thread.pending.length > 0) {
        this.drop(thread);
        await this.tell(thread, NEVER_STARTED);
      } else if (thread.progress) {
        await this.endProgress(thread, NEVER_STARTED);
      }
    }
  }

  private tasks(): Promise<unknown> {
    const running = [...this.threads.values()].flatMap((thread) =>
      thread.task ? [thread.task] : [],
    );
    return Promise.allSettled(running);
  }

  private async within(work: Promise<unknown>, ms: number): Promise<void> {
    if (ms <= 0) return;
    const { clock } = this.deps;
    let timer: Handle | null = null;
    const timeout = new Promise<void>((resolve) => {
      timer = clock.after(ms, resolve);
    });
    await Promise.race([work.then(() => undefined), timeout]);
    if (timer) clock.cancel(timer);
  }

  private ensure(
    channel: Channel,
    ref: ThreadRef,
    profile: Profile = this.byDefault,
  ): Thread {
    const key = threadKey(ref);
    let thread = this.threads.get(key);
    if (!thread) {
      thread = {
        key,
        ref,
        channel,
        profile,
        state: 'new',
        row: null,
        session: null,
        pending: [],
        turns: 0,
        quiet: null,
        progress: null,
        replay: false,
        stopRequested: false,
        marks: Promise.resolve(),
        task: null,
        restoreAttempts: 0,
        removed: false,
        unrun: false,
      };
      this.threads.set(key, thread);
    }
    return thread;
  }

  private to(thread: Thread, state: ThreadState): void {
    thread.state = state;
    this.deps.log.info('thread state', {
      channel: thread.ref.channel,
      threadId: thread.ref.thread,
      state,
      turns: thread.turns,
    });
    const streams = this.deps.streams;
    if (streams) {
      if (state === 'idle' || state === 'closed' || state === 'new') {
        streams.clearLive(thread.key);
      }
      if (
        streams.holds(thread.key) &&
        !(state === 'idle' && thread.pending.length > 0)
      ) {
        const busyNow =
          state === 'opening' || state === 'waiting' || state === 'turn';
        const sandbox = streams.sandboxOf(
          thread.key,
          thread.row?.sandbox ?? null,
        );
        streams.emitState(thread.key, busyNow, sandbox ?? undefined);
      }
    }
    this.report();
  }

  private report(): void {
    const running: Record<Lane, number> = { interactive: 0, automation: 0 };
    for (const thread of this.threads.values()) {
      if (thread.state === 'turn') running[laneOf(thread.profile)] += 1;
    }
    for (const lane of LANES) {
      this.metrics.turnsRunning(running[lane], lane);
      this.metrics.queueDepth(this.waiting[lane].length, lane);
    }
  }

  private serialize(thread: Thread, write: () => Promise<void>): Promise<void> {
    const next = (thread.writes ?? Promise.resolve()).then(write);
    thread.writes = next.catch(() => {});
    return next;
  }

  private steering(thread: Thread, active: Prompt): TurnContext['steer'] {
    if (thread.ref.channel !== 'web' || !active.human || active.rex)
      return undefined;
    const cancellation = thread.cancellation;
    return (admit) =>
      this.serialize(thread, async () => {
        const next = thread.pending[0];
        const row = thread.row;
        if (
          !row ||
          !next?.durable ||
          next.recovered ||
          next.rex ||
          next.image ||
          next.images?.length ||
          !next.text.trim() ||
          next.authorId !== active.authorId ||
          next.crewOwner !== active.crewOwner ||
          (next.model && next.model !== active.model) ||
          (next.effort && next.effort !== active.effort) ||
          (next.asked && next.asked !== thread.profile.id) ||
          row.turn?.message.id !== active.message.id ||
          row.queued?.[0]?.message.id !== next.message.id ||
          (next.authorize && !(await next.authorize(row))) ||
          !this.canRunMarkedTurn(thread, row.turn) ||
          this.draining ||
          this.quiesced ||
          thread.stopRequested ||
          thread.removed ||
          cancellation !== thread.cancellation
        )
          return;
        if (!(await admit(next.message.id, next.text))) return;
        if (thread.pending[0] === next) thread.pending.shift();
        await this.patch(thread, { queued: row.queued.slice(1) });
      });
  }

  private queueWeb(thread: Thread, prompt: Prompt): Promise<void> {
    const cancellation = thread.cancellation;
    return this.serialize(thread, async () => {
      if (this.quiesced || thread.removed || !thread.row)
        throw new Error(NEVER_STARTED);
      const queue = thread.row?.queued ?? [];
      if (
        thread.row?.turn?.message.id === prompt.message.id ||
        queue.some((item) => item.message.id === prompt.message.id)
      )
        return;
      const item: QueuedPrompt = {
        sessionId: thread.row.sessionId,
        ...promptData(prompt),
        ...(prompt.rex ? { requiresGrant: true } : {}),
        team: teamTurn(thread.profile, this.deps.identityDomain),
      };
      if (!(await this.patch(thread, { queued: [...queue, item] })))
        throw new Error(STORE_DOWN);
      if (cancellation === thread.cancellation)
        this.accept(thread, { ...prompt, durable: true });
    });
  }

  private async canReplay(
    thread: Thread,
    item: QueuedPrompt,
  ): Promise<boolean> {
    if (item.requiresGrant || !thread.channel.allowedUserIds.has(item.authorId))
      return false;
    const row = await this.deps.store.get(thread.key);
    if (
      !row ||
      row.archived ||
      row.automationId ||
      row.sessionId !== item.sessionId ||
      row.profile !== thread.row?.profile
    )
      return false;
    if (
      row.visibility === 'space' &&
      (!row.spaceId || !this.deps.spaces?.().includes(row.spaceId))
    )
      return false;
    if (row.person !== item.authorId) {
      const member = await this.deps.members?.get(thread.key, item.authorId);
      if (
        member
          ? member.role === 'viewer'
          : !this.deps.members || row.visibility !== 'household'
      )
        return false;
    }
    return this.canRunMarkedTurn(thread, {
      asker: item.authorId,
      team: item.team,
    });
  }

  private accept(thread: Thread, prompt: Prompt): void {
    if (this.quiesced && !prompt.durable) {
      this.mark(thread, [prompt.message], 'failed');
      void this.tell(thread, NEVER_STARTED);
      prompt.onResult?.(NEVER_STARTED);
      return;
    }
    thread.pending.push(prompt);
    this.mark(thread, [prompt.message], 'seen');
    if (this.deps.streams && thread.ref.channel !== 'web') {
      const name = this.deps.authorName?.(thread.ref.channel, prompt.authorId);
      this.deps.streams.message(thread.key, {
        id: prompt.message.id,
        role: 'user',
        author: prompt.authorId,
        ...(name ? { authorName: name } : {}),
        text: prompt.text,
        tools: [],
        steps: [],
        outcome: null,
        createdAt: platformMessageTime(
          thread.ref.channel,
          prompt.message.id,
          this.deps.clock.now(),
        ),
      });
    }
    this.disarmQuiet(thread);
    void this.pump(thread);
  }

  private async pump(thread: Thread): Promise<void> {
    if (this.draining || thread.removed) return;
    try {
      switch (thread.state) {
        case 'new':
        case 'closed':
          if (thread.pending.length === 0) return;
          if (this.canStart(thread)) await this.open(thread);
          else this.enqueue(thread);
          return;
        case 'idle':
          if (thread.pending.length === 0) this.rest(thread);
          else if (this.canStart(thread)) await this.runTurn(thread);
          else this.enqueue(thread);
          return;
        case 'waiting':
          this.armQuiet(thread);
          return;
        default:
          return;
      }
    } catch (error) {
      this.deps.log.error('thread pump failed', {
        threadId: thread.ref.thread,
        state: thread.state,
        error: plain(error),
      });
    }
  }

  private canStart(thread: Thread): boolean {
    const lane = laneOf(thread.profile);
    return this.freeSlots(lane) > 0 && this.waiting[lane].length === 0;
  }

  capacity() {
    return LANES.map((lane) => {
      let running = 0;
      for (const thread of this.threads.values()) {
        if (thread.state === 'turn' && laneOf(thread.profile) === lane)
          running++;
      }
      return {
        lane,
        running,
        ...this.slotUsage(lane),
        queued: this.waiting[lane].length,
      };
    });
  }

  private slotUsage(lane: Lane) {
    let held = 0;
    for (const thread of this.threads.values()) {
      if (holdsSlot(thread) && laneOf(thread.profile) === lane) held += 1;
    }
    const slots =
      lane === 'interactive'
        ? (this.deps.config.maxConcurrent ?? Number.POSITIVE_INFINITY)
        : AUTOMATION_CONCURRENCY;
    return {
      cap: Number.isFinite(slots) ? slots : null,
      used: held + this.forgetting[lane],
    };
  }

  private freeSlots(lane: Lane): number {
    const { cap, used } = this.slotUsage(lane);
    return (cap ?? Number.POSITIVE_INFINITY) - used;
  }

  capsChanged(): void {
    this.pumpWaiting();
  }

  private pumpWaiting(): void {
    if (this.draining) return;
    for (const lane of LANES) {
      const queue = this.waiting[lane];
      while (this.freeSlots(lane) > 0 && queue.length > 0) {
        const next = this.threads.get(queue.shift() ?? '');
        if (next?.state !== 'waiting') continue;
        if (next.session) void this.runTurn(next);
        else void this.open(next);
      }
    }
    this.report();
  }

  private unqueue(key: string): void {
    for (const lane of LANES) {
      const at = this.waiting[lane].indexOf(key);
      if (at >= 0) this.waiting[lane].splice(at, 1);
    }
  }

  private enqueue(thread: Thread): void {
    const queue = this.waiting[laneOf(thread.profile)];
    queue.push(thread.key);
    this.to(thread, 'waiting');
    const ahead = queue.length - 1;
    const line = `${TURN_WAITING} · ${ahead > 0 ? `${ahead} ahead` : 'next up'}`;
    if (thread.progress) thread.progress.say(line);
    else {
      const nativeNotice = thread.channel.notice(thread.ref);
      const streams = this.deps.streams;
      const notice: Notice =
        streams && thread.ref.channel !== 'web'
          ? {
              say: async (text) => {
                streams.notice(thread.key, text);
                await nativeNotice.say(text);
              },
              done: async (text) => {
                streams.notice(thread.key, null);
                if (text !== null) {
                  streams.message(thread.key, {
                    id: `notice:${this.deps.clock.now()}`,
                    role: 'notice',
                    author: WEB_ME,
                    text,
                    tools: [],
                    steps: [],
                    outcome: null,
                    createdAt: new Date(this.deps.clock.now()).toISOString(),
                  });
                }
                await nativeNotice.done(text);
              },
            }
          : nativeNotice;
      thread.progress = new Progress(
        notice,
        this.deps.clock,
        this.deps.log,
        thread.ref.thread,
        line,
        this.deps.progressCadenceMs,
      );
    }
    this.armQuiet(thread);
  }

  private async leaveQueue(thread: Thread, reason: TeardownReason) {
    this.unqueue(thread.key);
    this.disarmQuiet(thread);
    this.drop(thread);
    if (thread.session) {
      await this.release(thread, reason, { line: null, archive: false });
      return;
    }
    if (thread.row?.state === 'open') {
      await this.patch(thread, { state: 'closed' });
    }
    this.to(thread, 'closed');
  }

  private async open(thread: Thread): Promise<void> {
    const { brain, store } = this.deps;
    this.to(thread, 'opening');
    this.disarmQuiet(thread);
    let session: BrainSession;
    try {
      const asked = thread.pending[0]?.asked ?? null;
      const stored = await store.get(thread.key);
      if (thread.removed) return;
      const id = stored?.profile ?? asked ?? thread.profile.id;
      if (asked && id !== asked) {
        return await this.refuseProfile(thread, keeps(id, asked));
      }
      const declared = this.profiles.get(id);
      if (!declared || this.retiringAgents.has(id)) {
        return await this.refuseProfile(thread, `${PROFILE_GONE} ${id}`);
      }
      const asker = thread.pending[0]?.authorId;
      const person = asker ? this.person(thread.channel, asker) : undefined;
      const profile = threadProfile(
        declared,
        person,
        person && this.profiles.get(person.profile),
        stored,
      );
      if (!profile) return await this.refuseProfile(thread, NOT_A_PERSON);
      const beyond = this.beyond(
        thread.channel,
        person,
        declared,
        undefined,
        !!stored?.automationId,
      );
      if (beyond) return await this.refuseProfile(thread, beyond);
      if (!stored && profile.mode !== 'interactive') {
        if (
          !sweepable(this.profiles, this.deps.defaultProfile()).includes(id)
        ) {
          return await this.refuseProfile(thread, RECORD_GONE);
        }
        thread.profile = this.byDefault;
        this.to(thread, 'new');
        this.pumpWaiting();
        return await this.pump(thread);
      }
      thread.profile = profile;
      const row = await store.open(thread.ref, profile.id, person?.id ?? null);
      if (thread.removed) {
        await store
          .delete(thread.key)
          .catch((error) => this.storeFailed(thread, 'rows', error));
        return;
      }
      thread.row = row;
      thread.turns = row.turns;
      if (asked && asked !== this.byDefault.id && row.turns === 0) {
        await this.tell(thread, `${RUNS_AS} ${chatAddress(profile.id)}`);
        if (thread.removed) return;
      }
      session = await brain.open(row);
    } catch (error) {
      if (!thread.removed) await this.storeDown(thread, error);
      return;
    }
    if (thread.removed) return;
    this.opened(thread, session);
  }

  private async storeDown(thread: Thread, error: unknown): Promise<void> {
    this.deps.log.warn('the thread could not be opened', {
      threadId: thread.ref.thread,
      error: plain(error),
    });
    if (!(error instanceof BrainUnavailable)) {
      this.metrics.storeFailed('open');
    }
    this.drop(thread);
    this.to(thread, 'new');
    this.pumpWaiting();
    await this.tell(thread, STORE_DOWN);
  }

  private async refuseProfile(thread: Thread, line: string): Promise<void> {
    this.drop(thread);
    this.to(thread, 'new');
    this.pumpWaiting();
    await this.tell(thread, line);
  }

  private canRunMarkedTurn(
    thread: Thread,
    mark: Pick<TurnMark, 'asker' | 'team'>,
  ): boolean {
    if (this.refreshAccess(thread, mark.asker)) return false;
    const live = teamTurn(thread.profile, this.deps.identityDomain);
    if (!live) return !mark.team;
    return (
      mark.team?.coordinator.authorId === live.coordinator.authorId &&
      authorizationId(thread.profile) === live.coordinator.authorId &&
      mark.team.permissionFingerprint === live.permissionFingerprint
    );
  }

  private opened(thread: Thread, session: BrainSession): void {
    thread.session = session;
    if (session.steered?.length) {
      const accepted = new Set(session.steered);
      thread.pending = thread.pending.filter(
        (p) => !accepted.has(p.message.id),
      );
      void this.serialize(thread, async () => {
        const queued = (thread.row?.queued ?? []).filter(
          (p) => !accepted.has(p.message.id),
        );
        await this.patch(thread, { queued });
      });
    }
    thread.replay = !session.resumed;
    if (this.draining) {
      this.to(thread, 'idle');
      return;
    }
    const mark = thread.row?.turn ?? null;
    if (
      session.interrupted &&
      mark &&
      (!thread.row?.workspaceReset ||
        (thread.ref.channel === 'web' &&
          !thread.row.archived &&
          !thread.row.automationId &&
          thread.profile.mode === 'interactive')) &&
      this.canRunMarkedTurn(thread, mark) &&
      mark.resumes < MAX_RESUMES
    ) {
      thread.task = this.resume(thread, session, mark);
    } else if (session.interrupted || mark) {
      thread.task = this.settleLost(thread, session, mark);
    } else {
      void this.settled(thread, thread.state === 'opening');
    }
  }

  private async settled(thread: Thread, opening: boolean): Promise<void> {
    this.to(thread, 'idle');
    if (opening && thread.pending.length > 0) {
      await this.runTurn(thread);
      return;
    }
    this.pumpWaiting();
    await this.pump(thread);
  }

  private async settleLost(
    thread: Thread,
    session: BrainSession,
    mark: TurnMark | null,
  ): Promise<void> {
    const opening = thread.state === 'opening';
    if (session.interrupted) {
      await this.deps.brain.discard(session);
      this.metrics.turnResumed('discarded');
    } else {
      this.metrics.turnResumed('lost');
    }
    thread.session = { ...session, interrupted: null };
    await this.tell(thread, RESTARTED);
    await thread.channel.settle?.(thread.ref).catch((error) =>
      this.deps.log.warn('settle failed', {
        threadId: thread.ref.thread,
        error: plain(error),
      }),
    );
    if (mark) {
      this.mark(thread, [mark.message], 'failed');
      await this.patch(thread, { turn: null });
    }
    thread.task = null;
    if (!thread.removed) await this.settled(thread, opening);
  }

  private async resume(
    thread: Thread,
    session: BrainSession,
    mark: TurnMark,
  ): Promise<void> {
    const { brain, clock, log } = this.deps;
    this.to(thread, 'turn');
    this.disarmQuiet(thread);
    thread.stopRequested = false;
    const saved = await this.patch(thread, {
      turn: { ...mark, resumes: mark.resumes + 1 },
    });
    if (!saved) return this.settleLost(thread, session, mark);
    await this.tell(
      thread,
      thread.row?.workspaceReset ? RECOVERING_WORKSPACE : RESUMING,
    );
    await thread.channel.settle?.(thread.ref).catch((error) =>
      log.warn('settle failed', {
        threadId: thread.ref.thread,
        error: plain(error),
      }),
    );
    if (thread.stopRequested || !this.canRunMarkedTurn(thread, mark))
      return this.settleLost(thread, session, mark);
    const reply = this.reply(thread, mark.asker, mark.team?.coordinator);
    reply.startWorking();
    let result: PromptResult;
    try {
      const running = brain.resume({ ...session }, reply, {
        asker: mark.asker,
        message: mark.message,
        turnContext: buildThreadTurnContext(
          thread,
          this.authorEntry(thread, mark.asker)?.logins[0] ?? null,
          thread.channel.person?.(mark.asker)?.name ?? null,
          this.deps.identityDomain,
          mark.team?.coordinator.authorName,
        ),
      });
      if (thread.stopRequested) void brain.cancel(session);
      result = await running;
    } catch (error) {
      if (error instanceof TurnAbandoned) {
        await this.patch(thread, { turn: mark });
        return;
      }
      await this.brainFailed(thread, reply, [mark.message], error);
      await this.turnDone(thread);
      return;
    }
    thread.session = { ...session, interrupted: null, resumed: true };
    this.metrics.turnResumed('resumed');
    await this.ended(thread, reply, [mark.message], result);
    log.info('resumed a turn a restart cut off', {
      threadId: thread.ref.thread,
      stopReason: result.stopReason,
      waitedMs: clock.now() - mark.startedAt,
    });
    await this.turnDone(thread);
  }

  private async runTurn(thread: Thread): Promise<void> {
    const { clock } = this.deps;
    if (this.draining) return;
    const prompt = thread.pending.shift();
    if (!prompt || !thread.session) return;
    thread.unrun = false;
    const limits = this.currentLimits();
    const personEntry = this.authorEntry(thread, prompt.authorId);
    const effective = personEntry
      ? resolvePrincipalLimits(personEntry, limits)
      : null;
    const accessRefusal = this.refreshAccess(thread, prompt.authorId);
    const refusal =
      !this.profiles.has(thread.profile.id) ||
      this.retiringAgents.has(thread.profile.id)
        ? `${PROFILE_GONE} ${thread.profile.id}`
        : prompt.asked && prompt.asked !== thread.profile.id
          ? keeps(thread.profile.id, prompt.asked)
          : (accessRefusal ??
            this.budgetRefusal(thread, personEntry, effective, limits));
    if (refusal) {
      this.mark(thread, [prompt.message], 'failed');
      this.drop(thread, prompt);
      await this.tell(thread, refusal);
      prompt.onResult?.(refusal);
      this.to(thread, 'idle');
      this.pumpWaiting();
      this.rest(thread);
      return;
    }
    thread.turns += 1;
    thread.stopRequested = false;
    if (thread.profile.mode === 'interactive' && !effective?.unlimited) {
      this.dayTurns.push(clock.now());
    }
    this.to(thread, 'turn');
    this.disarmQuiet(thread);
    const task = this.turn(thread, prompt);
    thread.task = task;
    await task;
  }

  private async turn(thread: Thread, prompt: Prompt): Promise<void> {
    const { brain, clock, store } = this.deps;
    const session = thread.session;
    if (!session) return;
    const { profile } = thread;
    const limits = this.currentLimits();
    const personEntry = this.authorEntry(thread, prompt.authorId);
    const channelPerson = thread.channel.person?.(prompt.authorId);
    const person = personEntry ?? channelPerson;
    const effective = personEntry
      ? resolvePrincipalLimits(personEntry, limits)
      : null;
    const personCap = effective
      ? effective.dailyTurns
      : channelPerson
        ? channelPerson.dailyTurns
        : undefined;
    const profileCap = effectiveProfileTurnsPerDay(
      profile,
      personEntry,
      limits,
    );
    const day = utcDay(clock.now());
    if (person && personCap === null) {
      await store
        .claimPersonTurn(person.id, day, null)
        .catch((error) => this.storeFailed(thread, 'rows', error));
    }
    const boundedPerson =
      person && typeof personCap === 'number'
        ? { id: person.id, dailyTurns: personCap }
        : undefined;
    if (profileCap !== null || boundedPerson) {
      let refusal: string | null = null;
      try {
        refusal = await this.claimDay(profile, boundedPerson, profileCap, day);
      } catch (error) {
        this.storeFailed(thread, 'rows', error);
        refusal = STORE_DOWN;
      }
      if (refusal) {
        thread.turns -= 1;
        this.mark(thread, [prompt.message], 'failed');
        this.drop(thread, prompt);
        await this.tell(thread, refusal);
        prompt.onResult?.(refusal);
        await this.turnDone(thread);
        return;
      }
    }
    this.metrics.turnStarted(profile.id, profile.mode);
    const team = teamTurn(profile, this.deps.identityDomain);
    const turn: TurnMark = {
      asker: prompt.authorId,
      message: prompt.message,
      startedAt: clock.now(),
      resumes: 0,
      ...(team ? { team } : {}),
    };
    let saved = false;
    let refused = false;
    if (prompt.durable) {
      await this.serialize(thread, async () => {
        const queued = (thread.row?.queued ?? []).filter(
          (item) => item.message.id !== prompt.message.id,
        );
        if (prompt.recovered) {
          const allowed = await this.canReplay(thread, prompt.recovered).catch(
            () => false,
          );
          if (!allowed || thread.stopRequested) {
            refused = true;
            await this.patch(thread, { queued });
            return;
          }
        }
        saved = await this.patch(thread, { turns: thread.turns, turn, queued });
      });
    } else saved = await this.patch(thread, { turns: thread.turns, turn });
    await this.endProgress(thread, null);
    const reply = this.reply(thread, prompt.authorId, team?.coordinator);
    reply.startWorking();
    let result: PromptResult;
    try {
      if (refused && !thread.stopRequested)
        throw new Error('Chat permissions changed. Retry this turn.');
      const text = await this.withHistory(thread, prompt);
      const authorized =
        !prompt.authorize ||
        (thread.row &&
          !thread.stopRequested &&
          (await prompt.authorize(thread.row)));
      if (thread.stopRequested) {
        thread.stopRequested = false;
        this.metrics.turnEnded('cancelled', {});
        await this.deliver(thread, reply, 'stopped');
        prompt.onResult?.(reply.result);
        this.mark(thread, [prompt.message], 'stopped');
        await this.turnDone(thread);
        return;
      }
      if ((prompt.durable || team) && !saved)
        throw new BrainUnavailable(STORE_DOWN);
      if (!authorized || !this.canRunMarkedTurn(thread, turn))
        throw new Error('Chat permissions changed. Retry this turn.');
      result = await brain.prompt(session, text, reply, {
        steer: this.steering(thread, prompt),
        ...(prompt.human && profile.mode === 'interactive' && person?.name
          ? { requester: person.name }
          : {}),
        ...(prompt.crewOwner ? { crewOwner: true } : {}),
        ...(prompt.rex ? { rex: prompt.rex } : {}),
        asker: prompt.authorId,
        message: prompt.message,
        turnContext: buildThreadTurnContext(
          thread,
          personEntry?.logins[0] ?? null,
          person?.name ?? null,
          this.deps.identityDomain,
          team?.coordinator.authorName,
        ),
        ...(prompt.effort ? { effort: prompt.effort } : {}),
        ...(prompt.model ? { model: prompt.model } : {}),
        ...(prompt.image ? { image: prompt.image } : {}),
        ...(prompt.images ? { images: prompt.images } : {}),
      });
    } catch (error) {
      if (error instanceof TurnAbandoned) return;
      await this.brainFailed(thread, reply, [prompt.message], error);
      prompt.onResult?.(reply.result);
      await this.turnDone(thread);
      return;
    }
    thread.session = { ...session, resumed: !result.reset };
    if (result.reset) thread.replay = true;
    await this.ended(thread, reply, [prompt.message], result);
    prompt.onResult?.(reply.result);
    await this.turnDone(thread);
  }

  private async claimDay(
    profile: Profile,
    person: { readonly id: string; readonly dailyTurns: number } | undefined,
    profileCap: number | null,
    day: string,
  ): Promise<string | null> {
    const { store } = this.deps;
    if (
      person &&
      !(await store.claimPersonTurn(person.id, day, person.dailyTurns))
    ) {
      this.metrics.personCapped(person.id);
      return `${PERSON_DAY_SPENT} ${person.dailyTurns} turns is spent — it resets at 00:00 UTC`;
    }
    if (
      profileCap !== null &&
      !(await store.claimTurn(
        profile.team?.coordinator ?? profile.id,
        day,
        profileCap,
      ))
    ) {
      return `${DAY_SPENT} ${profileCap} ${profile.id} turns is spent — it resets at 00:00 UTC`;
    }
    return null;
  }

  private person(channel: Channel, asker: string): Person | undefined {
    return this.deps.resolveAuthor
      ? this.deps.resolveAuthor(channel.name, asker)
      : channel.person?.(asker);
  }

  private checkedProfile(thread: Thread, asker: string): Profile | string {
    const id = thread.row?.profile ?? thread.profile.id;
    const declared = this.profiles.get(id);
    if (!declared || this.retiringAgents.has(id))
      return `${PROFILE_GONE} ${id}`;
    const person = this.person(thread.channel, asker);
    const profile = threadProfile(
      declared,
      person,
      person && this.profiles.get(person.profile),
      thread.row ?? undefined,
    );
    if (!profile) return NOT_A_PERSON;
    const active =
      thread.state === 'turn' && thread.profile.team
        ? thread.profile
        : undefined;
    return (
      this.beyond(
        thread.channel,
        person,
        declared,
        active,
        !!thread.row?.automationId,
      ) ?? profile
    );
  }

  private refreshAccess(thread: Thread, asker: string): string | null {
    const checked = this.checkedProfile(thread, asker);
    if (typeof checked === 'string') return checked;
    thread.profile = checked;
    return null;
  }

  private beyond(
    channel: Channel,
    person: Person | undefined,
    profile: Profile,
    activeTeam?: Profile,
    automation = false,
  ): string | null {
    if (!person)
      return channel.person ||
        this.deps.resolveAuthor ||
        this.byDefault.personalChat
        ? NOT_A_PERSON
        : null;
    const ceiling = this.profiles.get(person.profile);
    if (canRunThreadProfile(person, profile, ceiling, activeTeam, automation))
      return null;
    return ceilingRefusal(profile.id, person.profile);
  }

  private reply(thread: Thread, asker: string, author?: ReplyAuthor): Reply {
    const nativeCanvas = thread.channel.canvas(thread.ref, asker, author);
    const streams = this.deps.streams;
    const canvas: Canvas =
      streams && thread.ref.channel !== 'web'
        ? this.mirrorCanvas(thread, nativeCanvas, streams, author)
        : nativeCanvas;
    return new Reply(
      canvas,
      this.deps.clock,
      this.deps.log,
      thread.ref.thread,
      this.deps.editCadenceMs ?? EDIT_CADENCE_MS,
      this.deps.runGraceMs ?? RUN_GRACE_MS,
    );
  }

  private mirrorCanvas(
    thread: Thread,
    nativeCanvas: Canvas,
    streams: SessionStreams,
    author?: ReplyAuthor,
  ): Canvas {
    const tools = new Map<string, ToolCall>();
    const steps: string[] = [];
    let worked = false;
    return {
      working: async () => {
        if (!worked) {
          worked = true;
          streams.working(thread.key);
        }
        await nativeCanvas.working?.();
      },
      tool: async (call) => {
        tools.set(call.id, streams.tool(thread.key, call));
        await nativeCanvas.tool?.(call);
      },
      step: async (text) => {
        steps.push(text);
        streams.step(thread.key, text);
        await nativeCanvas.step?.(text);
      },
      model: async (model) => {
        steps.push(`Model: ${model}`);
        streams.step(thread.key, `Model: ${model}`);
        await nativeCanvas.model?.(model);
      },
      live: async (text, status) => {
        streams.liveUpdate(thread.key, text, status);
        await nativeCanvas.live(text, status);
      },
      final: async (text, outcome) => {
        await nativeCanvas.final(text, outcome);
        const now = this.deps.clock.now();
        const messageId = nativeCanvas.lastMessageId?.() ?? null;
        const id = messageId ?? `live:${now}`;
        const toolList = [...tools.values()];
        if (messageId && this.deps.traces) {
          await this.deps.traces
            .save({
              thread: thread.key,
              messageId,
              author,
              tools: toolList,
              steps,
              outcome,
              sandbox: streams.sandboxOf(
                thread.key,
                thread.row?.sandbox ?? null,
              ),
            })
            .catch((error) =>
              this.deps.log.warn('a turn trace could not be saved', {
                threadId: thread.ref.thread,
                error: plain(error),
              }),
            );
        }
        streams.final(thread.key, {
          id,
          role: 'assistant',
          author: WEB_ME,
          ...author,
          text,
          tools: toolList,
          steps,
          outcome,
          createdAt: platformMessageTime(thread.ref.channel, id, now),
        });
      },
      lastMessageId: () => nativeCanvas.lastMessageId?.() ?? null,
    };
  }

  private async ended(
    thread: Thread,
    reply: Reply,
    messages: readonly MessageRef[],
    result: PromptResult,
  ): Promise<void> {
    this.metrics.turnEnded(result.stopReason, result);
    const outcome: Outcome =
      result.stopReason === 'error'
        ? 'failed'
        : result.stopReason === 'cancelled'
          ? 'stopped'
          : 'done';
    await this.deliver(thread, reply, outcome);
    this.mark(thread, messages, outcome);
    if (result.stopReason === 'error') {
      await this.tell(thread, `${HARNESS_FAILED}: ${plain(result.error)}`);
    }
    if (result.notice) await this.tell(thread, result.notice);
  }

  private async brainFailed(
    thread: Thread,
    reply: Reply,
    messages: readonly MessageRef[],
    error: unknown,
  ): Promise<void> {
    this.metrics.turnEnded('brain-failed', {});
    await this.deliver(thread, reply, 'failed');
    this.mark(thread, messages, 'failed');
    this.deps.log.warn('the brain failed mid-turn', {
      threadId: thread.ref.thread,
      error: plain(error),
    });
    await this.tell(
      thread,
      error instanceof BrainUnavailable
        ? STORE_DOWN
        : `${HARNESS_FAILED}: ${plain(error)}`,
    );
  }

  private async turnDone(thread: Thread): Promise<void> {
    thread.task = null;
    if (thread.removed) return;
    await this.patch(thread, { turn: null });
    this.to(thread, 'idle');
    this.pumpWaiting();
    await this.pump(thread);
  }

  private async withHistory(thread: Thread, prompt: Prompt): Promise<string> {
    if (!thread.replay) return prompt.text;
    thread.replay = false;
    const skip = [
      prompt.text,
      prompt.raw.trim(),
      prompt.raw.replace(/^\[[^\]]+\]:\s*/, '').trim(),
    ];
    for (const queued of thread.pending) {
      skip.push(
        queued.text,
        queued.raw.trim(),
        queued.raw.replace(/^\[[^\]]+\]:\s*/, '').trim(),
      );
    }
    try {
      const { commands } = this.deps;
      const me = thread.channel.me;
      const preamble = await replayPreamble(thread.channel, thread.ref, {
        me,
        skip,
        command: commands
          ? (text) => commands.parse(stripMention(text, me)) !== null
          : undefined,
      });
      if (!preamble) return prompt.text;
      this.deps.log.info('replaying the thread transcript', {
        threadId: thread.ref.thread,
        characters: preamble.length,
      });
      return `${preamble}${prompt.text}`;
    } catch (error) {
      this.deps.log.warn('transcript replay failed; the session starts empty', {
        threadId: thread.ref.thread,
        error: plain(error),
      });
      return prompt.text;
    }
  }

  private async deliver(
    thread: Thread,
    reply: Reply,
    outcome: Outcome,
  ): Promise<void> {
    try {
      await reply.finish(outcome);
    } catch (error) {
      this.deps.log.warn('reply delivery failed', {
        threadId: thread.ref.thread,
        error: plain(error),
      });
      await this.tell(thread, `${UNDELIVERED}: ${plain(error)}`);
    }
  }

  private drop(thread: Thread, refused?: Prompt, clear = true): void {
    if (
      clear &&
      (refused?.durable || thread.pending.some((prompt) => prompt.durable))
    ) {
      const ids = new Set(thread.pending.map((prompt) => prompt.message.id));
      if (refused) ids.add(refused.message.id);
      void this.serialize(thread, async () => {
        await this.patch(thread, {
          queued: (thread.row?.queued ?? []).filter(
            (item) => !ids.has(item.message.id),
          ),
        });
      });
    }
    this.mark(
      thread,
      thread.pending.map((prompt) => prompt.message),
      'failed',
    );
    for (const prompt of thread.pending) prompt.onResult?.(NEVER_STARTED);
    thread.pending = [];
  }

  private mark(
    thread: Thread,
    messages: readonly MessageRef[],
    mark: Mark,
  ): void {
    const channel = thread.channel;
    if (!channel.mark) return;
    for (const message of messages) {
      thread.marks = thread.marks
        .then(() => channel.mark?.(message, mark))
        .catch((error) =>
          this.deps.log.warn('a message could not be marked', {
            threadId: thread.ref.thread,
            mark,
            error: plain(error),
          }),
        );
    }
  }

  private async patch(thread: Thread, patch: ThreadRowPatch): Promise<boolean> {
    if (thread.removed) return false;
    try {
      await this.deps.store.patch(thread.key, patch);
      if (thread.row) thread.row = { ...thread.row, ...patch } as ThreadRow;
      return true;
    } catch (error) {
      this.storeFailed(thread, 'rows', error);
      return false;
    }
  }

  private storeFailed(thread: Thread, op: StoreOp, error: unknown): void {
    this.metrics.storeFailed(op);
    this.deps.log.warn('a thread row could not be written', {
      threadId: thread.ref.thread,
      error: plain(error),
    });
  }

  private currentLimits(): SessionLimitsSettings {
    if (this.deps.limits) return this.deps.limits();
    const { config } = this.deps;
    return {
      maxTurnsPerThread: config.maxTurnsPerThread,
      maxTurnsPerDay: config.maxTurnsPerDay,
      principalLimits: {},
      profileLimits: {},
    };
  }

  private authorEntry(
    thread: Thread,
    authorId: string,
  ): PersonEntry | undefined {
    return this.deps.resolveAuthor?.(thread.ref.channel, authorId);
  }

  private budgetRefusal(
    thread: Thread,
    person: PersonEntry | undefined,
    effective: EffectivePrincipalLimits | null,
    limits: SessionLimitsSettings,
  ): string | null {
    const { clock } = this.deps;
    if (effective?.unlimited) return null;
    const perThread = effectiveTurnsPerThread(thread.profile, person, limits);
    if (perThread !== null && thread.turns >= perThread) {
      return `${THREAD_SPENT} ${perThread} turns — start a new thread`;
    }
    if (thread.profile.mode !== 'interactive') return null;
    const floor = clock.now() - DAY_MS;
    while (this.dayTurns.length > 0 && (this.dayTurns[0] ?? 0) < floor) {
      this.dayTurns.shift();
    }
    if (
      limits.maxTurnsPerDay !== null &&
      this.dayTurns.length >= limits.maxTurnsPerDay
    ) {
      return `${DAY_SPENT} ${limits.maxTurnsPerDay} turns is spent — try again later`;
    }
    return null;
  }

  private rest(thread: Thread): void {
    if (thread.profile.mode !== 'job') {
      this.armQuiet(thread);
      return;
    }
    const line = thread.unrun ? UNRUN : null;
    thread.unrun = false;
    void this.release(thread, 'finished', { line, archive: true });
  }

  private armQuiet(thread: Thread): void {
    this.disarmQuiet(thread);
    thread.quiet = this.deps.clock.after(this.deps.config.quietMs, () => {
      thread.quiet = null;
      void this.onQuiet(thread);
    });
  }

  private disarmQuiet(thread: Thread): void {
    if (thread.quiet) this.deps.clock.cancel(thread.quiet);
    thread.quiet = null;
  }

  private async onQuiet(thread: Thread): Promise<void> {
    if (thread.state === 'idle') {
      await this.release(thread, 'quiet', {
        line: THREAD_CLOSED,
        archive: true,
      });
    } else if (thread.state === 'waiting') {
      await this.leaveQueue(thread, 'quiet');
      await this.tell(thread, GAVE_UP_WAITING);
    }
  }

  private async release(
    thread: Thread,
    reason: TeardownReason,
    close: { line: string | null; archive: boolean },
  ): Promise<void> {
    const { brain, log, streams, config } = this.deps;
    const webIdle = reason === 'quiet' && thread.ref.channel === 'web';
    const sandbox =
      webIdle && streams?.sandboxOf(thread.key, thread.row?.sandbox);
    this.to(thread, 'releasing');
    this.disarmQuiet(thread);
    await brain.release(thread.ref, reason);
    await this.patch(thread, { state: 'closed' });
    thread.session = null;
    thread.replay = false;
    this.to(thread, 'closed');
    if (webIdle) {
      const state = streams?.sandboxStateOf(thread.key) ?? 'none';
      const released =
        sandbox && streams?.sandboxOf(thread.key, sandbox) === null;
      const notice =
        sandbox && state === 'suspended'
          ? SANDBOX_SUSPENDED
          : sandbox && state === 'snapshotted'
            ? SANDBOX_SNAPSHOTTED
            : released
              ? SANDBOX_RELEASED
              : SESSION_PAUSED;
      await this.tell(
        thread,
        `${notice} after ${config.quietMs / 60_000} min idle`,
      );
    } else if (close.line) await this.tell(thread, close.line);
    if (close.archive && thread.pending.length === 0) {
      await thread.channel.archive?.(thread.ref).catch((error) =>
        log.warn('archive failed', {
          threadId: thread.ref.thread,
          error: plain(error),
        }),
      );
    }
    if (thread.pending.length > 0) await this.pump(thread);
  }

  private async restore(threads: readonly Thread[]): Promise<void> {
    for (const thread of threads) await this.restoreOne(thread);
  }

  private async restoreOne(thread: Thread): Promise<void> {
    const { brain, log, clock } = this.deps;
    if (
      this.draining ||
      thread.removed ||
      thread.state !== 'rehydrating' ||
      !thread.row
    ) {
      return;
    }
    let session: BrainSession;
    try {
      session = await brain.open(thread.row);
    } catch (error) {
      if (thread.removed || thread.state !== 'rehydrating') return;
      thread.restoreAttempts += 1;
      log.warn('a thread could not be restored', {
        threadId: thread.ref.thread,
        attempt: thread.restoreAttempts,
        error: plain(error),
      });
      if (!thread.row.turn) {
        this.to(thread, 'new');
        await this.pump(thread);
        return;
      }
      if (thread.restoreAttempts < RESTORE_ATTEMPTS) {
        clock.after(RESTORE_RETRY_MS, () => void this.restoreOne(thread));
        return;
      }
      this.mark(thread, [thread.row.turn.message], 'failed');
      this.drop(thread);
      this.to(thread, 'new');
      this.pumpWaiting();
      await this.tell(thread, STORE_DOWN);
      return;
    }
    if (thread.removed) return;
    this.opened(thread, session);
  }

  private retryRehydrate(only: ChannelName | undefined): void {
    const again = () => void this.rehydrate(only);
    if (!this.storeUp && this.deps.storeReady) {
      void this.deps.storeReady.then(again);
      return;
    }
    this.deps.clock.after(RESTORE_RETRY_MS, again);
  }

  private async restarted(ref: ThreadRef): Promise<void> {
    const channel = this.channels.get(ref.channel);
    if (!channel) return;
    const thread = this.ensure(channel, ref);
    await this.tell(thread, RESTARTED);
    await channel.settle?.(ref).catch((error) =>
      this.deps.log.warn('settle failed', {
        threadId: ref.thread,
        error: plain(error),
      }),
    );
  }

  private async tell(thread: Thread, content: string): Promise<void> {
    if (await this.endProgress(thread, content)) return;
    if (this.deps.streams && thread.ref.channel !== 'web') {
      const now = this.deps.clock.now();
      this.deps.streams.message(thread.key, {
        id: `notice:${now}`,
        role: 'notice',
        author: WEB_ME,
        text: content,
        tools: [],
        steps: [],
        outcome: null,
        createdAt: new Date(now).toISOString(),
      });
    }
    await thread.channel.post(thread.ref, content).catch((error) =>
      this.deps.log.warn('message failed', {
        threadId: thread.ref.thread,
        error: plain(error),
      }),
    );
  }

  private async endProgress(
    thread: Thread,
    line: string | null,
  ): Promise<boolean> {
    const progress = thread.progress;
    thread.progress = null;
    return progress ? progress.end(line) : false;
  }
}
