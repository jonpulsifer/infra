import { REALTIME_SAMPLE_RATE } from '@repo/mate-voice-speech';
import {
  downmixToMono,
  downsample48kTo24k,
  upsampleToStereo48k,
} from './audio.ts';
import type { Decoder } from './engine.ts';
import type { Log } from './log.ts';
import { type EarsHandlers, OTHERS_IDLE_MS } from './native.ts';
import type { Playback, PlaybackStream } from './playback.ts';
import type { ScribeEars } from './scribe.ts';

export interface RealtimeRelayOptions {
  ownerId: string;
  decoder(): Decoder;
  playback: Playback;
  log: Log;
  ears?: (
    userId: string,
    handlers: EarsHandlers,
    idleMs?: number,
  ) => ScribeEars;
  onAudio(pcm24k: Buffer): void;
  onTranscript(userId: string, text: string, final: boolean): void;
}

export interface RealtimeRelayCounts {
  ownerFrames: number;
  audioIn: number;
  hushes: number;
  others: number;
}

export class RealtimeRelay {
  private decoder: Decoder | null = null;
  private stream: PlaybackStream | null = null;
  private readonly others = new Map<string, ScribeEars>();
  private stopped = false;
  readonly counts: RealtimeRelayCounts = {
    ownerFrames: 0,
    audioIn: 0,
    hushes: 0,
    others: 0,
  };

  constructor(private readonly options: RealtimeRelayOptions) {}

  hear(userId: string, opus: Buffer): void {
    if (this.stopped) return;
    if (userId === this.options.ownerId) {
      this.decoder ??= this.options.decoder();
      let pcm48kStereo: Buffer;
      try {
        pcm48kStereo = this.decoder.decode(opus);
      } catch {
        return;
      }
      const pcm24k = downsample48kTo24k(downmixToMono(pcm48kStereo));
      if (pcm24k.length === 0) return;
      this.counts.ownerFrames += 1;
      this.options.onAudio(pcm24k);
      return;
    }
    const makeEars = this.options.ears;
    if (!makeEars) return;
    let ears = this.others.get(userId);
    if (!ears) {
      this.counts.others += 1;
      ears = makeEars(
        userId,
        {
          onPartial: () => {},
          onCommitted: (text) => this.options.onTranscript(userId, text, true),
          onEnd: () => {
            if (this.others.get(userId) === ears) this.others.delete(userId);
          },
        },
        OTHERS_IDLE_MS,
      );
      this.others.set(userId, ears);
      void ears.start();
    }
    ears.hear(opus);
  }

  play(pcm24k: Buffer): void {
    if (this.stopped || pcm24k.length === 0) return;
    this.counts.audioIn += 1;
    if (!this.stream?.open) {
      this.stream = this.options.playback.openStream();
    }
    this.stream.write(upsampleToStereo48k(pcm24k, REALTIME_SAMPLE_RATE));
  }

  endAudio(): void {
    if (!this.stream) return;
    this.stream.end();
    this.stream = null;
  }

  hush(): void {
    this.counts.hushes += 1;
    this.stream?.abort();
    this.stream = null;
    this.options.playback.stop();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.decoder?.delete();
    this.decoder = null;
    for (const ears of this.others.values()) ears.stop();
    this.others.clear();
    this.stream?.abort();
    this.stream = null;
    this.options.log.info('realtime relay: stopped', { ...this.counts });
  }
}
