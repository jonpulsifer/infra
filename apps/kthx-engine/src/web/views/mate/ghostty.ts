import { WTerm, type WTermOptions } from '@wterm/dom';
import { GhosttyCore } from '@wterm/ghostty';
import wasmPath from '@wterm/ghostty/ghostty-vt.wasm' with { type: 'file' };
import { rexViewport } from './rex-viewport.ts';

export async function terminal(element: HTMLElement, options: WTermOptions) {
  const core = await GhosttyCore.load({ wasmPath, imageStorageLimit: 0 });
  const term = new WTerm(element, { ...options, core, webmcp: false });
  try {
    await term.init();
  } catch (error) {
    term.destroy();
    core.dispose();
    throw error;
  }
  const input = element.querySelector('textarea');
  const resetInputOutsideViewport = () => {
    if (
      input &&
      core.getScrollbackCount() === 0 &&
      input.offsetTop + input.offsetHeight > element.clientHeight
    ) {
      input.style.top = '0px';
    }
  };
  const viewport = rexViewport(
    core,
    (data) => {
      term.write(data);
      resetInputOutsideViewport();
    },
    (data) => term.onData?.(data),
    () =>
      Number.parseFloat(
        getComputedStyle(element).getPropertyValue('--term-row-height'),
      ) || 17,
  );
  element.addEventListener('wheel', viewport.wheel, { passive: false });
  const theme = new MutationObserver(() => term.setThemeColors(null));
  theme.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class'],
  });
  return {
    term,
    snapshot: viewport.snapshot,
    dispose: () => {
      theme.disconnect();
      element.removeEventListener('wheel', viewport.wheel);
      term.destroy();
      core.dispose();
    },
  };
}
