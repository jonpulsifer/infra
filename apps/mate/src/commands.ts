import type { ApplicationCommandsAPI } from '@discordjs/core';
import {
  ApplicationCommandOptionType,
  ApplicationCommandType,
  ChannelType,
  type RESTPutAPIApplicationGuildCommandsJSONBody,
} from 'discord-api-types/v10';
import type { Log } from './log.ts';
import type { VoiceOption } from './voices.ts';

export type GlobalCommands = Pick<
  ApplicationCommandsAPI,
  'getGlobalCommands' | 'bulkOverwriteGlobalCommands'
>;
export type GuildCommands = Pick<
  ApplicationCommandsAPI,
  'bulkOverwriteGuildCommands'
>;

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

export const GUILD_COMMANDS: RESTPutAPIApplicationGuildCommandsJSONBody =
  guildCommands();

export async function registerGuildCommands(
  api: GuildCommands,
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
  api: GlobalCommands,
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
