import { WTerm, type WTermOptions } from '@wterm/dom';
import { GhosttyCore } from '@wterm/ghostty';
import wasmPath from '@wterm/ghostty/ghostty-vt.wasm' with { type: 'file' };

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
  const theme = new MutationObserver(() => term.setThemeColors(null));
  theme.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class'],
  });
  return {
    term,
    dispose: () => {
      theme.disconnect();
      term.destroy();
      core.dispose();
    },
  };
}
