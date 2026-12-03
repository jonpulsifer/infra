import { CAPTURE_RATE, Framer, Resampler } from './pcm.ts';

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(
  name: string,
  processor: new () => AudioWorkletProcessor,
): void;

class CaptureProcessor extends AudioWorkletProcessor {
  private readonly resampler = new Resampler(sampleRate, CAPTURE_RATE);
  private readonly framer = new Framer();

  process(inputs: Float32Array[][]): boolean {
    const channel = inputs[0]?.[0];
    if (channel) {
      for (const frame of this.framer.push(this.resampler.push(channel))) {
        this.port.postMessage(frame, [frame]);
      }
    }
    return true;
  }
}

registerProcessor('mate-capture', CaptureProcessor);
