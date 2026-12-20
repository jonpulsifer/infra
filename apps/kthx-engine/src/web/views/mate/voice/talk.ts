import { consolePath } from '../../../impersonation.ts';

export type CallPeer = {
  id: string;
  name: string;
  mode: 'talk' | 'listen';
};

export type TalkMessage =
  | { type: 'ready'; thread: string }
  | { type: 'voice'; voice: string; label: string }
  | {
      type: 'heard';
      text: string;
      final: boolean;
      speakerId?: string;
      speakerName?: string;
    }
  | { type: 'saying'; text: string; speakerName?: string }
  | { type: 'tool'; name: string; state: 'running' | 'done' | 'error' }
  | { type: 'call_peers'; peers: CallPeer[] }
  | { type: 'preview_stats'; latencyMs: number | null; interruptions: number }
  | { type: 'hush' }
  | { type: 'ended'; reason: string };

export function parseTalk(data: string): TalkMessage | null {
  let v: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(data);
    if (typeof parsed !== 'object' || parsed === null) return null;
    v = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const text = typeof v.text === 'string' ? v.text : '';
  switch (v.type) {
    case 'ready':
      return typeof v.thread === 'string'
        ? { type: 'ready', thread: v.thread }
        : null;
    case 'voice':
      return typeof v.voice === 'string' && typeof v.label === 'string'
        ? { type: 'voice', voice: v.voice, label: v.label }
        : null;
    case 'heard':
      return {
        type: 'heard',
        text,
        final: v.final === true,
        ...(typeof v.speakerId === 'string' ? { speakerId: v.speakerId } : {}),
        ...(typeof v.speakerName === 'string'
          ? { speakerName: v.speakerName }
          : {}),
      };
    case 'saying':
      return {
        type: 'saying',
        text,
        ...(typeof v.speakerName === 'string'
          ? { speakerName: v.speakerName }
          : {}),
      };
    case 'tool':
      return typeof v.name === 'string' &&
        (v.state === 'running' || v.state === 'done' || v.state === 'error')
        ? { type: 'tool', name: v.name, state: v.state }
        : null;
    case 'call_peers':
      return {
        type: 'call_peers',
        peers: Array.isArray(v.peers)
          ? (v.peers as Record<string, unknown>[])
              .filter(
                (p) => typeof p?.id === 'string' && typeof p?.name === 'string',
              )
              .map((p) => ({
                id: String(p.id),
                name: String(p.name),
                mode: (p.mode === 'listen' ? 'listen' : 'talk') as
                  | 'talk'
                  | 'listen',
              }))
          : [],
      };
    case 'preview_stats': {
      const { latencyMs, interruptions } = v;
      return (latencyMs === null ||
        (typeof latencyMs === 'number' &&
          Number.isFinite(latencyMs) &&
          latencyMs >= 0)) &&
        typeof interruptions === 'number' &&
        Number.isSafeInteger(interruptions) &&
        interruptions >= 0
        ? { type: 'preview_stats', latencyMs, interruptions }
        : null;
    }
    case 'hush':
      return { type: 'hush' };
    case 'ended':
      return {
        type: 'ended',
        reason: typeof v.reason === 'string' ? v.reason : '',
      };
    default:
      return null;
  }
}

export function talkUrl(
  location: { protocol: string; host: string },
  thread: string | null,
  voice = '',
  mode: 'talk' | 'listen' | 'preview' = 'talk',
): string {
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  const query = [];
  if (mode === 'preview') query.push('thread=preview');
  else if (thread) query.push(`thread=${encodeURIComponent(thread)}`);
  if (voice) {
    query.push(`voice=${encodeURIComponent(voice)}`);
  }
  if (mode !== 'talk') query.push(`mode=${mode}`);
  return `${scheme}://${location.host}${consolePath('/talk')}${query.length ? `?${query.join('&')}` : ''}`;
}

export type Transcript = {
  heard: string;
  heardFinal: boolean;
  speakerName?: string;
  saying: string;
  tool: string | null;
  peers?: CallPeer[];
  voice?: string;
  voiceLabel?: string;
};

export const emptyTranscript: Transcript = {
  heard: '',
  heardFinal: true,
  saying: '',
  tool: null,
};

export function transcribe(
  current: Transcript,
  message: TalkMessage,
): Transcript {
  switch (message.type) {
    case 'voice':
      return { ...current, voice: message.voice, voiceLabel: message.label };
    case 'heard':
      return {
        ...current,
        heard: message.text,
        heardFinal: message.final,
        speakerName: message.speakerName,
      };
    case 'saying':
      return { ...current, saying: message.text };
    case 'call_peers':
      return { ...current, peers: message.peers };
    case 'tool':
      return {
        ...current,
        tool:
          message.state === 'running'
            ? message.name.replaceAll('_', ' ')
            : null,
      };
    case 'hush':
      return { ...current, saying: '', tool: null };
    default:
      return current;
  }
}
