import { expect, test } from 'bun:test';
import { clientPaths } from '../../src/web/client-paths.ts';
import { paletteItems } from '../../src/web/components/command-palette.tsx';

test('retired developer pages have no client routes or palette entries', () => {
  const entries = paletteItems(null);
  for (const path of ['/developer/cli', '/developer/sdk', '/developer/mcp']) {
    expect(clientPaths).not.toContain(path);
    expect(entries.some((entry) => entry.path === path)).toBe(false);
  }
});
