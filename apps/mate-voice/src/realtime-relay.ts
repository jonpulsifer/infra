import type { PlaybackTrace } from '@repo/mate-voice-protocol';
import { REALTIME_SAMPLE_RATE } from '@repo/mate-voice-speech';
import {
  downmixToMono,
  downsample48kTo24k,
  upsampleToStereo48k,
} from './audio.ts';
import type { Decoder } from './engine.ts';
import { type Log, plain } from './log.ts';
import { OTHERS_IDLE_MS } from './native.ts';
import type { Playback, PlaybackStream } from './playback.ts';

export const MIX_INTERVAL_MS = 20;
export const MAX_SPEAKER_QUEUE = 10;
export const PLAYBACK_GATE_RMS = 900;
export const PLAYBACK_GATE_FRAMES = 3;
export const PLAYBACK_GATE_HANGOVER_MS = 400;
export const DECODE_WARN_INTERVAL_MS = 10_000;

export function pcmRms(pcm: Buffer): number {
  const samples = Math.floor(pcm.length / 2);
  if (samples === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples; i++) {
    const sample = pcm.readInt16LE(i * 2);
    sumSq += sample * sample;
  }
  return Math.sqrt(sumSq / samples);
}

export function mixPcm16(frames: readonly Buffer[]): Buffer {
  if (frames.length === 0) return Buffer.alloc(0);
  if (frames.length === 1) return frames[0]!;
  let maxBytes = 0;
  for (const frame of frames) {
    if (frame.length > maxBytes) maxBytes = frame.length;
  }
  const samples = Math.floor(maxBytes / 2);
  const out = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    const offset = i * 2;
    let sum = 0;
    for (const frame of frames) {
      if (offset + 2 <= frame.length) sum += frame.readInt16LE(offset);
    }
    const clamped = Math.max(-32_768, Math.min(32_767, sum));
    out.writeInt16LE(clamped, offset);
  }
  return out;
}

export interface RealtimeRelayOptions {
  ownerId: string;
  decoder(): Decoder;
  playback: Playback;
  log: Log;
  onAudio(pcm24k: Buffer): boolean;
  setTicker?: typeof setInterval;
  clearTicker?: typeof clearInterval;
  now?: () => number;
}

export interface RealtimeRelayCounts {
  ownerFrames: number;
  otherFrames: number;
  mixedFrames: number;
  gatedFrames: number;
  decodeErrors: number;
  audioIn: number;
  hushes: number;
  others: number;
}

interface Speaker {
  readonly decoder: Decoder;
  readonly queue: Buffer[];
  lastAt: number;
}

export class RealtimeRelay {
  private readonly speakers = new Map<string, Speaker>();
  private readonly seenOthers = new Set<string>();
  private stream: PlaybackStream | null = null;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private readonly relay = crypto.randomUUID();
  private order = 0;
  private batch = 0;
  private received = 0;
  private inputDrops = 0;
  private overflows = 0;
  private openedAt: number | null = null;
  private snapshot(
    stage: 'open' | 'end' | 'hush' | 'stop',
    trace?: PlaybackTrace,
  ) {
    const { depth, played, flushed, underruns, errors } = this.options.playback;
    this.options.log.info('voice: relay', {
      ...trace,
      relay: this.relay,
      order: ++this.order,
      batch: this.batch,
      stage,
      received: this.received,
      spanMs: this.openedAt === null ? null : this.now() - this.openedAt,
      depth,
      played,
      flushed,
      underruns,
      errors,
      overflows: this.overflows,
      inputDrops: this.inputDrops,
      gated: this.counts.gatedFrames,
    });
  }
  private loudStreak = 0;
  private gateOpenUntil = 0;
  private lastDecodeWarnAt = 0;
  readonly counts: RealtimeRelayCounts = {
    ownerFrames: 0,
    otherFrames: 0,
    mixedFrames: 0,
    gatedFrames: 0,
    decodeErrors: 0,
    audioIn: 0,
    hushes: 0,
    others: 0,
  };

  constructor(private readonly options: RealtimeRelayOptions) {}

