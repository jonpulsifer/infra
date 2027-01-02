import type { API, ApplicationCommandsAPI, Client } from '@discordjs/core';
import type { WebSocketManager } from '@discordjs/ws';
import {
  type APIMessageTopLevelComponent,
  ApplicationCommandOptionType,
  ApplicationCommandType,
  ChannelType,
  ComponentType,
  GatewayDispatchEvents,
  InteractionType,
  MessageFlags,
  type RESTPutAPIApplicationGuildCommandsJSONBody,
} from 'discord-api-types/v10';
import type {
  ChannelListener,
  HistoryMessage,
  HistoryQuery,
  Inbox,
} from './channel.ts';
import type { Clock } from './clock.ts';
import type { IdentifyBudget } from './guard.ts';
import { type Log, plain } from './log.ts';
import { refusalLine, type Voice } from './voice.ts';
import type { VoiceOption } from './voices.ts';

export type OutMessage =
  { content: string } | { components: APIMessageTopLevelComponent[] };

export interface Identity {
  userId: string;
  username: string;
  applicationId: string;
}

export interface Discord {
  createThread(
    channelId: string,
    messageId: string,
    name: string,
  ): Promise<string>;
  createMessage(channelId: string, body: OutMessage): Promise<string>;
  directMessage(userId: string, body: OutMessage): Promise<string>;
  history(channelId: string, query: HistoryQuery): Promise<HistoryMessage[]>;
  editMessage(
    channelId: string,
    messageId: string,
    body: OutMessage,
  ): Promise<void>;
  deleteMessage(channelId: string, messageId: string): Promise<void>;
  ackUpdate(interactionId: string, token: string): Promise<void>;
  whisperBack(
    interactionId: string,
    token: string,
    line: string,
  ): Promise<void>;
  whoAmI(): Promise<Identity>;
  voiceChannelOf(guildId: string, userId: string): Promise<string | null>;
}

const SUBTEXT = '-# ';
const NO_MENTIONS = { parse: [] as [] };

export function subtext(line: string): string {
  return `${SUBTEXT}${line}`;
}

function wire(body: OutMessage) {
  if ('content' in body) return { content: body.content };
  return {
    components: body.components,
    flags: MessageFlags.IsComponentsV2,
  };
}

export function guildCommands(
  voices: readonly VoiceOption[] = [],
): RESTPutAPIApplicationGuildCommandsJSONBody {
  const choices = voices.slice(0, 25).map((voice) => ({
    name: voice.label,
    value: voice.id,
  }));
  return [
    {
      type: ApplicationCommandType.ChatInput,
      name: 'join',
      description: 'Join a voice channel',
      options: [
        {
          type: ApplicationCommandOptionType.Channel,
          name: 'channel',
          description: 'Voice channel (defaults to yours)',
          channel_types: [ChannelType.GuildVoice],
        },
        {
          type: ApplicationCommandOptionType.String,
          name: 'voice',
          description: 'Voice to speak with',
          ...(choices.length > 0 ? { choices } : {}),
        },
      ],
    },
    {
      type: ApplicationCommandType.ChatInput,
      name: 'leave',
      description: 'Leave the voice channel',
    },
    {
      type: ApplicationCommandType.ChatInput,
      name: 'voice',
      description: 'Show or switch the speaking voice',
      options: [
        {
          type: ApplicationCommandOptionType.String,
          name: 'name',
          description: 'Voice to switch to',
          ...(choices.length > 0 ? { choices } : {}),
        },
      ],
    },
    {
      type: ApplicationCommandType.ChatInput,
      name: 'voice-transcript',
      description:
        'Show or change whether voice transcripts are copied to the call thread',
      options: [
        {
          type: ApplicationCommandOptionType.Boolean,
          name: 'enabled',
          description: 'Copy both sides of the call to the call thread',
        },
      ],
    },
  ];
}

export async function registerGuildCommands(
  api: Pick<ApplicationCommandsAPI, 'bulkOverwriteGuildCommands'>,
  applicationId: string,
  guildId: string,
  log: Log,
  voices: readonly VoiceOption[] = [],
): Promise<void> {
  const body = guildCommands(voices);
  await api.bulkOverwriteGuildCommands(applicationId, guildId, body);
  log.info('guild commands registered', {
    guildId,
    names: body.map((command) => command.name),
  });
}

