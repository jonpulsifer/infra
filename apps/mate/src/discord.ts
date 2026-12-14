import type { API, Client } from '@discordjs/core';
import type { WebSocketManager } from '@discordjs/ws';
import {
  type APIActionRowComponent,
  type APIButtonComponentWithCustomId,
  type APIButtonComponentWithURL,
  type APIMessageTopLevelComponent,
  type APITextDisplayComponent,
  ApplicationCommandOptionType,
  ButtonStyle,
  ChannelType,
  ComponentType,
  GatewayDispatchEvents,
  InteractionType,
  MessageFlags,
  SeparatorSpacingSize,
} from 'discord-api-types/v10';
import {
  type Canvas,
  type Channel,
  type ChannelListener,
  type HistoryMessage,
  type HistoryQuery,
  type Inbound,
  type Inbox,
  type Mark,
  type MessageRef,
  type Notice,
  type Outcome,
  type ThreadRef,
  type ToolCall,
  type ToolState,
  withAttachments,
} from './channel.ts';
import { type Clock, duration } from './clock.ts';
import {
  clearGlobalCommands,
  type GlobalCommands,
  type GuildCommands,
  registerGuildCommands,
} from './commands.ts';
import type { IdentifyBudget } from './guard.ts';
import { SANDBOX_CARD_ID } from './lease.ts';
import { type Log, plain } from './log.ts';
import { oneLine, splitAt } from './reply.ts';
import { refusalLine, type Voice, voiceCommand } from './voice.ts';
import type { VoiceOption } from './voices.ts';

export type StopRow = APIActionRowComponent<
  APIButtonComponentWithCustomId | APIButtonComponentWithURL
>;

export type OutMessage =
  | { content: string }
  | { components: APIMessageTopLevelComponent[] };

export interface Discord {
  createThread(
    channelId: string,
    messageId: string,
    name: string,
  ): Promise<string>;
  createMessage(channelId: string, body: OutMessage): Promise<string>;
  directMessage(userId: string, body: OutMessage): Promise<string>;
  history(channelId: string, query: HistoryQuery): Promise<HistoryMessage[]>;
  rootAuthor?(channelId: string, threadId: string): Promise<string | null>;
  editMessage(
    channelId: string,
    messageId: string,
    body: OutMessage,
  ): Promise<void>;
  deleteMessage(channelId: string, messageId: string): Promise<void>;
  archiveThread(threadId: string): Promise<void>;
  joinThread(threadId: string): Promise<void>;
  showTyping(channelId: string): Promise<void>;
  ackUpdate(interactionId: string, token: string): Promise<void>;
  whisperBack(
    interactionId: string,
    token: string,
    line: string,
  ): Promise<void>;
  react(channelId: string, messageId: string, emoji: string): Promise<void>;
  unreact(channelId: string, messageId: string, emoji: string): Promise<void>;
  whoAmI(): Promise<Identity>;
  voiceChannelOf(guildId: string, userId: string): Promise<string | null>;
}

export interface Identity {
  userId: string;
  username: string;
  applicationId: string;
}

export const STOP_PREFIX = 'stop:';
export const DISCORD_WEB_REPLY_LABEL = '-# Sent from kthx web\n';
export const DISCORD_WEB_REPLY_MAX = 2_000 - DISCORD_WEB_REPLY_LABEL.length;
export const TEXT_CAP = 4000;
export const TOOLS_SHOWN = 6;
export const TOOL_TITLE_MAX = 90;
export const CARD_RESERVE = 1_000;
export const CHUNK_BUDGET = TEXT_CAP - CARD_RESERVE;
const ACCENT = 0x5865f2;
const SUBTEXT = '-# ';

export function discordWebReply(content: string): string | null {
  return content.startsWith(DISCORD_WEB_REPLY_LABEL)
    ? content.slice(DISCORD_WEB_REPLY_LABEL.length)
    : null;
}

