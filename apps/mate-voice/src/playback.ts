import { PassThrough, Readable } from 'node:stream';
import {
  type AudioPlayer,
  AudioPlayerStatus,
  createAudioPlayer,
  createAudioResource,
  NoSubscriberBehavior,
  StreamType,
} from '@discordjs/voice';
import { pcmToOpusStream } from './opus.ts';

export const SAMPLE_RATE = 48_000;
export const CHANNELS = 2;
const BYTES_PER_SAMPLE = 2;
export const BYTES_PER_MS = (SAMPLE_RATE * CHANNELS * BYTES_PER_SAMPLE) / 1000;
export const FRAME_BYTES = 20 * BYTES_PER_MS;
export const JITTER_MS = 160;
export const MAX_MISSED_FRAMES = 50;
export const STALL_MS = 5_000;
export const TAIL_FRAMES = 5;

export function tone(hz: number, ms: number, amplitude = 0.2): Buffer {
  const samples = Math.floor((SAMPLE_RATE * ms) / 1000);
  const pcm = Buffer.alloc(samples * CHANNELS * BYTES_PER_SAMPLE);
  const peak = Math.floor(amplitude * 32_767);
  for (let i = 0; i < samples; i++) {
    const value = Math.round(
      peak * Math.sin((2 * Math.PI * hz * i) / SAMPLE_RATE),
    );
    for (let channel = 0; channel < CHANNELS; channel++) {
      pcm.writeInt16LE(value, (i * CHANNELS + channel) * BYTES_PER_SAMPLE);
    }
  }
  return pcm;
}

export interface PlaybackStream {
  write(pcm: Buffer): void;
  end(): void;
  abort(): void;
  readonly open: boolean;
}

type Transition = (stage: 'start' | 'underrun' | 'idle' | 'retire') => void;
interface Stream {
  observe?: Transition;
  pending: Buffer[];
  pendingBytes: number;
  source: PassThrough | null;
  sourceBytes: number;
  timer: ReturnType<typeof setTimeout> | null;
  stalled: boolean;
  ended: boolean;
  done: boolean;
}

type Item = Buffer | Stream;

export interface PlaybackOptions {
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
}

export class Playback {
  readonly player: AudioPlayer;
  private readonly queue: Item[] = [];
  private current: Item | null = null;
  played = 0;
  flushed = 0;
  underruns = 0;
  errors = 0;

  constructor(
    player?: AudioPlayer,
    private readonly options: PlaybackOptions = {},
  ) {
    this.player =
      player ??
      createAudioPlayer({
        behaviors: {
          noSubscriber: NoSubscriberBehavior.Pause,
          maxMissedFrames: MAX_MISSED_FRAMES,
        },
      });
    this.player.on('error', () => {
      this.errors++;
    });
    this.player.on('stateChange', (_old, state) => {
      if (state.status === AudioPlayerStatus.Idle) this.onIdle();
    });
  }

  get depth(): number {
    return this.queue.length + Number(this.current !== null);
  }
  get idle(): boolean {
    return (
      this.queue.length === 0 &&
      this.current === null &&
      this.player.state.status === AudioPlayerStatus.Idle
    );
  }

  play(pcm: Buffer): void {
    this.enqueue(pcm);
  }

  openStream(observe?: Transition): PlaybackStream {
    const stream: Stream = {
      observe,
      pending: [],
      pendingBytes: 0,
      source: null,
      sourceBytes: 0,
      timer: null,
      stalled: false,
      ended: false,
      done: false,
    };
    this.enqueue(stream);
    return {
      write: (pcm) => this.write(stream, pcm),
      end: () => this.end(stream),
      abort: () => this.abort(stream),
      get open() {
        return !stream.ended && !stream.done;
      },
    };
  }

  stop(): void {
    for (const item of this.queue) this.retire(item);
    this.flushed += this.queue.length;
    this.queue.length = 0;
    const current = this.current;
    if (!current) return;
    this.flushed++;
    this.retire(current);
    if (this.player.state.status !== AudioPlayerStatus.Idle) {
      this.player.stop(true);
    } else {
      this.current = null;
    }
  }

