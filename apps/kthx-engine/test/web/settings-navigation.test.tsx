import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Principal } from '../../src/commands/types.ts';
import { Screen } from '../../src/web/app.tsx';
import { isSettingsOwner } from '../../src/web/role.ts';
import { routePath } from '../../src/web/router.ts';
import { settingsRoute } from '../../src/web/settings-path.ts';

const owner = {
  id: 'owner',
  role: 'admin',
  kind: 'human',
  installationOwner: true,
  displayName: 'Taylor',
} as const;
function render(path: string, principal: Principal = owner) {
  return renderToStaticMarkup(
    <Screen principal={principal} path={path} onNavigate={() => {}} />,
  );
}

test('Settings ownership respects bound installs, legacy operators, and non-human accounts', () => {
  expect(isSettingsOwner(owner)).toBe(true);
  expect(isSettingsOwner({ id: 'local', displayName: 'Local' })).toBe(true);
  expect(isSettingsOwner({ ...owner, kind: 'agent' })).toBe(false);
  expect(isSettingsOwner({ ...owner, role: 'viewer' })).toBe(false);
  expect(isSettingsOwner({ ...owner, installationOwner: false })).toBe(false);
});

test('no user bookmark substitutes an unrelated chat panel or exposes admin controls', () => {
  for (const role of [
    'admin',
    'viewer',
    'member',
    'deployer',
    'none',
  ] as const) {
    const user = { ...owner, role, installationOwner: false };
    for (const path of [
      '/settings/limits',
      '/settings/mate/connections/failed',
      '/settings/channels',
      '/settings/identity',
      '/settings/targets/abc',
      '/settings/installation',
      '/settings/connections',
      '/targets',
      '/repos',
      '/storage',
    ]) {
      const page = render(path, user);
      expect(page).toContain('Access required');
      expect(page).toContain('Go to Account');
      expect(page).not.toContain('Loading settings');
      expect(page).not.toContain('administration');
      expect(page).not.toContain('Agent tokens');
      expect(page).not.toContain('href="/settings/targets');
    }
  }
});

test('settings destinations, callbacks, and Crew paths resolve precisely', () => {
  for (const [from, to] of [
    ['/settings', '/settings/account'],
    ['/targets', '/settings/targets'],
    ['/repos', '/settings/repositories'],
    ['/storage', '/settings/build/buckets'],
    ['/settings/connections', '/settings/targets'],
    ['/settings/mate/connections/elevenlabs', '/settings/channels/elevenlabs'],
    ['/settings/mate/connections/failed', '/settings/channels/failed'],
    ['/settings/mate/connections/connected', '/settings/channels/connected'],
    [routePath('/settings/mate/controls'), '/settings/models'],
    ['/settings/limits', '/settings/people'],
    ['/settings/mate/limits', '/settings/people'],
    ['/settings/controls', '/settings/models'],
    [routePath('/settings/mate/sandboxes'), '/settings/workers'],
  ] as const)
    expect(settingsRoute(from)?.path).toBe(to);
  expect(settingsRoute('/settings/targets/north%2Fcluster')?.targetId).toBe(
    'north/cluster',
  );
  expect(settingsRoute('/settings/build/registries/ghcr.io%2Fone')?.focus).toBe(
    'registries/ghcr.io%2Fone',
  );
  expect(render('/targets')).toContain(
    '<h2 class="text-2xl font-semibold tracking-tight">Deployment targets',
  );
  expect(render('/settings/identity')).not.toContain('Owner passkeys');
  expect(render('/auth/passkeys')).toContain('Passkeys');
  expect(
    render('/auth/passkeys', { ...owner, installationOwner: false }),
  ).toContain('Passkeys');
  expect(render('/auth/passkeys', { ...owner, kind: 'agent' })).toContain(
    'Access required',
  );
  expect(render('/settings/account')).toContain('Household passkeys');
  expect(
    render('/settings/account', { ...owner, installationOwner: false }),
  ).not.toContain('Household passkeys');
  expect(render('/settings/identity')).not.toContain('Impersonate a member');
});

test('unknown and malformed destinations never open another setting', () => {
  for (const path of [
    '/settings/notifications',
    '/settings/danger',
    '/settings/missing',
    '/settings/targets/%zz',
    '/settings/targets/x/y',
    '/settings/build/buckets/%a',
    '/settings/mate/unknown',
    '/settings/toString',
  ]) {
    expect(render(path)).toContain('Setting not found');
  }
  expect(settingsRoute('/repos-example')).toBeNull();
});
