import { Client, type Gateway } from '@discordjs/core';
import { REST } from '@discordjs/rest';
import {
  type APIMessageTopLevelComponent,
  ButtonStyle,
  ComponentType,
  type GatewayDispatchEvents,
} from 'discord-api-types/v10';
import type {
  Canvas,
  Channel,
  ChannelName,
  HistoryMessage,
  HistoryQuery,
  Inbound,
  InboundDropReason,
  Notice,
  Outcome,
  ThreadRef,
  ToolCall,
} from '../src/channel.ts';
import type { Clock, Handle } from '../src/clock.ts';
import type { Discord, DiscordGateway, OutMessage } from '../src/discord.ts';
import { splitAt } from '../src/reply.ts';

const STOP_PREFIX = 'stop:';
const CHUNK_BUDGET = 1_800;

function bodyText(body: OutMessage): string {
  const parts: string[] = [];
  if ('content' in body && body.content) parts.push(body.content);
  if ('components' in body && Array.isArray(body.components)) {
    for (const c of body.components) {
      if (c.type === ComponentType.TextDisplay) parts.push(c.content);
      if (c.type === ComponentType.Container) {
        for (const inner of c.components) {
          if (inner.type === ComponentType.TextDisplay)
            parts.push(inner.content);
        }
      }
    }
  }
  return parts
    .flatMap((part) => part.split('\n'))
    .filter((line) => !line.startsWith('-# '))
    .join('\n');
}

import type { SessionStartLimit } from '../src/guard.ts';
import type {
  ExecutorCallResult,
  ExecutorConnectResult,
  ExecutorConnectSample,
  ExecutorDropReason,
  MintResult,
  MintSample,
  TeardownReason,
  TurnSandboxSource,
} from '../src/lease.ts';
import type { Fields, Log } from '../src/log.ts';
import type {
  ChatgptSignIn,
  Instruments,
  ProviderErrorKind,
  StoreOp,
  TurnEnd,
  TurnResumeResult,
  TurnSample,
  WebMessageKind,
} from '../src/metrics.ts';
import type { Lane, Mode } from '../src/profiles.ts';
import type { Failure, Route, RouteReason } from '../src/route.ts';
import type { TurnRecord, TurnTokens } from '../src/turn-meter.ts';

export interface Entry {
  level: 'info' | 'warn' | 'error';
  msg: string;
  fields: Fields | undefined;
}

export class RecordingLog implements Log {
  readonly entries: Entry[] = [];
  info(msg: string, fields?: Fields): void {
    this.entries.push({ level: 'info', msg, fields });
  }
  warn(msg: string, fields?: Fields): void {
    this.entries.push({ level: 'warn', msg, fields });
  }
  error(msg: string, fields?: Fields): void {
    this.entries.push({ level: 'error', msg, fields });
  }
  of(msg: string): Entry[] {
    return this.entries.filter((e) => e.msg === msg);
  }
}

interface Timer {
  at: number;
  fn: () => void;
  seq: number;
}

export const NOON_UTC = Date.UTC(2026, 5, 15, 12);

export class FakeClock implements Clock {
  private timers: Timer[] = [];
  private seq = 0;

  constructor(private time = 1_700_000_000_000) {}

  now(): number {
    return this.time;
  }

  after(ms: number, fn: () => void): Handle {
    const timer = { at: this.time + ms, fn, seq: this.seq++ };
    this.timers.push(timer);
    return timer;
  }

  cancel(handle: Handle): void {
    this.timers = this.timers.filter((t) => t !== handle);
  }

  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const handle = this.after(ms, resolve);
      signal?.addEventListener('abort', () => {
        this.cancel(handle);
        reject(signal.reason);
      });
    });
  }

  async advance(ms: number): Promise<void> {
    const target = this.time + ms;
    await settle();
    for (;;) {
      const due = this.timers
        .filter((t) => t.at <= target)
        .sort((a, b) => a.at - b.at || a.seq - b.seq)[0];
      if (!due) break;
      this.timers = this.timers.filter((t) => t !== due);
      this.time = Math.max(this.time, due.at);
      due.fn();
      await settle();
    }
    this.time = target;
    await settle();
  }

  get pendingTimers(): number {
    return this.timers.length;
  }
}

