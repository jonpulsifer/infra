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
  decoder(): Decoder;
}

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
