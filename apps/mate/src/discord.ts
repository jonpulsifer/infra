/**
 * Discord as a surface. A turn in flight is one Components V2 card edited in
 * place; the last frame leaves the answer with a one-line subtext footer.
 */
import type { API, Client } from '@discordjs/core';
import type { WebSocketManager } from '@discordjs/ws';
import {
  type APIActionRowComponent,
  type APIButtonComponentWithCustomId,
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
import {
  type Canvas,
  type HistoryMessage,
  type HistoryQuery,
  type Inbound,
  type Inbox,
  type Mark,
  type MessageRef,
  type Notice,
  type Outcome,
  type Surface,
  type SurfaceListener,
  type ThreadRef,
  type ToolCall,
  type ToolState,
  withAttachments,
} from './surface.ts';
import { refusalLine, type Voice, voiceCommand } from './voice.ts';

export type StopRow = APIActionRowComponent<APIButtonComponentWithCustomId>;

/** A Components V2 message carries no `content`. */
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
  /** Opens the DM channel with the user, then posts there. */
  directMessage(userId: string, body: OutMessage): Promise<string>;
  /** A thread's messages, newest first, as Discord returns them. */
  history(channelId: string, query: HistoryQuery): Promise<HistoryMessage[]>;
  /** Who wrote the parent message that started a thread, or null if gone. */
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
  /** Answers a slash command with a line only its user sees. */
  whisperBack(
    interactionId: string,
    token: string,
    line: string,
  ): Promise<void>;
  react(channelId: string, messageId: string, emoji: string): Promise<void>;
  unreact(channelId: string, messageId: string, emoji: string): Promise<void>;
  /** The bot and its application, for a session that resumed without a READY. */
  whoAmI(): Promise<Identity>;
  /** The voice channel a member is in, or null, when the gateway has not said. */
  voiceChannelOf(guildId: string, userId: string): Promise<string | null>;
}

export interface Identity {
  userId: string;
  username: string;
  applicationId: string;
}

export const STOP_PREFIX = 'stop:';
/** Discord's cap on the text of one Components V2 message, all of it summed. */
export const TEXT_CAP = 4000;
/** Timeline entries a live card lists; older ones fold into a count. */
export const TOOLS_SHOWN = 6;
export const TOOL_TITLE_MAX = 90;
/** Room kept on a live card for the status line, the tool list and Stop. */
export const CARD_RESERVE = 1_000;
export const CHUNK_BUDGET = TEXT_CAP - CARD_RESERVE;
const ACCENT = 0x5865f2;
const SUBTEXT = '-# ';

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

/** Discord's small grey text, for anything that is not an answer. */
export function subtext(line: string): string {
  return `${SUBTEXT}${line}`;
}

export function stopRow(key: string): StopRow {
  return {
    type: ComponentType.ActionRow,
    components: [
      {
        type: ComponentType.Button,
        style: ButtonStyle.Secondary,
        label: 'Stop',
        emoji: { name: '⏹️' },
        custom_id: `${STOP_PREFIX}${key}`,
      },
    ],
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

/**
 * A card yields only its answer, since the rest is subtext. A plain line drops
 * its subtext mark so the notice filter's prefixes still match it.
 */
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
/** Discord's own retries stay inside this; the replay must not stall a turn. */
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

/** One card edited in place; each full chunk is sealed as its own message. */
export class DiscordCanvas implements Canvas {
  private sealed = 0;
  private liveId: string | null = null;
  private readonly timeline = new Map<string, Entry>();
  private steps = 0;
  private readonly startedAt: number;

  constructor(
    private readonly api: Discord,
    private readonly threadId: string,
    private readonly key: string,
    private readonly clock: Clock,
  ) {
    this.startedAt = clock.now();
  }

  async working(): Promise<void> {
    await this.api.showTyping(this.threadId);
  }

  /** Remembered for the next frame; the renderer's cadence does the painting. */
  async tool(call: ToolCall): Promise<void> {
    this.timeline.set(`tool:${call.id}`, {
      line: call.title,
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
    const head: APITextDisplayComponent[] = [];
    // While a tool runs, the status is its title, which the list already shows.
    if (status && !running)
      head.push(text(subtext(`${GLYPH.in_progress} ${oneLine(status)}`)));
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
          stopRow(this.key),
        ],
      },
    ];
  }

  private footer(outcome: Outcome, empty: boolean): string {
    // The sandbox card is the lease, not a tool the agent called.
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
    return lead
      ? [lead, ...facts].join(' · ')
      : `${GLYPH.complete} ${facts.join(' · ')}`;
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
    } else {
      this.liveId = await this.api.createMessage(this.threadId, { components });
    }
  }
}

function checklist(entries: readonly Entry[]): string {
  const shown = entries.slice(-TOOLS_SHOWN);
  const lines = shown.map((entry) =>
    subtext(`${GLYPH[entry.state]} ${oneLine(entry.line, TOOL_TITLE_MAX)}`),
  );
  const hidden = entries.length - shown.length;
  if (hidden > 0) lines.unshift(subtext(`… ${hidden} earlier`));
  return lines.join('\n');
}