const GLYPH: Record<ToolState | 'step', string> = {
  in_progress: '⟳',
  complete: '✓',
  error: '✗',
  step: '💬',
};

const MARK: Record<Mark, string> = {
  seen: '👀',
  done: '✅',
  stopped: '⏹️',
  failed: '⚠️',
};

export function subtext(line: string): string {
  return `${SUBTEXT}${line}`;
}

export function stopRow(key: string, sessionUrl?: string): StopRow {
  const components: (
    | APIButtonComponentWithCustomId
    | APIButtonComponentWithURL
  )[] = [
    {
      type: ComponentType.Button,
      style: ButtonStyle.Secondary,
      label: 'Stop',
      emoji: { name: '⏹️' },
      custom_id: `${STOP_PREFIX}${key}`,
    },
  ];
  if (sessionUrl) {
    components.push({
      type: ComponentType.Button,
      style: ButtonStyle.Link,
      label: 'Open in kthx',
      url: sessionUrl,
    });
  }
  return {
    type: ComponentType.ActionRow,
    components,
  };
}

function text(content: string): APITextDisplayComponent {
  return { type: ComponentType.TextDisplay, content };
}

function texts(components: readonly APIMessageTopLevelComponent[]): string[] {
  return components.flatMap((component) => {
    if (component.type === ComponentType.TextDisplay)
      return [component.content];
    if (component.type === ComponentType.Container)
      return texts(component.components);
    return [];
  });
}

export function spoken(message: {
  content?: string;
  components?: readonly APIMessageTopLevelComponent[];
}): string {
  const displays = texts(message.components ?? []);
  if (displays.length > 0)
    return displays.filter((line) => !line.startsWith(SUBTEXT)).join('\n\n');
  const content = message.content ?? '';
  return content.startsWith(SUBTEXT) ? content.slice(SUBTEXT.length) : content;
}

const NO_MENTIONS = { parse: [] as never[] };
const HISTORY_TIMEOUT_MS = 10_000;

function wire(body: OutMessage) {
  return 'components' in body
    ? { flags: MessageFlags.IsComponentsV2, components: body.components }
    : { content: body.content, components: [] };
}

export function discordOver(api: API): Discord {
  return {
    async createThread(channelId, messageId, name) {
      const thread = await api.channels.createThread(
        channelId,
        { name },
        messageId,
      );
      return thread.id;
    },
    async createMessage(channelId, body) {
      const message = await api.channels.createMessage(channelId, {
        ...wire(body),
        allowed_mentions: NO_MENTIONS,
      });
      return message.id;
    },
    async directMessage(userId, body) {
      const dm = await api.users.createDM(userId);
      const message = await api.channels.createMessage(dm.id, {
        ...wire(body),
        allowed_mentions: NO_MENTIONS,
      });
      return message.id;
    },
    async rootAuthor(channelId, threadId) {
      try {
        const message = await api.channels.getMessage(channelId, threadId);
        return message.author.id;
      } catch (error) {
        if ((error as { status?: number }).status === 404) return null;
        throw error;
      }
    },
    async history(channelId, query) {
      const messages = await api.channels.getMessages(
        channelId,
        { limit: query.limit, before: query.before },
        { signal: AbortSignal.timeout(HISTORY_TIMEOUT_MS) },
      );
      return messages.map((message) => ({
        id: message.id,
        authorId: message.author.id,
        authorName: message.author.global_name ?? message.author.username,
        authorIsBot: message.author.bot ?? false,
        content: withAttachments(
          spoken(message),
          discordFiles(message.attachments),
        ),
      }));
    },
    async editMessage(channelId, messageId, body) {
      await api.channels.editMessage(channelId, messageId, {
        ...wire(body),
        allowed_mentions: NO_MENTIONS,
      });
    },
    async deleteMessage(channelId, messageId) {
      await api.channels.deleteMessage(channelId, messageId);
    },
    async archiveThread(threadId) {
      await api.channels.edit(threadId, { archived: true });
    },
    async joinThread(threadId) {
      await api.threads.join(threadId);
    },
    async showTyping(channelId) {
      await api.channels.showTyping(channelId);
    },
    async ackUpdate(interactionId, token) {
      await api.interactions.deferMessageUpdate(interactionId, token);
    },
    async whisperBack(interactionId, token, line) {
      await api.interactions.reply(interactionId, token, {
        content: line,
        flags: MessageFlags.Ephemeral,
      });
    },
    async react(channelId, messageId, emoji) {
      await api.channels.addMessageReaction(channelId, messageId, emoji);
    },
    async unreact(channelId, messageId, emoji) {
      await api.channels.deleteOwnMessageReaction(channelId, messageId, emoji);
    },
    async whoAmI() {
      const [user, application] = await Promise.all([
        api.users.getCurrent(),
        api.applications.getCurrent(),
      ]);
      return {
        userId: user.id,
        username: user.username,
        applicationId: application.id,
      };
    },
    async voiceChannelOf(guildId, userId) {
      try {
        const state = await api.voice.getUserVoiceState(guildId, userId);
        return state.channel_id ?? null;
      } catch (error) {
        if ((error as { status?: number }).status === 404) return null;
        throw error;
      }
    },
  };
}

