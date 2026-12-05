import { describe, expect, test } from 'bun:test';
import type { AudioPlayer } from '@discordjs/voice';
import { Playback } from '../src/playback.ts';
import { RealtimeRelay } from '../src/realtime-relay.ts';
import type { ScribeEars } from '../src/scribe.ts';
import { capturingLog, FakePlayer, OWNER } from './fakes.ts';

const GUEST = '555555555555555555';

describe('RealtimeRelay', () => {
  test('decodes owner Opus to 24 kHz mono PCM, transcribes guests, and plays 24 kHz audio back', () => {
    const audioOut: Buffer[] = [];
    const transcripts: [string, string, boolean][] = [];
    let decoded = 0;
    let deleted = 0;
    let guestStopped = 0;
    const guestCommits: ((text: string) => void)[] = [];
    const player = new FakePlayer();
    const playback = new Playback(player as unknown as AudioPlayer);

    const relay = new RealtimeRelay({
      ownerId: OWNER,
      decoder: () => ({
        decode: () => {
          decoded += 1;
          const stereo48k = Buffer.alloc(16);
          for (let i = 0; i < 4; i++) {
            stereo48k.writeInt16LE(1000, i * 4);
            stereo48k.writeInt16LE(1000, i * 4 + 2);
          }
          return stereo48k;
        },
        delete: () => {
          deleted += 1;
        },
      }),
      playback,
      log: capturingLog(),
      ears: (_userId, handlers) => {
        guestCommits.push(handlers.onCommitted);
        return {
          start: async () => {},
          hear: () => {},
          stop: () => {
            guestStopped += 1;
          },
        } as unknown as ScribeEars;
      },
      onAudio: (pcm) => audioOut.push(pcm),
      onTranscript: (userId, text, final) =>
        transcripts.push([userId, text, final]),
    });

    relay.hear(OWNER, Buffer.from([1, 2]));
    expect(decoded).toBe(1);
    expect(audioOut).toHaveLength(1);
    expect(audioOut[0]?.length).toBe(4);
    expect(audioOut[0]?.readInt16LE(0)).toBe(1000);

    relay.hear(GUEST, Buffer.from([3, 4]));
    guestCommits[0]?.('hey mate');
    expect(transcripts).toEqual([[GUEST, 'hey mate', true]]);

    relay.play(Buffer.alloc(100, 1));
    expect(relay.counts.audioIn).toBe(1);
    relay.endAudio();
    relay.hush();
    expect(relay.counts.hushes).toBe(1);

    relay.stop();
    expect(deleted).toBe(1);
    expect(guestStopped).toBe(1);
  });
});
