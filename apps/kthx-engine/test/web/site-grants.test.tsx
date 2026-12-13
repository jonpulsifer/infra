import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { AutomationEditor } from '../../src/web/views/mate/automation-editor.tsx';
import { SiteDetail } from '../../src/web/views/sites/site.tsx';
import { SiteGrantsView } from '../../src/web/views/sites/site-grants.tsx';
import { SITE_VIEW } from '../fixtures/scenarios.ts';

describe('site grants UI', () => {
  test('renders current grants, owner metadata, role selectors, and add form when editable', () => {
    const html = renderToStaticMarkup(
      <SiteGrantsView
        siteName="chores"
        owner="alice@example.com"
        visibility="private"
        grants={[
          {
            site: 'chores',
            subject: 'builder-agent@kthx.dev',
            role: 'editor',
            grantedBy: 'alice@example.com',
            createdAt: '2026-06-01T00:00:00Z',
            updatedAt: '2026-06-01T00:00:00Z',
          },
        ]}
        canEdit={true}
        onAddGrant={() => {}}
        onChangeRole={() => {}}
        onRemoveGrant={() => {}}
      />,
    );
    expect(html).toContain('Access grants');
    expect(html).toContain('chores');
    expect(html).toContain('alice@example.com');
    expect(html).toContain('private');
    expect(html).toContain('builder-agent@kthx.dev');
    expect(html).toContain('Grant access');
    expect(html).toContain('Revoke');
  });

  test('renders read-only grant badges without edit controls when canEdit is false', () => {
    const html = renderToStaticMarkup(
      <SiteGrantsView
        siteName="chores"
        grants={[
          {
            site: 'chores',
            subject: 'bob@example.com',
            role: 'viewer',
            grantedBy: 'alice@example.com',
            createdAt: '2026-06-01T00:00:00Z',
            updatedAt: '2026-06-01T00:00:00Z',
          },
        ]}
        canEdit={false}
      />,
    );
    expect(html).toContain('bob@example.com');
    expect(html).toContain('viewer');
    expect(html).not.toContain('Grant access');
    expect(html).not.toContain('Revoke');
  });

  test('SiteDetail mounts Access grants when authenticated and omits it when unauthenticated', () => {
    const anonHtml = renderToStaticMarkup(
      <SiteDetail site={SITE_VIEW} principal={null} />,
    );
    expect(anonHtml).not.toContain('Access grants');

    const authHtml = renderToStaticMarkup(
      <SiteDetail
        site={SITE_VIEW}
        principal={{ id: 'ada', displayName: 'Ada' }}
      />,
    );
    expect(authHtml).toContain('Access grants');
  });

  test('AutomationEditor displays resolved automation identity and permission narrowing fields', () => {
    const html = renderToStaticMarkup(
      <AutomationEditor
        catalogue={{
          profiles: ['operator', 'investigator'],
          automations: [
            {
              id: 'auto-1',
              title: 'Nightly Sync',
              slug: 'nightly-sync',
              identityEmail: 'automation-nightly-sync-agent@kthx.dev',
              prompt: 'Sync status.',
              profile: 'operator',
              enabled: true,
              schedule: { time: '02:00', timezone: 'UTC', weekday: null },
              githubPolicy: {
                mode: 'selected',
                repos: [{ repo: 'jonpulsifer/infra', preset: 'read' }],
              },
              enginePolicy: { role: 'viewer' },
            },
          ],
        }}
        id="auto-1"
        onNavigate={() => {}}
      />,
    );
    expect(html).toContain('automation-nightly-sync-agent@kthx.dev');
    expect(html).toContain('Permission narrowing');
    expect(html).toContain('GitHub repository');
    expect(html).toContain('Engine role');
  });
});

test('automation scopes keep unavailable apps visible and distinguish no sites from unrestricted', () => {
  const html = renderToStaticMarkup(
    <AutomationEditor
      catalogue={{
        profiles: ['operator'],
        automations: [
          {
            id: 'daily',
            profile: 'operator',
            title: 'Daily',
            enabled: true,
            prompt: 'Test',
            schedule: { time: '12:00', timezone: 'UTC', weekday: null },
            siteAccess: { allowedSites: [] },
            enginePolicy: { role: 'viewer', allowedApps: ['archived'] },
            githubPolicy: {
              mode: 'selected',
              repos: [{ repo: 'team/legacy', preset: 'read' }],
            },
          },
        ],
      }}
      id="daily"
      onNavigate={() => {}}
    />,
  );
  expect(html).toContain('No sites');
  expect(html).toContain('Allow all sites in scope');
  expect(html).toContain('Remove archived');
  expect(html).toContain('team/legacy');
  expect(html).not.toContain('placeholder="owner/repo"');
});
