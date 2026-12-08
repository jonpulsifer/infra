export const CAPTURE_WORKLET_SOURCE = `
const CAPTURE_RATE = 48000;
const FRAME_SAMPLES = (CAPTURE_RATE * 20) / 1000;

class Resampler {
  constructor(inRate, outRate) {
    this.inRate = inRate;
    this.outRate = outRate;
    this.step = inRate / outRate;
    this.position = 0;
    this.previous = 0;
  }

  push(input) {
    if (this.inRate === this.outRate) return input.slice();
    if (input.length === 0) return new Float32Array(0);
    const out = [];
    let t = this.position;
    while (Math.floor(t) + 1 < input.length) {
      const i = Math.floor(t);
      const frac = t - i;
      const s0 = i < 0 ? this.previous : (input[i] ?? 0);
      const s1 = input[i + 1] ?? 0;
      out.push(s0 + (s1 - s0) * frac);
      t += this.step;
    }
    this.position = t - input.length;
    this.previous = input[input.length - 1] ?? 0;
    return Float32Array.from(out);
  }
}

function encodeS16le(samples) {
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buffer;
}

class Framer {
  constructor(size = FRAME_SAMPLES) {
    this.size = size;
    this.pending = new Float32Array(size);
    this.filled = 0;
  }

  push(samples) {
    const frames = [];
    let offset = 0;
    while (offset < samples.length) {
      const take = Math.min(this.size - this.filled, samples.length - offset);
      this.pending.set(samples.subarray(offset, offset + take), this.filled);
      this.filled += take;
      offset += take;
      if (this.filled === this.size) {
        frames.push(encodeS16le(this.pending));
        this.filled = 0;
      }
    }
    return frames;
  }
}

class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.resampler = new Resampler(sampleRate, CAPTURE_RATE);
    this.framer = new Framer();
  }

  process(inputs) {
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
`;
