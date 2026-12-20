import { describe, expect, test } from 'bun:test';
import type { AudioPlayer } from '@discordjs/voice';
import { OTHERS_IDLE_MS } from '../src/native.ts';
import { Playback } from '../src/playback.ts';
import {
  DECODE_WARN_INTERVAL_MS,
  mixPcm16,
  PLAYBACK_GATE_FRAMES,
  PLAYBACK_GATE_HANGOVER_MS,
  PLAYBACK_GATE_RMS,
  pcmRms,
  RealtimeRelay,
} from '../src/realtime-relay.ts';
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

describe('pcmRms', () => {
  test('computes root mean square across signed 16-bit samples', () => {
    expect(pcmRms(Buffer.alloc(0))).toBe(0);
    const frame = Buffer.alloc(4);
    frame.writeInt16LE(300, 0);
    frame.writeInt16LE(-300, 2);
    expect(pcmRms(frame)).toBe(300);
  });
});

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
    const log = capturingLog();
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
      log,
      onAudio: (pcm) => {
        audioOut.push(pcm);
        return true;
      },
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
    const trace = {
      voiceCall: crypto.randomUUID(),
      voiceSession: crypto.randomUUID(),
      response: 1,
      stream: 1,
      sent: 1,
      dropped: 0,
    };
    now += 30;
    relay.endAudio(trace);
    expect(log.lines.find((l) => l.stage === 'end')).toMatchObject({
      ...trace,
      batch: 1,
      received: 1,
      spanMs: 30,
    });
    expect(log.lines.find((l) => l.stage === 'start')).toMatchObject({
      batch: 1,
      ageMs: 30,
    });
    expect(JSON.stringify(log.lines)).not.toContain(OWNER);
    relay.hush();
    expect(relay.counts.hushes).toBe(1);

    relay.stop();
    expect(deleted).toBe(2);
  });

  test('counts and rate-limits warnings when Opus decoding fails', () => {
    const ticks: (() => void)[] = [];
    let now = 50_000;
    const log = capturingLog();
    const player = new FakePlayer();
    const relay = new RealtimeRelay({
      ownerId: OWNER,
      decoder: () => ({
        decode: () => {
          throw new Error('corrupt packet');
        },
        delete: () => {},
      }),
      playback: new Playback(player as unknown as AudioPlayer),
      log,
      onAudio: () => true,
      setTicker: ((fn: () => void) => {
        ticks.push(fn);
        return 1;
      }) as unknown as typeof setInterval,
      clearTicker: (() => {}) as typeof clearInterval,
      now: () => now,
    });

    relay.hear(OWNER, Buffer.from([1]));
    now += 100;
    relay.hear(OWNER, Buffer.from([2]));
    expect(relay.counts.decodeErrors).toBe(2);
    expect(
      log.lines.filter((l) => l.msg === 'realtime relay: opus decode failed'),
    ).toHaveLength(1);

    now += DECODE_WARN_INTERVAL_MS;
    relay.hear(OWNER, Buffer.from([3]));
    expect(relay.counts.decodeErrors).toBe(3);
    expect(
      log.lines.filter((l) => l.msg === 'realtime relay: opus decode failed'),
    ).toHaveLength(2);
  });

  test('gates low-RMS mic frames during playback and opens after sustained loud speech with hangover', () => {
    const audioOut: Buffer[] = [];
    const ticks: (() => void)[] = [];
    let now = 10_000;
    const player = new FakePlayer();
    const playback = new Playback(player as unknown as AudioPlayer);

    const relay = new RealtimeRelay({
      ownerId: OWNER,
      decoder: () => ({
        decode: (opus) => stereoFrame(opus.readInt16LE(0), 2),
        delete: () => {},
      }),
      playback,
      log: capturingLog(),
      onAudio: (pcm) => {
        audioOut.push(pcm);
        return true;
      },
      setTicker: ((fn: () => void) => {
        ticks.push(fn);
        return 1;
      }) as unknown as typeof setInterval,
      clearTicker: (() => {}) as typeof clearInterval,
      now: () => now,
    });

    const sendSample = (sample: number) => {
      const buf = Buffer.alloc(2);
      buf.writeInt16LE(sample, 0);
      relay.hear(OWNER, buf);
      now += 20;
      ticks[0]?.();
    };

    sendSample(100);
    expect(audioOut).toHaveLength(1);
    expect(relay.counts.gatedFrames).toBe(0);

    relay.play(Buffer.alloc(3_840, 1));
    expect(playback.idle).toBe(false);

    sendSample(PLAYBACK_GATE_RMS - 100);
    expect(audioOut).toHaveLength(1);
    expect(relay.counts.gatedFrames).toBe(1);

    for (let i = 0; i < PLAYBACK_GATE_FRAMES - 1; i++) {
      sendSample(PLAYBACK_GATE_RMS + 500);
    }
    expect(audioOut).toHaveLength(1);
    expect(relay.counts.gatedFrames).toBe(PLAYBACK_GATE_FRAMES);

    sendSample(PLAYBACK_GATE_RMS + 500);
    expect(audioOut).toHaveLength(2);

    sendSample(100);
    expect(audioOut).toHaveLength(3);

    now += PLAYBACK_GATE_HANGOVER_MS;
    sendSample(100);
    expect(audioOut).toHaveLength(3);
    expect(relay.counts.gatedFrames).toBe(PLAYBACK_GATE_FRAMES + 1);
  });
});