  private enqueue(item: Item): void {
    this.queue.push(item);
    const current = this.current;
    if (current === null) this.next();
    else if (!Buffer.isBuffer(current) && current.stalled)
      this.giveWay(current);
  }

  private next(): void {
    const item = this.queue.shift() ?? null;
    this.current = item;
    if (!item) return;
    if (Buffer.isBuffer(item)) {
      this.played++;
      this.player.play(
        createAudioResource(pcmToOpusStream(Readable.from([item])), {
          inputType: StreamType.Opus,
        }),
      );
      return;
    }
    this.prime(item);
  }

  private onIdle(): void {
    const current = this.current;
    if (current && !Buffer.isBuffer(current) && !current.done) {
      current.source = null;
      if (!current.ended) {
        this.underruns++;
        current.observe?.('underrun');
        this.prime(current);
        return;
      }
      current.done = true;
      current.observe?.('idle');
    }
    this.next();
  }

  private write(stream: Stream, pcm: Buffer): void {
    if (stream.ended || stream.done || pcm.length === 0) return;
    stream.stalled = false;
    if (stream.source) {
      stream.source.write(pcm);
      stream.sourceBytes += pcm.length;
      return;
    }
    stream.pending.push(pcm);
    stream.pendingBytes += pcm.length;
    if (this.current === stream) this.prime(stream);
  }

  private end(stream: Stream): void {
    if (stream.ended || stream.done) return;
    stream.ended = true;
    if (stream.source) this.closeSource(stream);
    else if (this.current === stream) this.prime(stream);
  }

  private abort(stream: Stream): void {
    if (stream.done) return;
    this.retire(stream);
    if (this.current !== stream) {
      const at = this.queue.indexOf(stream);
      if (at !== -1) this.queue.splice(at, 1);
      return;
    }
    this.flushed++;
    if (this.player.state.status !== AudioPlayerStatus.Idle) {
      this.player.stop(true);
    } else {
      this.next();
    }
  }

  private prime(stream: Stream): void {
    this.clearTimer(stream);
    if (stream.ended || stream.pendingBytes >= JITTER_MS * BYTES_PER_MS) {
      this.start(stream);
      return;
    }
    const setTimer = this.options.setTimer ?? setTimeout;
    if (stream.pendingBytes > 0) {
      stream.timer = setTimer(() => {
        stream.timer = null;
        if (this.current === stream && !stream.source) this.start(stream);
      }, JITTER_MS);
      return;
    }
    stream.timer = setTimer(() => {
      stream.timer = null;
      stream.stalled = true;
      this.giveWay(stream);
    }, STALL_MS);
  }

  private start(stream: Stream): void {
    this.clearTimer(stream);
    if (stream.pendingBytes === 0) {
      stream.done = true;
      this.next();
      return;
    }
    const source = new PassThrough();
    const pcm = Buffer.concat(stream.pending);
    stream.pending = [];
    stream.pendingBytes = 0;
    stream.source = source;
    stream.sourceBytes = pcm.length;
    stream.observe?.('start');
    source.write(pcm);
    if (stream.ended) this.closeSource(stream);
    this.played++;
    this.player.play(
      createAudioResource(pcmToOpusStream(source), {
        inputType: StreamType.Opus,
        silencePaddingFrames: 0,
      }),
    );
  }

  private closeSource(stream: Stream): void {
    const part = stream.sourceBytes % FRAME_BYTES;
    const pad = (part ? FRAME_BYTES - part : 0) + TAIL_FRAMES * FRAME_BYTES;
    stream.source?.end(Buffer.alloc(pad));
  }

  private giveWay(stream: Stream): void {
    this.retire(stream);
    this.next();
  }

  private retire(item: Item): void {
    if (Buffer.isBuffer(item)) return;
    this.clearTimer(item);
    item.pending = [];
    item.pendingBytes = 0;
    item.ended = true;
    item.done = true;
    item.observe?.('retire');
  }

  private clearTimer(stream: Stream): void {
    if (stream.timer) (this.options.clearTimer ?? clearTimeout)(stream.timer);
    stream.timer = null;
  }
}
