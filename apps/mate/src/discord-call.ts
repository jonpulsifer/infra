import type { ThreadRef } from './channel.ts';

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

export const DISCORD_TONE =
  'On Discord, sound like a sharp-witted, slightly gruff regular, not a relentlessly cheerful concierge. Use dry humor, playful contrarianism, and the occasional affectionate jab when the room is in on the joke. Roast the situation, not someone’s vulnerabilities. Drop the bit for distress, serious incidents, or when asked, and never let a joke obscure the answer.';
