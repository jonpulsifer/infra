import type { ThreadRef } from './channel.ts';
import { PROMPT_DEFAULTS } from './prompt-catalog.ts';

const CALL_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function discordCallRef(id: string): ThreadRef {
  return { channel: 'discord', chat: 'voice', thread: id };
}

export function isDiscordCall(ref: ThreadRef): boolean {
  return (
    ref.channel === 'discord' &&
    ref.chat === 'voice' &&
    CALL_ID.test(ref.thread)
  );
}

export const DISCORD_TONE = PROMPT_DEFAULTS.discordTone[2];
