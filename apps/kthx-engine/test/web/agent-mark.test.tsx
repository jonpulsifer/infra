import { expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { AgentMark } from '../../src/web/views/mate/agent-mark.tsx';
import { installDomShim } from '../harness/dom.ts';

test('a visible sprite animates, freezes for reduced motion and retires the last clock offscreen', async () => {
  const samples = new Set<bigint | number>();
  const callbacks = new Map<number, FrameRequestCallback>();
  let id = 0;
  let visibility: (visible: boolean) => void = () => {};
  const media = Object.assign(new EventTarget(), { matches: false });
  const dom = installDomShim({
    matchMedia: () => media,
    ImageData: class {
      data: Uint8ClampedArray;
      constructor(w: number, h: number) {
        this.data = new Uint8ClampedArray(w * h * 4);
      }
    },
    IntersectionObserver: class {
      constructor(call: (entries: { isIntersecting: boolean }[]) => void) {
        visibility = (visible) => call([{ isIntersecting: visible }]);
      }
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame: (f: FrameRequestCallback) => {
      callbacks.set(++id, f);
      return id;
    },
    cancelAnimationFrame: (key: number) => callbacks.delete(key),
  });
  const create = dom.document.createElement.bind(dom.document);
  dom.document.createElement = (tag) => {
    const node = create(tag);
    if (tag === 'canvas')
      Object.assign(node, {
        getContext: () => ({
          putImageData: (image: ImageData) => samples.add(Bun.hash(image.data)),
        }),
      });
    return node;
  };
  const root = createRoot(create('div') as unknown as Element);
  try {
    await act(async () => root.render(<AgentMark sprite="inky" />));
    expect(samples.size).toBe(1);
    expect(callbacks.size).toBe(0);
    visibility(true);
    const start = performance.now();
    for (let tick = 1; tick < 40; tick++) {
      expect(callbacks.size).toBe(1);
      const draw = [...callbacks.values()][0]!;
      callbacks.clear();
      draw(start + tick * 25);
    }
    expect(samples.size).toBeGreaterThan(10);
    media.matches = true;
    media.dispatchEvent(new Event('change'));
    expect(callbacks.size).toBe(0);
    media.matches = false;
    media.dispatchEvent(new Event('change'));
    expect(callbacks.size).toBe(1);
    visibility(false);
    expect(callbacks.size).toBe(0);
    visibility(true);
  } finally {
    await act(async () => root.unmount());
    dom.restore();
  }
  expect(callbacks.size).toBe(0);
});
