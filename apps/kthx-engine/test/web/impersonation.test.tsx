import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  consolePath,
  matchesMember,
  parseView,
  storedView,
} from '../../src/web/impersonation.ts';
import { SettingsScreen } from '../../src/web/views/settings/layout.tsx';

const view = {
  id: '400f8418-70a8-4ab0-96dd-9b3e6a74a931',
  target: 'alex',
  expiresAt: 1,
};

test('a stored view never silently routes requests as the owner, even after expiry', () => {
  expect(storedView(null)).toBeNull();
  expect(storedView(JSON.stringify(view))).toEqual(view);
  for (const corrupt of ['{', 'null', '{}']) {
    expect(consolePath('/api/mate/me', storedView(corrupt))).toBe(
      '/member-view/unavailable/api/mate/me',
    );
  }
  expect(parseView(view)).toEqual(view);
  expect(parseView({ ...view, id: '../' })).toBeNull();
  for (const path of [
    '/internal/auth/session',
    '/internal/commands/listApps',
    '/api/mate/me',
    '/api/kthx-sites/demo/files',
    '/api/mate/threads/id/events',
  ]) {
    expect(consolePath(path, view)).toBe(`/member-view/${view.id}${path}`);
    expect(consolePath(path, null)).toBe(path);
  }
  const member = {
    id: 'alex',
    personId: 'alex',
    displayName: 'Alex',
    kind: 'human',
    role: 'member',
  } as const;
  expect(matchesMember(view, member)).toBe(true);
  expect(matchesMember(view, { ...member, role: 'admin' })).toBe(false);
  expect(matchesMember(view, { ...member, id: 'owner' })).toBe(false);
  expect(matchesMember(view, { ...member, personId: 'different' })).toBe(false);
  expect(matchesMember(view, null)).toBe(false);
});

test('account links to administration without embedding impersonation or passkey management', () => {
  const account = (installationOwner: boolean, personId?: string) =>
    renderToStaticMarkup(
      <SettingsScreen
        path="/settings/account"
        principal={{
          id: 'a',
          displayName: 'Alex',
          personLogin: 'a@example.test',
          role: 'admin',
          kind: 'human',
          installationOwner,
          personId,
        }}
        onNavigate={() => {}}
      />,
    );
  for (const personId of ['alex', undefined]) {
    const page = account(true, personId);
    expect(page).toContain('Alex');
    expect(page).toContain(personId ? 'Tailscale' : 'Passkey');
    expect(page).toContain('>Owner<');
    expect(page).not.toContain('Impersonate a member');
    expect(page).toContain('/settings/people');
    expect(page).not.toContain('Owner passkeys');
    expect(page).toContain('Agent tokens');
    expect(page).toContain('/settings/appearance');
    expect(page).not.toContain('Follow the system theme');
  }
  const other = account(false, 'alex');
  expect(other).toContain('>User<');
  expect(other).not.toContain('Impersonate a member');
  expect(other).not.toContain('Owner passkeys');
  expect(other).not.toContain('Agent tokens');
});
