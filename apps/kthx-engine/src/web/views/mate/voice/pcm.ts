export const CAPTURE_RATE = 48_000;
export const FRAME_SAMPLES = (CAPTURE_RATE * 20) / 1000;
export const PLAYBACK_RATE = 24_000;

export class Resampler {
  private readonly step: number;
  private position = 0;
  private previous = 0;

  constructor(
    readonly inRate: number,
    readonly outRate: number,
  ) {
    if (!(inRate > 0 && outRate > 0)) {
      throw new RangeError('rates must be > 0');
    }
    this.step = inRate / outRate;
  }

  push(input: Float32Array): Float32Array {
    if (this.inRate === this.outRate) return input.slice();
    if (input.length === 0) return new Float32Array(0);
    const out: number[] = [];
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

export function encodeS16le(samples: Float32Array): ArrayBuffer {
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buffer;
}

export class Framer {
  private readonly pending: Float32Array;
  private filled = 0;

  constructor(readonly size: number = FRAME_SAMPLES) {
    this.pending = new Float32Array(size);
  }

  push(samples: Float32Array): ArrayBuffer[] {
    const frames: ArrayBuffer[] = [];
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

export class S16leDecoder {
  private carry: number | null = null;

  push(chunk: ArrayBuffer | Uint8Array): Float32Array<ArrayBuffer> {
    const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    const joined =
      this.carry === null ? bytes : new Uint8Array(bytes.length + 1);
    if (this.carry !== null) {
      joined[0] = this.carry;
      joined.set(bytes, 1);
    }
    const whole = joined.length - (joined.length % 2);
    this.carry = whole < joined.length ? (joined[whole] ?? 0) : null;
    const view = new DataView(joined.buffer, joined.byteOffset, whole);
    const out = new Float32Array(whole / 2);
    for (let i = 0; i < out.length; i++) {
      out[i] = view.getInt16(i * 2, true) / 0x8000;
    }
    return out;
  }

  reset(): void {
    this.carry = null;
  }
}
