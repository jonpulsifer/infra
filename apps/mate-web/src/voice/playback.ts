import { PLAYBACK_RATE, S16leDecoder } from './pcm.ts';

/**
 * When each chunk of speech starts on the audio clock. Chunks that arrive in
 * time play back to back with no gap. A chunk that arrives after the queue ran
 * dry starts `lead` seconds ahead, which buys the chunks behind it the same
 * slack against network jitter.
 */
export class PlaybackClock {
  private next = 0;

  constructor(
    readonly lead = 0.06,
    /** How close to now a start may be before it counts as a miss. */
    readonly margin = 0.01,
  ) {}

  schedule(now: number, duration: number): number {
    const start = this.next < now + this.margin ? now + this.lead : this.next;
    this.next = start + duration;
    return start;
  }

  /** Seconds of speech scheduled past `now`. */
  queued(now: number): number {
    return Math.max(0, this.next - now);
  }

  reset(): void {
    this.next = 0;
  }
}

/** 20 ms at the playback rate: the most one scheduled slice holds. */
export const SLICE_SAMPLES = PLAYBACK_RATE / 50;

export type Slice = { samples: Float32Array<ArrayBuffer>; start: number };

/**
 * Speech waits here until it is nearly due. The talk port judges what the
 * browser has played from what it sent, so only `horizon` seconds of audio
 * are ever handed to the audio clock: a barge-in has little to cut, and
 * nothing waiting in this queue has been heard.
 */
export class PlaybackQueue {
  private pending: Float32Array[] = [];
  private offset = 0;
  private readonly clock: PlaybackClock;

  constructor(
    readonly horizon = 0.15,
    lead = 0.06,
    readonly rate = PLAYBACK_RATE,
    readonly slice = SLICE_SAMPLES,
  ) {
    this.clock = new PlaybackClock(lead);
  }

  push(samples: Float32Array): void {
    if (samples.length) this.pending.push(samples);
  }

  /** Slices to start now, each with its time on the audio clock. */
  pump(now: number): Slice[] {
    const slices: Slice[] = [];
    while (this.pending.length && this.clock.queued(now) < this.horizon) {
      const samples = this.take();
      const start = this.clock.schedule(now, samples.length / this.rate);
      slices.push({ samples, start });
    }
    return slices;
  }

  /** Seconds not yet handed to the audio clock. */
  get waiting(): number {
    const total = this.pending.reduce((sum, s) => sum + s.length, 0);
    return (total - this.offset) / this.rate;
  }

  scheduled(now: number): number {
    return this.clock.queued(now);
  }

  clear(): void {
    this.pending = [];
    this.offset = 0;
    this.clock.reset();
  }

  private take(): Float32Array<ArrayBuffer> {
    const out = new Float32Array(this.slice);
    let filled = 0;
    while (filled < this.slice && this.pending.length) {
      const head = this.pending[0] as Float32Array;
      const n = Math.min(this.slice - filled, head.length - this.offset);
      out.set(head.subarray(this.offset, this.offset + n), filled);
      filled += n;
      this.offset += n;
      if (this.offset === head.length) {
        this.pending.shift();
        this.offset = 0;
      }
    }
    return filled === this.slice ? out : out.slice(0, filled);
  }
}

/** How often the player tops the audio clock up from its queue. */
const PUMP_MS = 20;

/** Plays the talk port's PCM s16le mono 24 kHz frames on an AudioContext. */
export class Player {
  private readonly queue = new PlaybackQueue();
  private readonly decoder = new S16leDecoder();
  private readonly sources = new Set<AudioBufferSourceNode>();
  private readonly output: GainNode;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly context: AudioContext) {
    this.output = context.createGain();
    this.output.connect(context.destination);
  }

  enqueue(chunk: ArrayBuffer): void {
    this.queue.push(this.decoder.push(chunk));
    this.pump();
    this.timer ??= setInterval(() => this.pump(), PUMP_MS);
  }

  private pump(): void {
    for (const { samples, start } of this.queue.pump(
      this.context.currentTime,
    )) {
      const buffer = this.context.createBuffer(
        1,
        samples.length,
        PLAYBACK_RATE,
      );
      buffer.copyToChannel(samples, 0);
      const source = this.context.createBufferSource();
      source.buffer = buffer;
      source.connect(this.output);
      source.onended = () => {
        source.disconnect();
        this.sources.delete(source);
      };
      this.sources.add(source);
      source.start(start);
    }
    if (this.queue.waiting === 0) this.stopTimer();
  }

  private stopTimer(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** Barge-in: silence now and drop everything queued. */
  flush(): void {
    this.stopTimer();
    for (const source of this.sources) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // A source that never started cannot stop; it is dropped all the same.
      }
      source.disconnect();
    }
    this.sources.clear();
    this.queue.clear();
    this.decoder.reset();
  }
}
