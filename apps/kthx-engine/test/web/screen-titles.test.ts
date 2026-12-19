import { describe, expect, test } from 'bun:test';
import { landingPath, titleOf } from '../../src/web/app.tsx';
import { PRODUCT_NAME } from '../../src/web/brand.ts';

describe('titleOf', () => {
  test.each([
    ['/', undefined],
    ['', undefined],
    ['/mate', 'Chat'],
    ['/mate/thread-1', 'Chat'],
    ['/mate/sessions', 'Sessions'],
    ['/agents', 'Agents'],
    ['/agents?agent=operator&section=subagents', 'Agents'],
    ['/settings/mate/agents', 'Agents'],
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
    ['/developer/cli', 'CLI'],
    ['/developer/sdk', 'SDK'],
    ['/developer/mcp', 'MCP'],
    ['/settings', 'Settings'],
    ['/auth/passkeys', 'Passkeys'],
    ['/settings/build/registries/ghcr.io%2Flab', 'Settings'],
    ['/settings/targets/cloud', 'Settings'],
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

test('signed-in home opens chat while keeping /overview and thread links intact', () => {
  const household = { id: 'p', displayName: 'Person', personId: 'p' };
  const operator = { id: 'admin', displayName: 'Admin' };
  expect(landingPath('/', household)).toBe('/mate');
  expect(landingPath('/', operator)).toBe('/mate');
  expect(landingPath('/overview', household)).toBe('/overview');
  expect(landingPath('/mate/thread-1', household)).toBe('/mate/thread-1');
  expect(landingPath('/', null)).toBe('/');
});