export async function clearGlobalCommands(
  api: Pick<
    ApplicationCommandsAPI,
    'getGlobalCommands' | 'bulkOverwriteGlobalCommands'
  >,
  applicationId: string,
  log: Log,
): Promise<string[]> {
  const existing = await api.getGlobalCommands(applicationId);
  const names = existing.map((command) => command.name).sort();
  if (names.length > 0) {
    await api.bulkOverwriteGlobalCommands(applicationId, []);
  }
  log.info('global commands cleared', {
    applicationId,
    deleted: names.length,
    names,
  });
  return names;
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
    async history(channelId, query) {
      const messages = await api.channels.getMessages(
        channelId,
        { limit: query.limit, before: query.before },
        { signal: AbortSignal.timeout(10_000) },
      );
      return messages.map((message) => ({
        id: message.id,
        authorId: message.author.id,
        authorName: message.author.global_name ?? message.author.username,
        authorIsBot: message.author.bot ?? false,
        content: message.content,
        timestamp: Date.parse(message.timestamp),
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
    async ackUpdate(interactionId, token) {
      await api.interactions.deferMessageUpdate(interactionId, token);
    },
    async whisperBack(interactionId, token, line) {
      await api.interactions.reply(interactionId, token, {
        content: subtext(line),
        flags: MessageFlags.Ephemeral,
        allowed_mentions: NO_MENTIONS,
      });
    },
    async whoAmI() {
      const app = await api.applications.getCurrent();
      return {
        userId: app.bot?.id ?? app.id,
        username: app.bot?.username ?? app.name,
        applicationId: app.id,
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

export interface DiscordGateway {
  client: Client;
  manager: Pick<WebSocketManager, 'connect' | 'destroy'>;
  budget: Pick<IdentifyBudget, 'waitForBudget'>;
  leave(reason: string): Promise<void>;
}

export interface DiscordListenerOptions {
  gateway: DiscordGateway;
  api: Discord;
  commands: Pick<
    ApplicationCommandsAPI,
    | 'getGlobalCommands'
    | 'bulkOverwriteGlobalCommands'
    | 'bulkOverwriteGuildCommands'
  >;
  guildId: string;
  allowedUserIds: ReadonlySet<string>;
  allowedChannelIds?: ReadonlySet<string>;
  clock: Clock;
  log: Log;
  voice?: Voice;
  voiceGuildIds?: ReadonlySet<string>;
  ownerId?: string;
  voices?: readonly VoiceOption[];
}

export function discordListener(
  options: DiscordListenerOptions,
): ChannelListener {
  const { gateway, api, guildId, log, voice } = options;
  const { client } = gateway;
  let delivering = false;
  let leaving: Promise<void> | null = null;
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

  function listen(_threads: Inbox): void {
    let arrived = false;
    async function arrive(
      who: Identity,
      how: 'ready' | 'resumed',
      guilds?: number,
    ): Promise<void> {
      if (!delivering || arrived) return;
      arrived = true;
      log.info('discord voice gateway ready', {
        how,
        user: who.username,
        userId: who.userId,
        applicationId: who.applicationId,
        guilds,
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
      if (delivering && voice) void voice.onReady(data.user.id);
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

    client.on(GatewayDispatchEvents.GuildCreate, ({ data }) => {
      if (!delivering) return;
      if (!voiceGuilds.has(data.id)) return;
      voice?.onGuildCreate(data.voice_states, data.id);
    });

    client.on(GatewayDispatchEvents.VoiceStateUpdate, ({ data }) => {
      if (!delivering) return;
      void voice?.onVoiceStateUpdate(data);
    });

    client.on(GatewayDispatchEvents.VoiceServerUpdate, ({ data }) => {
      if (!delivering) return;
      voice?.onVoiceServerUpdate(data);
    });

    client.on(GatewayDispatchEvents.InteractionCreate, ({ data }) => {
      if (!delivering || data.type !== InteractionType.ApplicationCommand) {
        return;
      }
      const name = data.data.name;
      if (
        name !== 'join' &&
        name !== 'leave' &&
        name !== 'voice' &&
        name !== 'voice-transcript'
      ) {
        return;
      }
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
