import { z } from 'zod';

export const VoiceTuningSchema = z.strictObject({
  interruptions: z.boolean(),
  eagerness: z.enum(['default', 'low', 'medium', 'high']),
  pace: z.enum(['default', 'slower', 'faster']),
  replyLength: z.enum(['default', 'brief', 'detailed']),
});
export type VoiceTuning = z.infer<typeof VoiceTuningSchema>;
export const defaultVoiceTuning: VoiceTuning = {
  interruptions: true,
  eagerness: 'default',
  pace: 'default',
  replyLength: 'default',
};

export function realtimeTuning(tuning = defaultVoiceTuning) {
  const guidance = [];
  if (tuning.pace !== 'default')
    guidance.push(`Speak at a ${tuning.pace} pace.`);
  if (tuning.replyLength === 'brief')
    guidance.push('Prefer one short sentence per reply.');
  if (tuning.replyLength === 'detailed')
    guidance.push(
      'Prefer a few sentences with useful detail when appropriate.',
    );
  return {
    interruptResponse: tuning.interruptions,
    eagernessOverride:
      tuning.eagerness === 'default' ? undefined : tuning.eagerness,
    speakingGuidance: guidance.join(' '),
  };
}
