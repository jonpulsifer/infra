import type { GhosttyCore } from '@wterm/ghostty';

const RESET_TERMINAL = '\x1bc';
const END_SYNCHRONIZED_OUTPUT = '\x1b[?2026l';

export function rexViewport(
  core: Pick<
    GhosttyCore,
    'usingAltScreen' | 'mouseTracking' | 'cursorKeysApp' | 'getRows'
  >,
  write: (data: string) => void,
  send: (data: string) => void,
  rowHeight: () => number,
) {
  let alternateScroll = true;
  let remainder = 0;
  return {
    snapshot(screen: string) {
      alternateScroll = !screen.includes('\x1b[?1007l');
      write(`${RESET_TERMINAL}${screen}${END_SYNCHRONIZED_OUTPUT}`);
      if (!alternateScroll || !core.usingAltScreen() || core.mouseTracking())
        remainder = 0;
    },
    wheel(event: WheelEvent) {
      if (
        event.defaultPrevented ||
        !alternateScroll ||
        !core.usingAltScreen() ||
        core.mouseTracking() ||
        event.shiftKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey
      )
        return;
      const mode = event.deltaMode;
      if (!event.deltaY || Math.abs(event.deltaY) < Math.abs(event.deltaX))
        return;
      const rows = core.getRows();
      const delta =
        mode === 1
          ? event.deltaY
          : mode === 2
            ? event.deltaY * rows
            : event.deltaY / rowHeight();
      event.preventDefault();
      if (Math.sign(delta) !== Math.sign(remainder)) remainder = 0;
      const total = delta + remainder;
      const steps = Math.min(rows, Math.abs(Math.trunc(total)));
      remainder = total % 1;
      if (steps) {
        const key = `${core.cursorKeysApp() ? '\x1bO' : '\x1b['}${total < 0 ? 'A' : 'B'}`;
        send(key.repeat(steps));
      }
    },
  };
}
