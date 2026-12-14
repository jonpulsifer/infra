import { expect, test } from 'bun:test';
import { GhosttyCore } from '@wterm/ghostty';
import { rexViewport } from '../../../src/web/views/mate/rex-viewport.ts';

const wasm = Bun.file(
  new URL(import.meta.resolve('@wterm/ghostty/ghostty-vt.wasm')),
);
const wasmPath = `data:application/wasm;base64,${Buffer.from(await wasm.arrayBuffer()).toString('base64')}`;

async function withViewport(
  run: (fixture: {
    core: GhosttyCore;
    input: string[];
    snapshot: (screen: string) => void;
    wheel: (event: WheelEventInit) => boolean;
  }) => void,
) {
  const core = await GhosttyCore.load({ wasmPath });
  try {
    core.init(80, 24);
    const input: string[] = [];
    const viewport = rexViewport(
      core,
      (data) => core.writeString(data),
      (data) => input.push(data),
      () => 20,
    );
    run({
      core,
      input,
      snapshot: viewport.snapshot,
      wheel: (init) => {
        const event = Object.assign(new Event('wheel', { cancelable: true }), {
          deltaMode: 0,
          deltaX: 0,
          deltaY: 0,
          ...init,
        });
        viewport.wheel(event as WheelEvent);
        return event.defaultPrevented;
      },
    });
  } finally {
    core.dispose();
  }
}

test('a fullscreen snapshot finishes synchronized output and paints on the alternate grid', async () => {
  await withViewport(({ core, snapshot }) => {
    snapshot('\x1b[?1049h\x1b[?2026h\x1b[24;1HTUI status');
    expect(core.usingAltScreen()).toBe(true);
    expect(core.synchronizedOutput()).toBe(false);
    expect(core.getCell(23, 0).char).toBe('T'.charCodeAt(0));
    expect(core.getScrollbackCount()).toBe(0);
  });
});

test('alternate scrolling accumulates trackpad movement and follows the cursor key mode', async () => {
  await withViewport(({ input, snapshot, wheel }) => {
    snapshot('\x1b[?1h\x1b[?1049hfullscreen');
    expect(wheel({ deltaY: -8 })).toBe(true);
    expect(input).toEqual([]);
    snapshot('\x1b[?1h\x1b[?1049hupdated');
    expect(wheel({ deltaY: -12 })).toBe(true);
    expect(input).toEqual(['\x1bOA']);
    snapshot('\x1b[?1049hfullscreen');
    expect(wheel({ deltaMode: 1, deltaY: 2 })).toBe(true);
    expect(input).toEqual(['\x1bOA', '\x1b[B\x1b[B']);
  });
});

test('the wheel fallback leaves shell history, mouse reporting, disabled alternate scrolling and zoom alone', async () => {
  await withViewport(({ input, snapshot, wheel }) => {
    snapshot('\x1b[?1049hfullscreen');
    expect(wheel({ deltaY: 40, ctrlKey: true })).toBe(false);
    expect(wheel({ deltaY: 40, shiftKey: true })).toBe(false);
    expect(wheel({ deltaX: 60, deltaY: 10 })).toBe(false);
    snapshot('\x1b[?1002h\x1b[?1006h\x1b[?1049hmouse app');
    expect(wheel({ deltaY: 40 })).toBe(false);
    snapshot('\x1b[?1007l\x1b[?1049hno alternate scroll');
    expect(wheel({ deltaY: 40 })).toBe(false);
    snapshot('shell prompt');
    expect(wheel({ deltaY: 40 })).toBe(false);
    expect(input).toEqual([]);
  });
});
