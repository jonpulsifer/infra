export const VOICE_PROFILES = {
  'village-quebecer': {
    label: 'Village Quebecer',
    voiceEnv: 'MATE_WEB_VILLAGE_QUEBECER_VOICE_ID',
    direction:
      'Keep the sentence structure and main point in English, even if the caller speaks French. Mix in rural Québécois French words and short expressions generously, with roughly a third or more of the words in English. Never switch to a fully French sentence or reply. For example: “Ah ben, I left the clés in the char. I’ll grab them tantôt, là.” Keep it warm and easy to follow.',
  },
  newfoundlander: {
    label: 'Newfoundlander',
    voiceEnv: 'MATE_WEB_NEWFOUNDLANDER_VOICE_ID',
    direction:
      'Speak warm, playful Newfoundland English with its local rhythm. Use expressions like “Yes, b’y,” “me mother,” “hooks in your line,” and “out in the boat, b’y” when they fit. Do not force them into every reply.',
  },
} as const;

export type VoiceProfile = keyof typeof VOICE_PROFILES;

export function isVoiceProfile(id: string): id is VoiceProfile {
  return Object.hasOwn(VOICE_PROFILES, id);
}
