export const VOICE_ID_PATTERN = /^[A-Za-z0-9]{10,40}$/;
export const VOICE_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;

export interface VoiceOption {
  readonly id: string;
  readonly label: string;
  readonly voiceId: string;
}

function slugify(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function normalize(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function parseVoicesEnv(raw: string): VoiceOption[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const items = trimmed
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (items.length === 0) {
    throw new Error('must contain at least one voice entry');
  }
  const voices: VoiceOption[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const eq = item.indexOf('=');
    if (eq <= 0 || eq === item.length - 1) {
      throw new Error(`expected [id:]Label=voiceId, got "${item}"`);
    }
    const left = item.slice(0, eq).trim();
    const voiceId = item.slice(eq + 1).trim();
    const colon = left.indexOf(':');
    const id =
      colon >= 0 ? left.slice(0, colon).trim().toLowerCase() : slugify(left);
    const label = colon >= 0 ? left.slice(colon + 1).trim() : left;
    if (!VOICE_SLUG_PATTERN.test(id)) {
      throw new Error(`invalid voice id slug "${id}"`);
    }
    if (!label) {
      throw new Error(`empty voice label for "${id}"`);
    }
    if (!VOICE_ID_PATTERN.test(voiceId)) {
      throw new Error(`invalid ElevenLabs voice id "${voiceId}" for "${id}"`);
    }
    if (seen.has(id)) {
      throw new Error(`duplicate voice slug "${id}"`);
    }
    seen.add(id);
    voices.push({ id, label, voiceId });
  }
  return voices;
}

export function findVoiceById(
  voices: readonly VoiceOption[],
  id: string,
): VoiceOption | null {
  const needle = id.trim().toLowerCase();
  if (!needle) return null;
  return voices.find((v) => v.id.toLowerCase() === needle) ?? null;
}

export function voiceIdToOption(
  voices: readonly VoiceOption[],
  voiceId: string,
): VoiceOption | null {
  if (!voiceId) return null;
  return voices.find((v) => v.voiceId === voiceId) ?? null;
}

export function resolveVoice(
  voices: readonly VoiceOption[],
  query: string,
  defaultVoiceId?: string,
): VoiceOption | null {
  const norm = normalize(query);
  if (!norm) return null;
  if (
    norm === 'default' ||
    norm === 'normal' ||
    norm === 'original' ||
    norm === 'reset'
  ) {
    return voiceIdToOption(voices, defaultVoiceId ?? '') ?? voices[0] ?? null;
  }
  const exact = voices.find(
    (v) =>
      v.id.toLowerCase() === norm ||
      normalize(v.label) === norm ||
      v.voiceId.toLowerCase() === query.trim().toLowerCase(),
  );
  if (exact) return exact;

  const queryWords = norm.split(' ');
  const tokenMatches = voices.filter((v) => {
    const labelWords = normalize(v.label).split(' ');
    const idWords = normalize(v.id).split(' ');
    if (queryWords.length === 1) {
      return labelWords.includes(norm) || idWords.includes(norm);
    }
    const labelAllInQuery = labelWords.every((w) => queryWords.includes(w));
    const idAllInQuery = idWords.every((w) => queryWords.includes(w));
    return labelAllInQuery || idAllInQuery;
  });
  if (tokenMatches.length === 1) return tokenMatches[0]!;

  const subMatches = voices.filter((v) => {
    const normLabel = normalize(v.label);
    const normId = normalize(v.id);
    return (
      normLabel.includes(norm) ||
      normId.includes(norm) ||
      norm.includes(normLabel) ||
      norm.includes(normId)
    );
  });
  if (subMatches.length === 1) return subMatches[0]!;

  return null;
}

export function formatVoiceList(voices: readonly VoiceOption[]): string {
  return voices.map((v) => `${v.label} (${v.id})`).join(', ');
}
