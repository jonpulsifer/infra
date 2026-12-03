import {
  type SpeechPlayback,
  type SpeechStream,
  TTS_OUTPUT_RATE,
  TtsSession,
  type TtsSessionOptions,
} from '@repo/mate-voice-speech';
import { upsampleToStereo48k } from './audio.ts';
import type { Playback } from './playback.ts';

export {
  CLAUSE_MAX_CHARS,
  CLAUSE_MIN_CHARS,
  clauseEnd,
  KEEPALIVE_MS,
  TTS_INACTIVITY_SECS,
  TTS_OUTPUT_RATE,
  type TtsCounts as MouthCounts,
  ttsUrl,
  type VoiceSettings,
} from '@repo/mate-voice-speech';

export interface MouthOptions extends Omit<TtsSessionOptions, 'playback'> {
  playback: Playback;
}

function upsampled(playback: Playback): SpeechPlayback {
  return {
    get idle() {
      return playback.idle;
    },
    get underruns() {
      return playback.underruns;
    },
    stop: () => playback.stop(),
    openStream(): SpeechStream {
      const stream = playback.openStream();
      return {
        get open() {
          return stream.open;
        },
        write: (pcm) => stream.write(upsampleToStereo48k(pcm, TTS_OUTPUT_RATE)),
        end: () => stream.end(),
        abort: () => stream.abort(),
      };
    },
  };
}

export class Mouth extends TtsSession {
  constructor(options: MouthOptions) {
    super({ ...options, playback: upsampled(options.playback) });
  }
}
