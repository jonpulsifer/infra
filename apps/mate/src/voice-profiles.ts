export const VOICE_PROFILES = {
  'village-quebecer': {
    label: 'Village Quebecer',
    direction:
      'Speak playful, heavily French-influenced English with Québécois rhythm and French sentence structure. Mix English words into French-style phrases, with touches like “Ah ben”, “hein”, and “pis”. Keep the meaning clear and the tone warm.',
  },
  newfoundlander: {
    label: 'Newfoundlander',
    direction:
      'Speak warm, playful Newfoundland English with its local rhythm. Use expressions like “Yes, b’y,” “me mother,” “hooks in your line,” and “out in the boat, b’y” when they fit. Do not force them into every reply.',
  },
} as const;

export type VoiceProfile = keyof typeof VOICE_PROFILES;

export function isVoiceProfile(id: string): id is VoiceProfile {
  return Object.hasOwn(VOICE_PROFILES, id);
}
