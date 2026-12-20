import { z } from 'zod';

export const PROTOCOL_VERSION = 1;

const snowflake = z.string().regex(/^\d{15,22}$/);

export const CallStatus = z.enum([
  'joining',
  'ready',
  'reconnecting',
  'destroyed',
]);
export type CallStatus = z.infer<typeof CallStatus>;

export const CallState = z.object({
  guildId: snowflake,
  channelId: snowflake,
  ownerId: snowflake,
  status: CallStatus,
  ownerFrames: z.number().int().nonnegative(),
  resubscribes: z.number().int().nonnegative(),
  rejoins: z.number().int().nonnegative(),
  realtime: z.boolean().optional(),
});
export type CallState = z.infer<typeof CallState>;

const dispatch = z.looseObject({ guild_id: snowflake.optional() });

const trace = z
  .object({
    voiceCall: z.uuid(),
    voiceSession: z.uuid(),
    stream: z.number().int().nonnegative(),
    response: z.number().int().nonnegative(),
    sent: z.number().int().nonnegative(),
    dropped: z.number().int().nonnegative(),
  })
  .optional()
  .catch(undefined);
export type PlaybackTrace = z.infer<typeof trace>;
export const FromMate = z.discriminatedUnion('type', [
  z.object({ type: z.literal('hello'), protocol: z.number().int() }),
  z.object({
    type: z.literal('join'),
    guildId: snowflake,
    channelId: snowflake,
    ownerId: snowflake,
    realtime: z.boolean().optional(),
  }),
  z.object({ type: z.literal('voice_state'), data: dispatch }),
  z.object({ type: z.literal('voice_server'), data: dispatch }),
  z.object({ type: z.literal('speak'), text: z.string(), final: z.boolean() }),
  z.object({ type: z.literal('announce'), text: z.string() }),
  z.object({ type: z.literal('audio_end'), trace }),
  z.object({ type: z.literal('stop_playback'), trace }),
  z.object({ type: z.literal('set_voice'), voiceId: z.string().min(1) }),
  z.object({ type: z.literal('leave') }),
  z.object({ type: z.literal('heartbeat') }),
]);
export type FromMate = z.infer<typeof FromMate>;

export const StallReason = z.enum([
  'join_timeout',
  'rejoin_cap',
  'resubscribe_cap',
  'closed_by_discord',
  'adapter_lost',
]);
export type StallReason = z.infer<typeof StallReason>;

export const FromBridge = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('ready'),
    protocol: z.number().int(),
    version: z.string(),
    realtime: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('gateway'),
    payload: z.looseObject({ op: z.number().int() }),
  }),
  z.object({ type: z.literal('state'), call: CallState.nullable() }),
  z.object({
    type: z.literal('transcript'),
    speakerId: snowflake,
    text: z.string(),
    final: z.boolean(),
  }),
  z.object({ type: z.literal('barge_in'), heardChars: z.number().int() }),
  z.object({
    type: z.literal('speaking'),
    userId: snowflake,
    speaking: z.boolean(),
  }),
  z.object({
    type: z.literal('stall'),
    reason: StallReason,
    code: z.number().int().optional(),
  }),
  z.object({ type: z.literal('heartbeat') }),
]);
export type FromBridge = z.infer<typeof FromBridge>;

export function encode(message: FromBridge | FromMate): string {
  return JSON.stringify(message);
}

export function decodeFromMate(text: string): FromMate | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = FromMate.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function decodeFromBridge(text: string): FromBridge | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = FromBridge.safeParse(raw);
  return parsed.success ? parsed.data : null;
}
