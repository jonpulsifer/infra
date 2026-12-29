import type { Thread } from './types.ts';

export type Take = {
  id: string;
  name: string;
  saved: boolean;
  agent: boolean;
  bytes: number;
};
export type RadioProposal = {
  id: string;
  action: 'publish' | 'rollback';
  target?: 'household' | 'rack';
  restore?: string | null;
  sources?: Record<string, string>;
  expected: string;
  program: {
    assets: {
      id: string;
      title: string;
      kind: string;
      sha256?: string;
      bytes?: number;
    }[];
    ui?: { headline: string; accent: 'mint' | 'peach' | 'gold' };
    stations: string[][];
    ads: string[];
    links: Record<string, string>;
    dayOnly: string[];
    songsPerBreak: number;
  };
};
export type AudioListing = {
  takes: Take[];
  library: Take[];
  proposal: RadioProposal | null;
};

export function privateAudioThread(thread: Thread, personId: string) {
  return (
    !thread.source &&
    !thread.archived &&
    !thread.automationId &&
    thread.role === 'owner' &&
    thread.ownerId === personId &&
    thread.visibility === 'private' &&
    !thread.spaceId &&
    thread.memberCount === 0 &&
    !thread.callPeers?.length
  );
}

export function peaks(buffer: AudioBuffer, bins = 160) {
  const count = Math.min(buffer.length, bins);
  const result = Array<number>(count).fill(0);
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const samples = buffer.getChannelData(channel);
    for (let i = 0; i < count; i++) {
      const end = Math.floor(((i + 1) * samples.length) / count);
      let peak = result[i]!;
      for (let j = Math.floor((i * samples.length) / count); j < end; j++) {
        peak = Math.max(peak, Math.abs(samples[j]!));
      }
      result[i] = Math.min(1, peak);
    }
  }
  return result;
}

export async function waveform(url: string, signal: AbortSignal) {
  const context = new OfflineAudioContext(1, 1, 22050);
  const response = await fetch(url, {
    signal,
    credentials: 'same-origin',
    mode: 'same-origin',
  });
  if (!response.ok) throw new Error('Could not load audio.');
  const decoded = await context.decodeAudioData(await response.arrayBuffer());
  signal.throwIfAborted();
  return peaks(decoded);
}
