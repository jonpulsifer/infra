import { describe, expect, test } from 'bun:test';
import {
  PlaybackClock,
  PlaybackQueue,
  type Slice,
} from '../src/voice/playback.ts';

const CHUNK = 0.02;

describe('PlaybackClock', () => {
  test('the first chunk starts one lead ahead of now', () => {
    const clock = new PlaybackClock(0.08);
    expect(clock.schedule(10, CHUNK)).toBeCloseTo(10.08, 9);
  });

  test('chunks that arrive in time play back to back with no gap', () => {
    const clock = new PlaybackClock(0.08);
    const starts: number[] = [];
    // Network jitter: chunks land early, late and bunched, never past due.
    for (const arrival of [0, 0.005, 0.03, 0.031, 0.032, 0.09]) {
      starts.push(clock.schedule(arrival, CHUNK));
    }
    for (let i = 1; i < starts.length; i++) {
      expect((starts[i] ?? 0) - (starts[i - 1] ?? 0)).toBeCloseTo(CHUNK, 9);
    }
  });

  test('a chunk after the queue ran dry re-primes with the lead', () => {
    const clock = new PlaybackClock(0.08);
    clock.schedule(0, CHUNK);
    // The queue ended at 0.1; this chunk arrives at 0.5.
    expect(clock.schedule(0.5, CHUNK)).toBeCloseTo(0.58, 9);
  });

  test('a chunk due inside the margin counts as late', () => {
    const clock = new PlaybackClock(0.08, 0.01);
    clock.schedule(0, CHUNK); // queue ends at 0.1
    expect(clock.schedule(0.095, CHUNK)).toBeCloseTo(0.175, 9);
  });

  test('reports what is queued and forgets it on reset', () => {
    const clock = new PlaybackClock(0.08);
    clock.schedule(1, 0.5);
    expect(clock.queued(1)).toBeCloseTo(0.58, 9);
    expect(clock.queued(5)).toBe(0);
    clock.reset();
    expect(clock.queued(1)).toBe(0);
    expect(clock.schedule(1, CHUNK)).toBeCloseTo(1.08, 9);
  });
});

describe('PlaybackQueue', () => {
  const RATE = 24_000;
  const seconds = (s: number) => new Float32Array(Math.round(s * RATE));

  test('a burst far longer than the horizon is handed over just in time', () => {
    const queue = new PlaybackQueue(0.15, 0.06);
    queue.push(seconds(2));
    const first = queue.pump(0);
    const ahead = queue.scheduled(0);
    expect(ahead).toBeGreaterThanOrEqual(0.15);
    expect(ahead).toBeLessThan(0.3);
    expect(queue.waiting).toBeCloseTo(2 - (ahead - 0.06), 3);
    for (const slice of first) expect(slice.samples.length).toBe(480);
  });

  test('pumped on a 20 ms tick, speech is gapless and never 300 ms ahead', () => {
    const queue = new PlaybackQueue(0.15, 0.06);
    queue.push(seconds(0.5));
    queue.push(seconds(0.33));
    const slices: Slice[] = [];
    for (let now = 0; queue.waiting > 0; now += 0.02) {
      slices.push(...queue.pump(now));
      expect(queue.scheduled(now)).toBeLessThan(0.3);
    }
    const total = slices.reduce((sum, s) => sum + s.samples.length, 0);
    expect(total).toBe(Math.round(0.83 * RATE));
    for (let i = 1; i < slices.length; i++) {
      const previous = slices[i - 1] as Slice;
      expect(slices[i]?.start).toBeCloseTo(
        previous.start + previous.samples.length / RATE,
        9,
      );
    }
  });

  test('chunks split across pushes come out in order', () => {
    const queue = new PlaybackQueue(1, 0.06, RATE, 4);
    queue.push(Float32Array.from([1, 2, 3]));
    queue.push(Float32Array.from([4, 5, 6, 7]));
    const out = queue.pump(0).flatMap((s) => [...s.samples]);
    expect(out).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  test('a clear drops what waits and what was scheduled', () => {
    const queue = new PlaybackQueue();
    queue.push(seconds(1));
    queue.pump(0);
    queue.clear();
    expect(queue.waiting).toBe(0);
    expect(queue.scheduled(0)).toBe(0);
    expect(queue.pump(0)).toEqual([]);
  });
});
