export type TalkMessage =
  | { type: 'ready'; thread: string }
  | { type: 'heard'; text: string; final: boolean }
  | { type: 'saying'; text: string }
  | { type: 'tool'; name: string; state: 'running' | 'done' | 'error' }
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
    case 'heard':
      return { type: 'heard', text, final: v.final === true };
    case 'saying':
      return { type: 'saying', text };
    case 'tool':
      return typeof v.name === 'string' &&
        (v.state === 'running' || v.state === 'done' || v.state === 'error')
        ? { type: 'tool', name: v.name, state: v.state }
        : null;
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
  voiceProfile = '',
): string {
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  const query = [];
  if (thread) query.push(`thread=${encodeURIComponent(thread)}`);
  if (voiceProfile) {
    query.push(`voiceProfile=${encodeURIComponent(voiceProfile)}`);
  }
  return `${scheme}://${location.host}/talk${query.length ? `?${query.join('&')}` : ''}`;
}

export type Transcript = {
  heard: string;
  heardFinal: boolean;
  saying: string;
  tool: string | null;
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
    case 'heard':
      return { ...current, heard: message.text, heardFinal: message.final };
    case 'saying':
      return { ...current, saying: message.text };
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