/**
 * A message, since the typing indicator carries no words and expires after ten
 * seconds. Deleted at the end, since Discord has no empty message.
 */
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

export interface DiscordSurfaceOptions {
  /** The bot user's id. */
  me: string;
  allowedUserIds: ReadonlySet<string>;
  allowedChannelIds: ReadonlySet<string>;
  clock: Clock;
}

export function discordSurface(
  api: Discord,
  options: DiscordSurfaceOptions,
): Surface {
  return {
    name: 'discord',
    me: options.me,
    allowedUserIds: options.allowedUserIds,
    allowedChannelIds: options.allowedChannelIds,
    async openThread(message, title) {
      const id = await api.createThread(message.channelId, message.id, title);
      return { surface: 'discord', channelId: message.channelId, id };
    },
    async post(thread, line) {
      await api.createMessage(thread.id, { content: subtext(line) });
    },
    notice(thread) {
      return new DiscordNotice(api, thread.id);
    },
    history(thread, query) {
      return api.history(thread.id, query);
    },
    canvas(thread) {
      return new DiscordCanvas(
        api,
        thread.id,
        discordKey(thread.id),
        options.clock,
      );
    },
    archive(thread) {
      return api.archiveThread(thread.id);
    },
    mark(message, mark) {
      return markMessage(api, message, mark);
    },
    // A DM needs no gateway intent to send; the user's privacy settings can
    // still refuse it.
    async whisper(_thread, userId, line) {
      await api.directMessage(userId, { content: line });
    },
  };
}

// Both reaction calls are tried; either failing throws once.
async function markMessage(
  api: Discord,
  message: MessageRef,
  mark: Mark,
): Promise<void> {
  if (mark === 'seen') {
    await api.react(message.channelId, message.id, MARK.seen);
    return;
  }
  const results = await Promise.allSettled([
    api.unreact(message.channelId, message.id, MARK.seen),
    api.react(message.channelId, message.id, MARK[mark]),
  ]);
  const failed = results.find((result) => result.status === 'rejected');
  if (failed) throw new Error(plain(failed.reason));
}

export function discordKey(threadId: string): string {
  return `discord:${threadId}`;
}

export function discordThread(threadId: string, channelId = ''): ThreadRef {
  return { surface: 'discord', channelId, id: threadId };
}

/** A gateway MESSAGE_CREATE, flattened by the listener. */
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

/** The fields of a Discord attachment mate describes; it never downloads one. */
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
    surface: 'discord',
    id: message.id,
    channelId: message.channelId,
    // A Discord thread is itself a channel.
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
  /** The voice bridge's side; without it the voice commands answer that there is none. */
  voice?: Voice;
  voiceGuildIds?: ReadonlySet<string>;
  ownerId?: string;
}

/** The gateway: the surface joins the threads on Ready, then its events follow. */
export function discordListener(
  options: DiscordListenerOptions,
): SurfaceListener {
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
    // The surface joins once, on the first READY or, for a resumed session
    // that gets none, once the API has said who the bot is.
    async function arrive(
      who: Identity,
      how: 'ready' | 'resumed',
      guilds?: number,
    ): Promise<void> {
      if (!delivering || arrived) return;
      arrived = true;
      me = who.userId;
      await threads.add(
        discordSurface(api, {
          me,
          allowedUserIds: options.allowedUserIds,
          allowedChannelIds: options.allowedChannelIds,
          clock: options.clock,
        }),
      );
      log.info('ready', {
        how,
        user: who.username,
        userId: me,
        applicationId: who.applicationId,
        guilds,
        surfaces: threads.surfaceNames,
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

    // A resumed session replays dispatches, never a READY, so the bot's
    // identity comes from the API.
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

    // Every READY, not only the first: a fresh identify drops the bot's voice
    // state, and the voice side rejoins a held call.
    client.on(GatewayDispatchEvents.Ready, ({ data }) => {
      if (!delivering || !voice) return;
      void voice.onReady(data.user.id);
    });

    client.on(GatewayDispatchEvents.GuildCreate, ({ data }) => {
      if (!delivering) return;
      if (!voiceGuilds.has(data.id)) {
        log.warn("ignoring a guild that is not mate's", { guildId: data.id });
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
        if (name !== 'join' && name !== 'leave' && name !== 'voice-transcript')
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
              ? voice.transcriptReplies(
                  enabled?.type === ApplicationCommandOptionType.Boolean
                    ? enabled.value
                    : undefined,
                )
              : refusalLine('bridge_not_ready'),
          );
          return;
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
      leaving ??= gateway.leave('mate is shutting down');
      leaving.catch(() => {});
    },
    async close() {
      leaving ??= gateway.leave('mate is shutting down');
      await leaving;
    },
  };
}