interface Entry {
  line: string;
  state: ToolState | 'step';
}

export class DiscordCanvas implements Canvas {
  private sealed = 0;
  private liveId: string | null = null;
  private lastId: string | null = null;
  private readonly timeline = new Map<string, Entry>();
  private steps = 0;
  private readonly startedAt: number;

  constructor(
    private readonly api: Discord,
    private readonly threadId: string,
    private readonly key: string,
    private readonly clock: Clock,
    private readonly sessionUrl?: string,
  ) {
    this.startedAt = clock.now();
  }

  lastMessageId(): string | null {
    return this.lastId;
  }

  async working(): Promise<void> {
    await this.api.showTyping(this.threadId);
  }

  async tool(call: ToolCall): Promise<void> {
    this.timeline.set(`tool:${call.id}`, {
      line: call.subagent ? formatSubagentDiscordLine(call) : call.title,
      state: call.state,
    });
  }

  async step(line: string): Promise<void> {
    this.steps += 1;
    this.timeline.set(`step:${this.steps}`, { line, state: 'step' });
  }

  async live(answer: string, status: string | null): Promise<void> {
    const tail = await this.seal(answer);
    await this.send(this.card(tail, status));
  }

  async final(answer: string, outcome: Outcome): Promise<void> {
    const tail = await this.seal(answer);
    if (!tail && !this.liveId && outcome === 'failed') return;
    const components: APITextDisplayComponent[] = [];
    if (tail) components.push(text(tail));
    components.push(text(subtext(this.footer(outcome, !answer.trim()))));
    await this.send(components);
  }

  private card(
    tail: string,
    status: string | null,
  ): APIMessageTopLevelComponent[] {
    const entries = [...this.timeline.values()];
    const running = entries.some((entry) => entry.state === 'in_progress');
    const toolCount = [...this.timeline].filter(
      ([key, entry]) =>
        entry.state !== 'step' && key !== `tool:${SANDBOX_CARD_ID}`,
    ).length;
    const elapsed = duration(this.clock.now() - this.startedAt);
    const head: APITextDisplayComponent[] = [];
    if (status && !running) {
      const detail =
        toolCount > 0
          ? `${oneLine(status)} · ${toolCount} tool${toolCount === 1 ? '' : 's'} · ${elapsed}`
          : oneLine(status);
      head.push(text(subtext(`${GLYPH.in_progress} ${detail}`)));
    } else if (running && toolCount > 1) {
      head.push(
        text(subtext(`${GLYPH.in_progress} ${toolCount} tools · ${elapsed}`)),
      );
    }
    if (entries.length > 0) head.push(text(checklist(entries)));
    if (head.length === 0 && !tail)
      head.push(text(subtext(`${GLYPH.in_progress} working`)));
    return [
      {
        type: ComponentType.Container,
        accent_color: ACCENT,
        components: [
          ...head,
          ...(head.length > 0 && tail
            ? [
                {
                  type: ComponentType.Separator as const,
                  divider: true,
                  spacing: SeparatorSpacingSize.Small,
                },
              ]
            : []),
          ...(tail ? [text(tail)] : []),
          stopRow(this.key, this.sessionUrl),
        ],
      },
    ];
  }

