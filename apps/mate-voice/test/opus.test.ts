import { describe, expect, test } from 'bun:test';
import { PassThrough } from 'node:stream';
import {
  createOpusDecoder,
  createOpusEncoder,
  OPUS_FRAME_BYTES,
  pcmToOpusStream,
} from '../src/opus.ts';
import { CHANNELS, SAMPLE_RATE, tone } from '../src/playback.ts';

describe('opus', () => {
  test('decodes and encodes across multiple simultaneous instances without corrupting state', () => {
    const decoders = Array.from({ length: 4 }, () =>
      createOpusDecoder(SAMPLE_RATE, CHANNELS),
    );
    const encoders = Array.from({ length: 2 }, () =>
      createOpusEncoder(SAMPLE_RATE, CHANNELS),
    );
    const frame = tone(440, 20).subarray(0, OPUS_FRAME_BYTES);
    expect(frame.length).toBe(OPUS_FRAME_BYTES);

    for (let round = 0; round < 3; round++) {
      for (const encoder of encoders) {
        const packet = encoder.encode(frame);
        expect(packet.length).toBeGreaterThan(0);
        for (const decoder of decoders) {
          const decoded = decoder.decode(packet);
          expect(decoded.length).toBe(OPUS_FRAME_BYTES);
        }
      }
    }
    for (const decoder of decoders) decoder.delete();
  });

  test('pcmToOpusStream slices exact 20ms frames, zero-pads trailing bytes on flush, and destroys source on close', async () => {
    const source = new PassThrough();
    const encoded: Buffer[] = [];
    const stream = pcmToOpusStream(source, () => ({
      encode: (pcm) => {
        encoded.push(Buffer.from(pcm));
        return Buffer.from([pcm.length & 0xff, (pcm.length >> 8) & 0xff]);
      },
    }));
    const packets: Buffer[] = [];
    stream.on('data', (packet: Buffer) => packets.push(packet));

    const first = Buffer.alloc(OPUS_FRAME_BYTES + 100, 7);
    source.write(first);
    source.write(Buffer.alloc(200, 9));
    source.end();

    await new Promise<void>((resolve, reject) => {
      stream.on('end', resolve);
      stream.on('error', reject);
    });

    expect(encoded).toHaveLength(2);
    expect(encoded[0]?.length).toBe(OPUS_FRAME_BYTES);
    expect(encoded[1]?.length).toBe(OPUS_FRAME_BYTES);
    expect(encoded[1]?.subarray(0, 100).every((b) => b === 7)).toBe(true);
    expect(encoded[1]?.subarray(100, 300).every((b) => b === 9)).toBe(true);
    expect(encoded[1]?.subarray(300).every((b) => b === 0)).toBe(true);
    expect(packets).toHaveLength(2);

    const source2 = new PassThrough();
    const stream2 = pcmToOpusStream(source2);
    stream2.destroy();
    expect(source2.destroyed).toBe(true);
  });
});