  hear(userId: string, opus: Buffer): void {
    if (this.stopped) return;
    const now = this.now();
    let speaker = this.speakers.get(userId);
    if (!speaker) {
      if (userId !== this.options.ownerId && !this.seenOthers.has(userId)) {
        this.seenOthers.add(userId);
        this.counts.others += 1;
      }
      speaker = { decoder: this.options.decoder(), queue: [], lastAt: now };
      this.speakers.set(userId, speaker);
    }
    let pcm48kStereo: Buffer;
    try {
      pcm48kStereo = speaker.decoder.decode(opus);
    } catch (error) {
      this.counts.decodeErrors += 1;
      if (
        this.counts.decodeErrors === 1 ||
        now - this.lastDecodeWarnAt >= DECODE_WARN_INTERVAL_MS
      ) {
        this.lastDecodeWarnAt = now;
        this.options.log.warn('realtime relay: opus decode failed', {
          owner: userId === this.options.ownerId,
          count: this.counts.decodeErrors,
          error: plain(error),
        });
      }
      return;
    }
    const pcm24k = downsample48kTo24k(downmixToMono(pcm48kStereo));
    if (pcm24k.length === 0) return;
    speaker.lastAt = now;
    if (userId === this.options.ownerId) this.counts.ownerFrames += 1;
    else this.counts.otherFrames += 1;
    if (speaker.queue.length >= MAX_SPEAKER_QUEUE) {
      speaker.queue.shift();
      this.overflows++;
    }
    speaker.queue.push(pcm24k);
    this.ensureTicker();
  }

  play(pcm24k: Buffer): void {
    if (this.stopped || pcm24k.length === 0) return;
    this.counts.audioIn += 1;
    if (!this.received) {
      this.batch++;
      this.openedAt = this.now();
      this.snapshot('open');
    }
    if (!this.stream?.open) {
      const batch = this.batch;
      const queuedAt = this.now();
      this.stream = this.options.playback.openStream((stage) =>
        this.options.log.info('voice: player', {
          relay: this.relay,
          batch,
          order: ++this.order,
          stage,
          ageMs: this.now() - queuedAt,
          depth: this.options.playback.depth,
        }),
      );
    }
    this.received++;
    this.stream.write(upsampleToStereo48k(pcm24k, REALTIME_SAMPLE_RATE));
  }

  endAudio(trace?: PlaybackTrace): void {
    this.snapshot('end', trace);
    this.received = 0;
    this.openedAt = null;
    if (!this.stream) return;
    this.stream.end();
    this.stream = null;
  }

  hush(trace?: PlaybackTrace): void {
    this.counts.hushes += 1;
    this.loudStreak = 0;
    this.gateOpenUntil = 0;
    this.stream?.abort();
    this.stream = null;
    this.options.playback.stop();
    this.snapshot('hush', trace);
    this.received = 0;
    this.openedAt = null;
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.snapshot('stop');
    this.loudStreak = 0;
    this.gateOpenUntil = 0;
    this.stopTicker();
    for (const speaker of this.speakers.values()) speaker.decoder.delete();
    this.speakers.clear();
    this.stream?.abort();
    this.stream = null;
    this.options.log.info('realtime relay: stopped', { ...this.counts });
  }

  private tick(): void {
    if (this.stopped) return;
    const now = this.now();
    const active: Buffer[] = [];
    for (const [userId, speaker] of this.speakers) {
      const frame = speaker.queue.shift();
      if (frame) {
        active.push(frame);
      } else if (
        userId !== this.options.ownerId &&
        now - speaker.lastAt >= OTHERS_IDLE_MS
      ) {
        speaker.decoder.delete();
        this.speakers.delete(userId);
      }
    }
    if (active.length === 0) return;
    const mixed = mixPcm16(active);
    if (!this.options.playback.idle) {
      if (pcmRms(mixed) >= PLAYBACK_GATE_RMS) {
        this.loudStreak += 1;
        if (this.loudStreak >= PLAYBACK_GATE_FRAMES) {
          this.gateOpenUntil = now + PLAYBACK_GATE_HANGOVER_MS;
        }
      } else {
        this.loudStreak = 0;
      }
      if (now >= this.gateOpenUntil) {
        this.counts.gatedFrames += 1;
        return;
      }
    } else {
      this.loudStreak = 0;
      this.gateOpenUntil = 0;
    }
    this.counts.mixedFrames += 1;
    if (this.options.onAudio(mixed) === false) this.inputDrops++;
  }

  private ensureTicker(): void {
    if (this.ticker) return;
    this.ticker = (this.options.setTicker ?? setInterval)(
      () => this.tick(),
      MIX_INTERVAL_MS,
    );
  }

  private stopTicker(): void {
    if (this.ticker) (this.options.clearTicker ?? clearInterval)(this.ticker);
    this.ticker = null;
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }
}