  private footer(outcome: Outcome, empty: boolean): string {
    const tools = [...this.timeline].filter(
      ([key, entry]) =>
        entry.state !== 'step' && key !== `tool:${SANDBOX_CARD_ID}`,
    ).length;
    const facts = [
      ...(tools > 0 ? [`${tools} tool${tools === 1 ? '' : 's'}`] : []),
      duration(this.clock.now() - this.startedAt),
    ];
    const lead =
      outcome === 'stopped'
        ? `${MARK.stopped} stopped`
        : outcome === 'failed'
          ? `${MARK.failed} failed`
          : empty
            ? `${GLYPH.complete} no reply`
            : null;
    const base = lead
      ? [lead, ...facts].join(' · ')
      : `${GLYPH.complete} ${facts.join(' · ')}`;
    return this.sessionUrl
      ? `${base} · [Open in kthx](${this.sessionUrl})`
      : base;
  }

  private async seal(answer: string): Promise<string> {
    let live = answer.slice(this.sealed);
    while (live.length > CHUNK_BUDGET) {
      const [head, rest] = splitAt(live, CHUNK_BUDGET);
      await this.send([text(head)]);
      this.liveId = null;
      this.sealed += head.length;
      live = rest;
    }
    return live;
  }

  private async send(components: APIMessageTopLevelComponent[]): Promise<void> {
    if (this.liveId) {
      await this.api.editMessage(this.threadId, this.liveId, { components });
      this.lastId = this.liveId;
    } else {
      this.liveId = await this.api.createMessage(this.threadId, { components });
      this.lastId = this.liveId;
    }
  }
}

export function formatSubagentDiscordLine(call: ToolCall): string {
  const sub = call.subagent;
  if (!sub) return call.title;
  const who = sub.agent ? `${sub.role}/${sub.agent}` : sub.role;
  const header = sub.model ? `[${who} · ${sub.model}]` : `[${who}]`;
  const parts: string[] = [];
  if (sub.branch) parts.push(sub.branch);
  if (sub.status === 'running') {
    parts.push(sub.currentTool ? tidyLine(sub.currentTool) : 'working…');
  } else if (sub.summary) {
    parts.push(oneLine(sub.summary, 60));
  } else {
    parts.push(sub.status);
  }
  if (sub.toolCount && sub.toolCount > 0) {
    parts.push(`${sub.toolCount} tool${sub.toolCount === 1 ? '' : 's'}`);
  }
  return `${header} ${parts.join(' · ')}`;
}

export function tidyLine(line: string): string {
  if (line.startsWith('$ cd /workspace && ')) {
    return `$ ${line.slice('$ cd /workspace && '.length)}`;
  }
  const sub = /^\$ cd \/workspace\/([^\s&]+)\s*&&\s*(.+)$/.exec(line);
  if (sub) return `$ [${sub[1]}] ${sub[2]}`;
  return line;
}

function checklist(entries: readonly Entry[]): string {
  const collapsed: {
    line: string;
    state: ToolState | 'step';
    count: number;
  }[] = [];
  for (const entry of entries) {
    const formatted = tidyLine(entry.line);
    const prev = collapsed.at(-1);
    if (prev && prev.state === entry.state && prev.line === formatted) {
      prev.count += 1;
    } else {
      collapsed.push({ line: formatted, state: entry.state, count: 1 });
    }
  }
  const shown = collapsed.slice(-TOOLS_SHOWN);
  const lines = shown.map((entry) => {
    const label =
      entry.count > 1 ? `${entry.line} (×${entry.count})` : entry.line;
    return subtext(`${GLYPH[entry.state]} ${oneLine(label, TOOL_TITLE_MAX)}`);
  });
  const hidden = collapsed.length - shown.length;
  if (hidden > 0) lines.unshift(subtext(`… ${hidden} earlier`));
  return lines.join('\n');
}

