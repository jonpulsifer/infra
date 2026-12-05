import { describe, expect, test } from 'bun:test';
import type { AudioPlayer } from '@discordjs/voice';
import { OTHERS_IDLE_MS } from '../src/native.ts';
import { Playback } from '../src/playback.ts';
import { mixPcm16, RealtimeRelay } from '../src/realtime-relay.ts';
import { capturingLog, FakePlayer, OWNER } from './fakes.ts';

const GUEST = '555555555555555555';

function stereoFrame(sample: number, pairs = 4): Buffer {
  const buf = Buffer.alloc(pairs * 4);
  for (let i = 0; i < pairs; i++) {
    buf.writeInt16LE(sample, i * 4);
    buf.writeInt16LE(sample, i * 4 + 2);
  }
  return buf;
}

describe('mixPcm16', () => {
  test('sums samples across speakers and clamps to 16-bit signed bounds', () => {
    const a = Buffer.alloc(4);
    a.writeInt16LE(25_000, 0);
    a.writeInt16LE(-25_000, 2);
    const b = Buffer.alloc(4);
    b.writeInt16LE(15_000, 0);
    b.writeInt16LE(-15_000, 2);
    const mixed = mixPcm16([a, b]);
    expect(mixed.readInt16LE(0)).toBe(32_767);
    expect(mixed.readInt16LE(2)).toBe(-32_768);
  });
});

describe('RealtimeRelay', () => {
  test('mixes owner and guest Opus frames into 24 kHz mono PCM, evicts idle guests, and plays 24 kHz audio back', () => {
    const audioOut: Buffer[] = [];
    const ticks: (() => void)[] = [];
    let now = 1_000;
    let deleted = 0;
    const player = new FakePlayer();
    const playback = new Playback(player as unknown as AudioPlayer);

    const relay = new RealtimeRelay({
      ownerId: OWNER,
      decoder: () => ({
        decode: (opus) => stereoFrame(opus[0] === 1 ? 1_000 : 2_500),
        delete: () => {
          deleted += 1;
        },
      }),
      playback,
      log: capturingLog(),
      onAudio: (pcm) => audioOut.push(pcm),
      setTicker: ((fn: () => void) => {
        ticks.push(fn);
        return 1;
      }) as unknown as typeof setInterval,
      clearTicker: (() => {}) as typeof clearInterval,
      now: () => now,
    });

    relay.hear(OWNER, Buffer.from([1]));
    relay.hear(GUEST, Buffer.from([2]));
    ticks[0]?.();
    expect(audioOut).toHaveLength(1);
    expect(audioOut[0]?.length).toBe(4);
    expect(audioOut[0]?.readInt16LE(0)).toBe(3_500);
    expect(relay.counts.ownerFrames).toBe(1);
    expect(relay.counts.otherFrames).toBe(1);
    expect(relay.counts.others).toBe(1);

    now += OTHERS_IDLE_MS;
    ticks[0]?.();
    expect(deleted).toBe(1);

    relay.play(Buffer.alloc(100, 1));
    expect(relay.counts.audioIn).toBe(1);
    relay.endAudio();
    relay.hush();
    expect(relay.counts.hushes).toBe(1);

    relay.stop();
    expect(deleted).toBe(2);
  });
});
