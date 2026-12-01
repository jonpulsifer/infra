/**
 * The owner's words, from ElevenLabs Scribe over one realtime WebSocket per
 * call: `@repo/mate-voice-speech` runs the session, and this wrapper turns
 * each Discord Opus frame into the 48 kHz mono it hears. Discord sends
 * nothing in silence, so the session's ticker fills the gaps. Logs carry
 * counts, never audio or words.
 */
import {
  ScribeSession,
  type ScribeSessionOptions,
} from '@repo/mate-voice-speech';
import { downmixToMono } from './audio.ts';
import type { Decoder } from './engine.ts';

export {
  CHUNK_MS,
  FRAMES_PER_CHUNK,
  REDIAL_MS,
  SCRIBE_MODEL,
  SCRIBE_PATH,
  SCRIBE_SAMPLE_RATE,
  type ScribeCounts,
  scribeUrl,
  VAD_SILENCE_SECS,
} from '@repo/mate-voice-speech';

export interface ScribeOptions extends Omit<ScribeSessionOptions, 'decoder'> {
  /** Opus to s16le 48 kHz stereo, made when the session opens. */
  decoder(): Decoder;
}

/** A Scribe session fed Discord's Opus frames. */
export class ScribeEars extends ScribeSession {
  constructor(options: ScribeOptions) {
    super({
      ...options,
      decoder: () => {
        const opus = options.decoder();
        return {
          decode: (frame) => downmixToMono(opus.decode(frame)),
          delete: () => opus.delete(),
        };
      },
    });
  }
}