export class DiscordNotice implements Notice {
  private id: string | null = null;

  constructor(
    private readonly api: Discord,
    private readonly threadId: string,
  ) {}

  async say(line: string): Promise<void> {
    const body = { content: subtext(line) };
    if (this.id) {
      await this.api.editMessage(this.threadId, this.id, body);
      return;
    }
    this.id = await this.api.createMessage(this.threadId, body);
  }

  async done(line: string | null): Promise<void> {
    if (line !== null) {
      await this.say(line);
      return;
    }
    const id = this.id;
    this.id = null;
    if (id) await this.api.deleteMessage(this.threadId, id);
  }
}

export interface DiscordChannelOptions {
  me: string;
  allowedUserIds: ReadonlySet<string>;
  allowedChannelIds: ReadonlySet<string>;
  clock: Clock;
  sessionUrl?: (key: string) => string;
  ownerId?: string;
}

export function discordChannel(
  api: Discord,
  options: DiscordChannelOptions,
): Channel {
  const webReplyAuthor =
    options.ownerId ??
    (options.allowedUserIds.size === 1
      ? [...options.allowedUserIds][0]
      : undefined);
  return {
    name: 'discord',
    me: options.me,
    allowedUserIds: options.allowedUserIds,
    allowedChannelIds: options.allowedChannelIds,
    async openThread(message, title) {
      const id = await api.createThread(message.chat, message.id, title);
      return { channel: 'discord', chat: message.chat, thread: id };
    },
    async post(thread, line) {
      await api.createMessage(thread.thread, { content: subtext(line) });
    },
    notice(thread) {
      return new DiscordNotice(api, thread.thread);
    },
    async history(thread, query) {
      const page = await api.history(thread.thread, query);
      return page.map((message) => {
        if (message.authorId === options.me) {
          const web = discordWebReply(message.content);
          if (web !== null) {
            return {
              ...message,
              ...(webReplyAuthor ? { authorId: webReplyAuthor } : {}),
              authorIsBot: false,
              content: web,
            };
          }
        }
        return message;
      });
    },
    canvas(thread) {
      const key = discordKey(thread.thread);
      return new DiscordCanvas(
        api,
        thread.thread,
        key,
        options.clock,
        options.sessionUrl?.(key),
      );
    },
    archive(thread) {
      return api.archiveThread(thread.thread);
    },
    mark(message, mark) {
      return markMessage(api, message, mark);
    },
    async whisper(_thread, userId, line) {
      await api.directMessage(userId, { content: line });
    },
  };
}

async function markMessage(
  api: Discord,
  message: MessageRef,
  mark: Mark,
): Promise<void> {
  if (mark === 'seen') {
    await api.react(message.chat, message.id, MARK.seen);
    return;
  }
  const results = await Promise.allSettled([
    api.unreact(message.chat, message.id, MARK.seen),
    api.react(message.chat, message.id, MARK[mark]),
  ]);
  const failed = results.find((result) => result.status === 'rejected');
  if (failed) throw new Error(plain(failed.reason));
}

export function discordKey(threadId: string): string {
  return `discord:${threadId}`;
}

export function discordThread(threadId: string, channelId = ''): ThreadRef {
  return { channel: 'discord', chat: channelId, thread: threadId };
}

export interface DiscordMessage {
  id: string;
  guildId: string | null;
  channelId: string;
  authorId: string;
  authorIsBot: boolean;
  content: string;
  mentionsMe: boolean;
  attachments?: readonly DiscordFile[];
}

