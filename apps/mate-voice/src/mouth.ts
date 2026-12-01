/**
 * mate's voice in a Discord call: `@repo/mate-voice-speech` runs the
 * text-to-speech session, and this wrapper plays its 24 kHz mono through the
 * call's player at 48 kHz stereo, one stream per utterance. Logs carry
 * counts, never words.
 */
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

/** The player, fed the voice at the rate Discord plays. */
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

/** A text-to-speech session that plays in the Discord call. */
export class Mouth extends TtsSession {
  constructor(options: MouthOptions) {
    super({ ...options, playback: upsampled(options.playback) });
  }
}
