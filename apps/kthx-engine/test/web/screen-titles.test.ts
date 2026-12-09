import { describe, expect, test } from 'bun:test';
import { landingPath, titleOf } from '../../src/web/app.tsx';
import { PRODUCT_NAME } from '../../src/web/brand.ts';

describe('titleOf', () => {
  test.each([
    ['/', undefined],
    ['', undefined],
    ['/mate', 'Chat'],
    ['/mate/thread-1', 'Chat'],
    ['/apps', 'Apps'],
    ['/apps/hub', 'hub'],
    ['/hub', 'hub'],
    ['/sites/acme', 'acme'],
    ['/sites', 'sites'],
    ['/apps/new', 'New App'],
    ['/apps/new/7', 'New App'],
    ['/deploys', 'Deploys'],
    ['/deploys/42', 'Deploy #42'],
    ['/builds', 'Builds'],
    ['/builds/9', 'Build #9'],
    ['/sources', 'Sources'],
    ['/artifacts', 'Artifacts'],
    ['/datastores', 'Datastores'],
    ['/cli', 'CLI'],
    ['/sdk', 'SDK'],
    ['/mcp', 'MCP'],
    ['/settings', 'Settings'],
    ['/settings/connections', 'Settings'],
    ['/targets', 'Settings'],
    ['/repos', 'Settings'],
    ['/storage', 'Settings'],
  ])('%s → %s', (path, page) => {
    expect(titleOf(path)).toBe(
      page === undefined ? PRODUCT_NAME : `${page} · ${PRODUCT_NAME}`,
    );
  });
});

test('household home opens chat without moving the operations workspace or thread links', () => {
  const principal = { id: 'p', displayName: 'Person', personId: 'p' };
  expect(landingPath('/', principal)).toBe('/mate');
  expect(landingPath('/overview', principal)).toBe('/overview');
  expect(landingPath('/mate/thread-1', principal)).toBe('/mate/thread-1');
  expect(landingPath('/', { id: 'admin', displayName: 'Admin' })).toBe('/');
});