export interface DiscordFile {
  filename: string;
  content_type?: string;
  size: number;
}

export function discordFiles(files: readonly DiscordFile[] | undefined) {
  return (files ?? []).map((file) => ({
    name: file.filename,
    type: file.content_type ?? null,
    bytes: file.size,
  }));
}

export function discordInbound(
  message: DiscordMessage,
  guildId: string,
): Inbound | null {
  if (message.guildId !== guildId) return null;
  return {
    channel: 'discord',
    id: message.id,
    chat: message.channelId,
    threadId: message.channelId,
    authorId: message.authorId,
    authorIsBot: message.authorIsBot,
    content: withAttachments(
      message.content,
      discordFiles(message.attachments),
    ),
    mentionsMe: message.mentionsMe,
  };
}

export interface DiscordGateway {
  client: Pick<Client, 'on' | 'once'>;
  manager: Pick<WebSocketManager, 'connect' | 'destroy'>;
  budget: Pick<IdentifyBudget, 'waitForBudget'>;
  leave(reason: string): Promise<void>;
}

export interface DiscordListenerOptions {
  gateway: DiscordGateway;
  api: Discord;
  commands: GlobalCommands & GuildCommands;
  guildId: string;
  allowedUserIds: ReadonlySet<string>;
  allowedChannelIds: ReadonlySet<string>;
  clock: Clock;
  log: Log;
  voice?: Voice;
  voiceGuildIds?: ReadonlySet<string>;
  ownerId?: string;
  voices?: readonly VoiceOption[];
  sessionUrl?: (key: string) => string;
}