export async function settle(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

export interface Sent {
  channelId: string;
  id: string;
  content: string;
  subtext: string[];
  hasStop: boolean;
  edits: number;
  body: OutMessage;
}

function components(body: OutMessage): APIMessageTopLevelComponent[] {
  return 'components' in body ? body.components : [];
}

function flat(
  list: readonly APIMessageTopLevelComponent[],
): APIMessageTopLevelComponent[] {
  return list.flatMap((c) =>
    c.type === ComponentType.Container ? flat(c.components) : [c],
  );
}

function read(
  body: OutMessage,
): Pick<Sent, 'content' | 'subtext' | 'hasStop' | 'body'> {
  const all = flat(components(body));
  const lines = all.flatMap((c) =>
    c.type === ComponentType.TextDisplay ? c.content.split('\n') : [],
  );
  if ('content' in body) lines.push(body.content);
  return {
    body,
    content: bodyText(body),
    subtext: lines.filter((line) => line.startsWith('-# ')),
    hasStop: all.some(
      (c) =>
        c.type === ComponentType.ActionRow &&
        c.components.some(
          (b) => 'custom_id' in b && b.custom_id.startsWith(STOP_PREFIX),
        ),
    ),
  };
}

interface Posted extends HistoryMessage {
  channelId: string;
}

export class RecordingInstruments implements Instruments {
  readonly turns: TurnEnd[] = [];
  readonly teardowns: TeardownReason[] = [];
  readonly samples: TurnSample[] = [];
  readonly mints: MintResult[] = [];
  readonly mintSamples: MintSample[] = [];
  readonly closes: { code: number; fatal: boolean }[] = [];
  readonly resumes: TurnResumeResult[] = [];
  readonly tools: { tool: string; isError: boolean }[] = [];
  readonly providerErrors: ProviderErrorKind[] = [];
  readonly storeFailures: StoreOp[] = [];
  readonly inboundDrops: {
    channel: ChannelName;
    reason: InboundDropReason;
  }[] = [];
  readonly turnSandboxes: TurnSandboxSource[] = [];
  readonly connects: ExecutorConnectResult[] = [];
  readonly calls: { method: string; result: ExecutorCallResult }[] = [];
  readonly drops: ExecutorDropReason[] = [];
  readonly mcpCalls: string[] = [];
  started = 0;
  readonly startedBy: { profile: string; mode: Mode }[] = [];
  live = 0;
  waiters = 0;
  queued = 0;
  readonly waitersBy: Record<Lane, number> = { interactive: 0, automation: 0 };
  readonly queuedBy: Record<Lane, number> = { interactive: 0, automation: 0 };
  running = 0;
  readonly runningBy: Record<Lane, number> = { interactive: 0, automation: 0 };
  mcp: boolean | null = null;
  pool: { ready: number; wanted: number } | null = null;
  readonly tokenMints: string[] = [];
  readonly tokenStamps: string[] = [];
  appReady: boolean | null = null;
  readonly chatgptStates: (ChatgptSignIn | null)[] = [];
  readonly routes: { route: Route; reason: RouteReason | null }[] = [];
  readonly failures: Failure[] = [];
  primary: boolean | null = null;

  identifyLimit(_limit: SessionStartLimit): void {}
  chatgpt(state: ChatgptSignIn | null): void {
    this.chatgptStates.push(state);
  }
  modelRouted(route: Route, reason: RouteReason | null): void {
    this.routes.push({ route, reason });
  }
  readonly usage: { model: string; profile: string; tokens: TurnTokens }[] = [];
  readonly metered: TurnRecord[] = [];
  modelUsage(model: string, profile: string, tokens: TurnTokens): void {
    this.usage.push({ model, profile, tokens });
  }
  turnMetered(record: TurnRecord): void {
    this.metered.push(record);
  }
  primaryFailed(reason: Failure): void {
    this.failures.push(reason);
  }
  primaryUp(up: boolean | null): void {
    this.primary = up;
  }
  readonly webMessages: { person: string; kind: WebMessageKind }[] = [];
  webMessage(person: string, kind: WebMessageKind): void {
    this.webMessages.push({ person, kind });
  }
  readonly voiceEvents: Parameters<Instruments['discordVoice']>[] = [];
  discordVoice(...args: Parameters<Instruments['discordVoice']>) {
    this.voiceEvents.push(args);
  }
  gatewayClosed(code: number, fatal: boolean): void {
    this.closes.push({ code, fatal });
  }
  minted(result: MintResult, sample?: MintSample): void {
    this.mints.push(result);
    if (sample) this.mintSamples.push(sample);
  }
  sandboxesLive(count: number): void {
    this.live = count;
  }
  sandboxWaiters(count: number, lane: Lane = 'interactive'): void {
    this.waitersBy[lane] = count;
    if (lane === 'interactive') this.waiters = count;
  }
  queueDepth(depth: number, lane: Lane = 'interactive'): void {
    this.queuedBy[lane] = depth;
    if (lane === 'interactive') this.queued = depth;
  }
  turnsRunning(count: number, lane: Lane = 'interactive'): void {
    this.runningBy[lane] = count;
    if (lane === 'interactive') this.running = count;
  }
  githubAppReady(ready: boolean | null): void {
    this.appReady = ready;
  }
  githubTokenMinted(result: string): void {
    this.tokenMints.push(result);
  }
  githubTokenStamped(result: string): void {
    this.tokenStamps.push(result);
  }
  spares(ready: number, wanted: number): void {
    this.pool = { ready, wanted };
  }
  executorConnected(
    result: ExecutorConnectResult,
    _sample: ExecutorConnectSample,
  ) {
    this.connects.push(result);
  }
  executorCall(method: string, result: ExecutorCallResult, _ms: number): void {
    this.calls.push({ method, result });
  }
  executorDropped(reason: ExecutorDropReason): void {
    this.drops.push(reason);
  }
  turnSandbox(source: TurnSandboxSource): void {
    this.turnSandboxes.push(source);
  }
  mcpUp(_server: string, up: boolean): void {
    this.mcp = up;
  }
  mcpCall(_server: string, result: string): void {
    this.mcpCalls.push(result);
  }
  turnStarted(profile: string, mode: Mode): void {
    this.started += 1;
    this.startedBy.push({ profile, mode });
  }
  turnEnded(reason: TurnEnd, sample: TurnSample): void {
    this.turns.push(reason);
    this.samples.push(sample);
  }
  turnResumed(result: TurnResumeResult): void {
    this.resumes.push(result);
  }
  toolEnded(tool: string, isError: boolean): void {
    this.tools.push({ tool, isError });
  }
  providerError(kind: ProviderErrorKind): void {
    this.providerErrors.push(kind);
  }
  storeFailed(op: StoreOp): void {
    this.storeFailures.push(op);
  }
  inboundDropped(channel: ChannelName, reason: InboundDropReason): void {
    this.inboundDrops.push({ channel, reason });
  }
  teardown(reason: TeardownReason): void {
    this.teardowns.push(reason);
  }
}

export class FakeDiscord implements Discord {
  readonly messages: Sent[] = [];
  readonly posted: Posted[] = [];
  historyCalls = 0;
  failHistory: Error | null = null;
  gateHistory: Promise<void> | null = null;
  readonly threads: {
    channelId: string;
    messageId: string;
    name: string;
    id: string;
  }[] = [];
  readonly archived: string[] = [];
  readonly joined: string[] = [];
  readonly acks: string[] = [];
  typing = 0;
  failCreateThread: Error | null = null;
  failEdits: Error | null = null;
  failDeletes: Error | null = null;
  failReactions: Error | null = null;
  readonly dms: { userId: string; content: string }[] = [];
  failDirectMessages: Error | null = null;
  private readonly reactions = new Set<string>();
  private serial = 0;

  constructor(private readonly me = 'bot') {}

  post(channelId: string, content: string, authorId: string, name = 'jawn') {
    this.posted.push({
      channelId,
      id: `h-${++this.serial}`,
      authorId,
      authorName: name,
      authorIsBot: false,
      content,
    });
  }

  async createThread(
    channelId: string,
    messageId: string,
    name: string,
  ): Promise<string> {
    if (this.failCreateThread) throw this.failCreateThread;
    const id = `thread-${++this.serial}`;
    this.threads.push({ channelId, messageId, name, id });
    return id;
  }

  async createMessage(channelId: string, body: OutMessage): Promise<string> {
    const id = `msg-${++this.serial}`;
    const seen = read(body);
    this.messages.push({ channelId, id, ...seen, edits: 0 });
    this.posted.push({
      channelId,
      id,
      authorId: this.me,
      authorName: 'mate',
      authorIsBot: true,
      content: seen.content,
    });
    return id;
  }

  async directMessage(userId: string, body: OutMessage): Promise<string> {
    if (this.failDirectMessages) throw this.failDirectMessages;
    this.dms.push({ userId, content: bodyText(body) });
    return `dm-${++this.serial}`;
  }

  async history(
    channelId: string,
    query: HistoryQuery,
  ): Promise<HistoryMessage[]> {
    this.historyCalls += 1;
    if (this.gateHistory) await this.gateHistory;
    if (this.failHistory) throw this.failHistory;
    const all = this.posted.filter((m) => m.channelId === channelId);
    const end = query.before
      ? all.findIndex((m) => m.id === query.before)
      : all.length;
    return all
      .slice(0, end < 0 ? all.length : end)
      .reverse()
      .slice(0, query.limit);
  }

  async editMessage(
    channelId: string,
    messageId: string,
    body: OutMessage,
  ): Promise<void> {
    if (this.failEdits) throw this.failEdits;
    const message = this.messages.find(
      (m) => m.id === messageId && m.channelId === channelId,
    );
    if (!message) throw new Error(`no message ${messageId}`);
    Object.assign(message, read(body));
    message.edits += 1;
    const entry = this.posted.find((m) => m.id === messageId);
    if (entry) entry.content = message.content;
  }

  async deleteMessage(channelId: string, messageId: string): Promise<void> {
    if (this.failDeletes) throw this.failDeletes;
    const at = this.messages.findIndex(
      (m) => m.id === messageId && m.channelId === channelId,
    );
    if (at < 0) throw new Error(`no message ${messageId}`);
    this.messages.splice(at, 1);
    const entry = this.posted.findIndex((m) => m.id === messageId);
    if (entry >= 0) this.posted.splice(entry, 1);
  }

  async archiveThread(threadId: string): Promise<void> {
    this.archived.push(threadId);
  }

  async joinThread(threadId: string): Promise<void> {
    this.joined.push(threadId);
  }

  async showTyping(): Promise<void> {
    this.typing += 1;
  }

  async ackUpdate(interactionId: string): Promise<void> {
    this.acks.push(interactionId);
  }

  readonly whispers: { interactionId: string; line: string }[] = [];
  async whisperBack(interactionId: string, _token: string, line: string) {
    this.whispers.push({ interactionId, line });
  }

  async react(channelId: string, messageId: string, emoji: string) {
    if (this.failReactions) throw this.failReactions;
    this.reactions.add(`${channelId}/${messageId}/${emoji}`);
  }

  identity = { userId: 'bot', username: 'mate', applicationId: 'app' };
  readonly voiceStates = new Map<string, string | null>();
  async whoAmI() {
    return this.identity;
  }
  async voiceChannelOf(_guildId: string, userId: string) {
    return this.voiceStates.get(userId) ?? null;
  }
  async unreact(channelId: string, messageId: string, emoji: string) {
    this.reactions.delete(`${channelId}/${messageId}/${emoji}`);
  }

  reactionsOn(channelId: string, messageId: string): string[] {
    const prefix = `${channelId}/${messageId}/`;
    return [...this.reactions]
      .filter((r) => r.startsWith(prefix))
      .map((r) => r.slice(prefix.length));
  }

  inThread(threadId: string): Sent[] {
    return this.messages.filter((m) => m.channelId === threadId);
  }

  contentsIn(threadId: string): string[] {
    return this.inThread(threadId).map((m) => m.content);
  }

  channel(options: {
    me: string;
    allowedUserIds: ReadonlySet<string>;
    allowedChannelIds: ReadonlySet<string>;
    clock?: Clock;
  }): Channel {
    const discord = this;
    return {
      name: 'discord',
      me: options.me,
      allowedUserIds: options.allowedUserIds,
      allowedChannelIds: options.allowedChannelIds,
      async openThread(inbound, title) {
        const threadId = await discord.createThread(
          inbound.chat,
          inbound.id,
          title,
        );
        return { channel: 'discord', chat: inbound.chat, thread: threadId };
      },
      async post(ref, text) {
        await discord.createMessage(ref.thread, { content: text });
      },
      async whisper(_ref, userId, line) {
        await discord.directMessage(userId, { content: `-# ${line}` });
      },
      async mark(message, mark) {
        const emoji =
          mark === 'seen'
            ? '👀'
            : mark === 'done'
              ? '✅'
              : mark === 'stopped'
                ? '⏹️'
                : '⚠️';
        if (mark !== 'seen') {
          await discord.unreact(message.chat, message.id, '👀');
        }
        await discord.react(message.chat, message.id, emoji);
      },
      async archive(ref) {
        await discord.archiveThread(ref.thread);
      },
      canvas(ref) {
        const clock = options.clock ?? new FakeClock();
        const startedAt = clock.now();
        let sealed = 0;
        let liveId: string | null = null;
        const render = (
          text: string,
          subtext: string | null,
          withStop: boolean,
        ): OutMessage => {
          const components: APIMessageTopLevelComponent[] = [];
          if (subtext) {
            components.push({
              type: ComponentType.TextDisplay,
              content: subtext,
            });
          }
          if (text) {
            components.push({
              type: ComponentType.TextDisplay,
              content: text,
            });
          }
          if (withStop) {
            components.push({
              type: ComponentType.ActionRow,
              components: [
                {
                  type: ComponentType.Button,
                  style: ButtonStyle.Secondary,
                  label: 'Stop',
                  custom_id: `${STOP_PREFIX}discord:${ref.thread}`,
                },
              ],
            });
          }
          return { components } as unknown as OutMessage;
        };
        const flush = async (
          text: string,
          subtext: string | null,
          withStop: boolean,
        ) => {
          let rest = text.slice(sealed);
          while (rest.length > CHUNK_BUDGET) {
            const [head, tail] = splitAt(rest, CHUNK_BUDGET);
            const body = render(head, null, false);
            if (liveId) {
              await discord.editMessage(ref.thread, liveId, body);
              liveId = null;
            } else {
              await discord.createMessage(ref.thread, body);
            }
            sealed += head.length;
            rest = tail;
          }
          const body = render(rest, subtext, withStop);
          if (!liveId) {
            liveId = await discord.createMessage(ref.thread, body);
          } else {
            await discord.editMessage(ref.thread, liveId, body);
          }
        };
        return {
          async live(text, status) {
            await flush(text, status ? `-# ⟳ ${status}` : null, true);
          },
          async final(text, outcome: Outcome) {
            const seconds = Math.max(
              0,
              Math.floor((clock.now() - startedAt) / 1000),
            );
            const mark =
              outcome === 'stopped'
                ? '⏹️ stopped · '
                : outcome === 'failed'
                  ? '⚠️ failed · '
                  : '✓ ';
            await flush(text, `-# ${mark}${seconds}s`, false);
          },
          async working() {
            discord.typing += 1;
          },
          async tool(_call: ToolCall) {},
          async step(text: string) {
            await discord.createMessage(ref.thread, { content: text });
          },
          lastMessageId() {
            return liveId;
          },
        };
      },
      notice(ref): Notice {
        let messageId: string | null = null;
        return {
          async say(line) {
            const body = { content: line };
            if (!messageId) {
              messageId = await discord.createMessage(ref.thread, body);
            } else {
              await discord.editMessage(ref.thread, messageId, body);
            }
          },
          async done(line) {
            if (!messageId) {
              if (line)
                await discord.createMessage(ref.thread, {
                  content: line,
                });
              return;
            }
            if (line)
              await discord.editMessage(ref.thread, messageId, {
                content: line,
              });
            else await discord.deleteMessage(ref.thread, messageId);
            messageId = null;
          },
        };
      },
      async history(ref, query) {
        return discord.history(ref.thread, query);
      },
    };
  }
}

export function discordRef(id: string, channelId: string): ThreadRef {
  return { channel: 'discord', chat: channelId, thread: id };
}

type Dispatch = Parameters<Parameters<Gateway['on']>[1]>[0];

export class FakeGateway implements DiscordGateway {
  readonly client: Client;
  connects = 0;
  destroys = 0;
  gateBudget: Promise<void> | null = null;
  readonly budget = {
    waitForBudget: async (_signal: AbortSignal) => {
      if (this.gateBudget) await this.gateBudget;
    },
  };
  readonly leaves: { reason: string }[] = [];
  leave = async (reason: string) => {
    this.leaves.push({ reason });
    this.destroys += 1;
  };
  readonly manager = {
    connect: async () => {
      this.connects += 1;
    },
    destroy: async () => {
      this.destroys += 1;
    },
  };
  private deliver: ((dispatch: Dispatch, shardId: number) => unknown) | null =
    null;

  constructor() {
    const gateway: Gateway = {
      getShardCount: () => 1,
      on: (_event, listener) => {
        this.deliver = listener;
        return gateway;
      },
      send: () => {},
    };
    this.client = new Client({ rest: new REST(), gateway });
  }

  dispatch(t: GatewayDispatchEvents, d: unknown): void {
    this.deliver?.({ t, d, op: 0, s: 1 } as Dispatch, 0);
  }
}
