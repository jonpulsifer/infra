import { type Readable, Transform } from 'node:stream';
import { Decoder as EvanDecoder, Encoder as EvanEncoder } from '@evan/opus';
import type { Decoder } from './engine.ts';

export type OpusSampleRate = 8000 | 12000 | 16000 | 24000 | 48000;
export type OpusChannels = 1 | 2;

export const OPUS_SAMPLE_RATE: OpusSampleRate = 48_000;
export const OPUS_CHANNELS: OpusChannels = 2;
export const OPUS_FRAME_SAMPLES = 960;
export const OPUS_FRAME_BYTES = OPUS_FRAME_SAMPLES * OPUS_CHANNELS * 2;

export interface OpusFrameEncoder {
  encode(pcm: Buffer): Buffer;
}

export function createOpusDecoder(
  sampleRate: OpusSampleRate = OPUS_SAMPLE_RATE,
  channels: OpusChannels = OPUS_CHANNELS,
): Decoder {
  const decoder = new EvanDecoder({ sample_rate: sampleRate, channels });
  return {
    decode(opus: Buffer): Buffer {
      const out = decoder.decode(opus);
      return Buffer.from(out.buffer, out.byteOffset, out.byteLength);
    },
    delete(): void {},
  };
}

export function createOpusEncoder(
  sampleRate: OpusSampleRate = OPUS_SAMPLE_RATE,
  channels: OpusChannels = OPUS_CHANNELS,
): OpusFrameEncoder {
  const encoder = new EvanEncoder({
    sample_rate: sampleRate,
    channels,
    application: 'audio',
  });
  return {
    encode(pcm: Buffer): Buffer {
      const out = encoder.encode(pcm);
      return Buffer.from(out.buffer, out.byteOffset, out.byteLength);
    },
  };
}

export function pcmToOpusStream(
  source: Readable,
  makeEncoder: () => OpusFrameEncoder = () => createOpusEncoder(),
): Transform {
  const encoder = makeEncoder();
  let pending: Buffer = Buffer.alloc(0);
  const stream = new Transform({
    readableObjectMode: true,
    transform(chunk, _encoding, cb) {
      try {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        pending = pending.length === 0 ? buf : Buffer.concat([pending, buf]);
        while (pending.length >= OPUS_FRAME_BYTES) {
          const frame = pending.subarray(0, OPUS_FRAME_BYTES);
          pending = Buffer.from(pending.subarray(OPUS_FRAME_BYTES));
          this.push(encoder.encode(frame));
        }
        cb();
      } catch (error) {
        cb(error as Error);
      }
    },
    flush(cb) {
      try {
        if (pending.length > 0) {
          const padded = Buffer.concat([
            pending,
            Buffer.alloc(OPUS_FRAME_BYTES - pending.length),
          ]);
          pending = Buffer.alloc(0);
          this.push(encoder.encode(padded));
        }
        cb();
      } catch (error) {
        cb(error as Error);
      }
    },
    destroy(err, cb) {
      pending = Buffer.alloc(0);
      if (!source.destroyed) {
        source.unpipe(this);
        source.destroy();
      }
      cb(err);
    },
  });
  source.on('error', (err) => {
    stream.destroy(err);
  });
  source.pipe(stream);
  return stream;
}