export function discordListener(
  options: DiscordListenerOptions,
): ChannelListener {
  const { gateway, api, guildId, log, voice } = options;
  const { client } = gateway;
  let delivering = false;
  let leaving: Promise<void> | null = null;
  let me = '';
  const voiceGuilds = new Set([guildId, ...(options.voiceGuildIds ?? [])]);
  const ownerId =
    options.ownerId ??
    (options.allowedUserIds.size === 1
      ? [...options.allowedUserIds][0]
      : undefined);

  async function onVoiceCommand(
    command: 'join' | 'leave',
    userId: string,
    channelId: string,
    answer: (line: string) => Promise<void>,
    targetGuild = guildId,
    targetChannel?: string,
  ): Promise<void> {
    if (userId !== ownerId || !options.allowedUserIds.has(userId)) {
      await answer(refusalLine('not_allowed'));
      return;
    }
    if (!voice) {
      await answer(refusalLine('bridge_not_ready'));
      return;
    }
    const result =
      command === 'join'
        ? await voice.join(
            userId,
            targetGuild === guildId ? channelId : null,
            targetGuild,
            targetChannel,
          )
        : await voice.leave(userId);
    if (result.ok) {
      await answer(command === 'join' ? 'on my way' : 'leaving');
      return;
    }
    log.info('voice command refused', { command, reason: result.reason });
    await answer(refusalLine(result.reason));
  }

  function listen(threads: Inbox): void {
    let arrived = false;
    async function arrive(
      who: Identity,
      how: 'ready' | 'resumed',
      guilds?: number,
    ): Promise<void> {
      if (!delivering || arrived) return;
      arrived = true;
      me = who.userId;
      await threads.add(
        discordChannel(api, {
          me,
          allowedUserIds: options.allowedUserIds,
          allowedChannelIds: options.allowedChannelIds,
          clock: options.clock,
          ...(options.sessionUrl ? { sessionUrl: options.sessionUrl } : {}),
          ...(ownerId ? { ownerId } : {}),
        }),
      );
      log.info('ready', {
        how,
        user: who.username,
        userId: me,
        applicationId: who.applicationId,
        guilds,
        channels: threads.channelNames,
      });
      try {
        await clearGlobalCommands(options.commands, who.applicationId, log);
      } catch (error) {
        log.warn('global command cleanup failed', { error: plain(error) });
      }
      await Promise.all(
        [...voiceGuilds].map((id) =>
          registerGuildCommands(
            options.commands,
            who.applicationId,
            id,
            log,
            options.voices ?? voice?.availableVoices(),
          ).catch((error) => {
            log.warn('guild command registration failed', {
              guildId: id,
              error: plain(error),
            });
          }),
        ),
      );
    }

    client.on(GatewayDispatchEvents.Ready, ({ data }) => {
      void arrive(
        {
          userId: data.user.id,
          username: data.user.username,
          applicationId: data.application.id,
        },
        'ready',
        data.guilds.length,
      );
    });

    client.on(GatewayDispatchEvents.Resumed, async () => {
      if (!delivering || arrived) return;
      let who: Identity;
      try {
        who = await api.whoAmI();
      } catch (error) {
        log.error('resumed, but the API would not say who the bot is', {
          error: plain(error),
        });
        return;
      }
      voice?.onResumed(who.userId);
      await arrive(who, 'resumed');
    });

    client.on(GatewayDispatchEvents.Ready, ({ data }) => {
      if (!delivering || !voice) return;
      void voice.onReady(data.user.id);
    });

    client.on(GatewayDispatchEvents.GuildCreate, ({ data }) => {
      if (!delivering) return;
      if (!voiceGuilds.has(data.id)) {
        log.warn("ignoring a guild that is not Crew's", { guildId: data.id });
        return;
      }
      voice?.onGuildCreate(data.voice_states, data.id);
      if (data.id !== guildId) return;
      for (const channel of data.channels) {
        if (options.allowedChannelIds.has(channel.id)) {
          log.info('allowed channel', {
            channelId: channel.id,
            name: channel.name,
          });
        }
      }
      for (const thread of data.threads) {
        if (thread.owner_id === me && thread.parent_id) {
          threads.adopt(discordThread(thread.id, thread.parent_id));
        }
      }
      log.info('guild ready', {
        guildId: data.id,
        activeThreads: data.threads.length,
      });
    });

    client.on(GatewayDispatchEvents.ThreadCreate, async ({ data }) => {
      if (!delivering) return;
      if (data.guild_id !== guildId || data.owner_id !== me || !data.parent_id)
        return;
      threads.adopt(discordThread(data.id, data.parent_id));
      await api.joinThread(data.id).catch((error) =>
        log.warn('thread join failed', {
          threadId: data.id,
          error: plain(error),
        }),
      );
    });

    client.on(GatewayDispatchEvents.ThreadUpdate, ({ data }) => {
      if (!delivering) return;
      if (data.thread_metadata?.archived) {
        void threads.onThreadArchived(
          discordThread(data.id, data.parent_id ?? ''),
        );
      }
    });

    client.on(GatewayDispatchEvents.ThreadDelete, ({ data }) => {
      if (!delivering) return;
      void threads.onThreadDeleted(
        discordThread(data.id, data.parent_id ?? ''),
      );
    });

    client.on(GatewayDispatchEvents.VoiceStateUpdate, ({ data }) => {
      if (!delivering) return;
      void voice?.onVoiceStateUpdate(data);
    });

    client.on(GatewayDispatchEvents.VoiceServerUpdate, ({ data }) => {
      if (!delivering) return;
      voice?.onVoiceServerUpdate(data);
    });

    client.on(GatewayDispatchEvents.MessageCreate, ({ data }) => {
      if (!delivering) return;
      if (data.guild_id === guildId && !data.author.bot) {
        const mentioned = data.mentions.some((user) => user.id === me);
        const command = mentioned ? voiceCommand(data.content, me) : null;
        if (command) {
          void onVoiceCommand(
            command,
            data.author.id,
            data.channel_id,
            (line) =>
              api
                .createMessage(data.channel_id, { content: subtext(line) })
                .then(() => {}),
          );
          return;
        }
      }
      const inbound = discordInbound(
        {
          id: data.id,
          guildId: data.guild_id ?? null,
          channelId: data.channel_id,
          authorId: data.author.id,
          authorIsBot: data.author.bot ?? false,
          content: data.content,
          mentionsMe: data.mentions.some((user) => user.id === me),
          attachments: data.attachments,
        },
        guildId,
      );
      if (inbound) void threads.onMessage(inbound);
    });

    client.on(GatewayDispatchEvents.InteractionCreate, ({ data }) => {
      if (!delivering) return;
      if (data.type === InteractionType.ApplicationCommand) {
        const name = data.data.name;
        if (
          name !== 'join' &&
          name !== 'leave' &&
          name !== 'voice' &&
          name !== 'voice-transcript'
        )
          return;
        const userId = data.member?.user.id ?? data.user?.id;
        const answer = (line: string) =>
          api.whisperBack(data.id, data.token, line);
        if (
          !data.guild_id ||
          !voiceGuilds.has(data.guild_id) ||
          !userId ||
          userId !== ownerId ||
          !options.allowedUserIds.has(userId)
        ) {
          void answer(refusalLine('not_allowed'));
          return;
        }
        const command = data.data;
        const args = 'options' in command ? command.options : undefined;
        if (name === 'voice-transcript') {
          const enabled = args?.find(
            (arg) =>
              arg.name === 'enabled' &&
              arg.type === ApplicationCommandOptionType.Boolean,
          );
          void answer(
            voice
              ? voice.transcripts(
                  enabled?.type === ApplicationCommandOptionType.Boolean
                    ? enabled.value
                    : undefined,
                )
              : refusalLine('bridge_not_ready'),
          );
          return;
        }
        if (name === 'voice') {
          const voiceArg = args?.find(
            (arg) =>
              arg.name === 'name' &&
              arg.type === ApplicationCommandOptionType.String,
          );
          void answer(
            voice
              ? voice.voiceCommand(
                  voiceArg?.type === ApplicationCommandOptionType.String
                    ? voiceArg.value
                    : undefined,
                )
              : refusalLine('bridge_not_ready'),
          );
          return;
        }
        if (name === 'join') {
          const voiceArg = args?.find(
            (arg) =>
              arg.name === 'voice' &&
              arg.type === ApplicationCommandOptionType.String,
          );
          if (voiceArg?.type === ApplicationCommandOptionType.String && voice) {
            const selected = voice.selectVoice(voiceArg.value);
            if (!selected.ok) {
              void answer(selected.message);
              return;
            }
          }
        }
        const target = args?.find((arg) => arg.name === 'channel');
        if (
          target &&
          (target.type !== ApplicationCommandOptionType.Channel ||
            !(
              'resolved' in command &&
              command.resolved &&
              'channels' in command.resolved
            ) ||
            command.resolved?.channels?.[target.value]?.type !==
              ChannelType.GuildVoice)
        ) {
          void answer('Choose a voice channel in this server.');
          return;
        }
        void onVoiceCommand(
          name,
          userId,
          data.channel.id,
          answer,
          data.guild_id,
          target?.value,
        );
        return;
      }
      if (data.type !== InteractionType.MessageComponent) return;
      if (data.data.component_type !== ComponentType.Button) return;
      const customId = data.data.custom_id;
      if (!customId.startsWith(STOP_PREFIX)) return;
      const userId = data.member?.user.id ?? data.user?.id ?? '';
      void threads.onStop(customId.slice(STOP_PREFIX.length), userId, () =>
        api.ackUpdate(data.id, data.token),
      );
    });
  }

  return {
    async start(threads) {
      delivering = true;
      listen(threads);
      await gateway.budget.waitForBudget(new AbortController().signal);
      await gateway.manager.connect();
    },
    stop() {
      delivering = false;
      void voice?.stop();
      leaving ??= gateway.leave('Crew is shutting down');
      leaving.catch(() => {});
    },
    async close() {
      leaving ??= gateway.leave('Crew is shutting down');
      await leaving;
    },
  };
}
