import { describe, expect, test } from 'bun:test';
import {
  CAPTURE_RATE,
  encodeS16le,
  FRAME_SAMPLES,
  Framer,
  Resampler,
  S16leDecoder,
} from '../src/voice/pcm.ts';

const sine = (rate: number, hz: number, seconds: number) =>
  Float32Array.from(
    { length: Math.round(rate * seconds) },
    (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / rate),
  );

/** Feeds `input` through `resampler` in 128-sample render quanta. */
function quanta(resampler: Resampler, input: Float32Array): Float32Array {
  const parts: number[] = [];
  for (let i = 0; i < input.length; i += 128) {
    parts.push(...resampler.push(input.subarray(i, i + 128)));
  }
  return Float32Array.from(parts);
}

describe('Resampler', () => {
  test('passes audio already at 48 kHz through untouched', () => {
    const input = sine(48_000, 440, 0.01);
    expect(new Resampler(48_000, 48_000).push(input)).toEqual(input);
  });

  test.each([[44_100], [16_000], [96_000]])(
    'turns one second at %d Hz into one second at 48 kHz',
    (rate) => {
      const out = quanta(new Resampler(rate, CAPTURE_RATE), sine(rate, 440, 1));
      expect(Math.abs(out.length - CAPTURE_RATE)).toBeLessThanOrEqual(2);
    },
  );

  test('has no seam between render quanta', () => {
    const rate = 44_100;
    const hz = 440;
    const out = quanta(new Resampler(rate, CAPTURE_RATE), sine(rate, hz, 0.2));
    // A clean 440 Hz sine at 0.5 never moves more than this between samples.
    const maxStep = 0.5 * 2 * Math.PI * (hz / CAPTURE_RATE) * 1.05;
    for (let i = 1; i < out.length; i++) {
      expect(Math.abs((out[i] ?? 0) - (out[i - 1] ?? 0))).toBeLessThan(maxStep);
    }
  });
});

describe('Framer', () => {
  test('cuts 20 ms frames of 960 samples, 1920 bytes each, across pushes', () => {
    const framer = new Framer();
    expect(FRAME_SAMPLES).toBe(960);
    const first = framer.push(new Float32Array(700));
    expect(first).toHaveLength(0);
    const next = framer.push(new Float32Array(700 + 960));
    expect(next).toHaveLength(2);
    for (const frame of next) expect(frame.byteLength).toBe(1920);
  });

  test('keeps sample order across the frame boundary', () => {
    const framer = new Framer(4);
    const frames = [
      ...framer.push(Float32Array.from([0.1, 0.2, 0.3])),
      ...framer.push(Float32Array.from([0.4, 0.5])),
    ];
    expect(frames).toHaveLength(1);
    const decoded = new S16leDecoder().push(frames[0] ?? new ArrayBuffer(0));
    expect([...decoded].map((s) => Math.round(s * 10) / 10)).toEqual([
      0.1, 0.2, 0.3, 0.4,
    ]);
  });
});

describe('PCM s16le', () => {
  test('is little-endian and clamps out-of-range samples', () => {
    const bytes = new Uint8Array(encodeS16le(Float32Array.from([1, -1, 2, 0])));
    expect([...bytes]).toEqual([0xff, 0x7f, 0x00, 0x80, 0xff, 0x7f, 0, 0]);
  });

  test('a sample split across two chunks decodes once both arrive', () => {
    const decoder = new S16leDecoder();
    const encoded = new Uint8Array(
      encodeS16le(Float32Array.from([0.25, -0.5])),
    );
    const first = decoder.push(encoded.slice(0, 3));
    const second = decoder.push(encoded.slice(3));
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(first[0]).toBeCloseTo(0.25, 3);
    expect(second[0]).toBeCloseTo(-0.5, 3);
  });

  test('a reset drops a dangling byte', () => {
    const decoder = new S16leDecoder();
    decoder.push(new Uint8Array([1]));
    decoder.reset();
    expect(decoder.push(new Uint8Array([0, 0x40]))[0]).toBeCloseTo(0.5, 3);
  });
});
