import { describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { AutomationEditor } from '../../src/web/views/mate/automation-editor.tsx';
import { SiteDetail } from '../../src/web/views/sites/site.tsx';
import {
  SiteGrants,
  SiteGrantsView,
} from '../../src/web/views/sites/site-grants.tsx';
import { SITE_VIEW } from '../fixtures/scenarios.ts';
import { type FakeNode, installDomShim } from '../harness/dom.ts';
import { chooseMenuOption } from '../harness/picker.ts';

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
    expect(html).toContain('Private · owner and invited viewers');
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

test('an admin picks and confirms a new owner without editing grants', async () => {
  const dom = installDomShim();
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const original = globalThis.fetch;
  const writes: unknown[] = [];
  let owner = 'alice@example.com';
  const recipient = 'automation-chores-agent@kthx.dev';
  function nodes(node: FakeNode): FakeNode[] {
    return [node, ...node.childNodes.flatMap(nodes)];
  }
  function handler(node: FakeNode, name: string) {
    return Reflect.get(
      node,
      Object.keys(node).find((key) => key.startsWith('__reactProps$'))!,
    )[name];
  }
  globalThis.fetch = (async (path, init) => {
    if (String(path).endsWith('/site-principals'))
      return Response.json({
        items: [{ value: recipient, label: 'Chores', meta: 'Automation' }],
      });
    if (String(path).endsWith('/grants'))
      return Response.json({ owner, visibility: 'private', items: [] });
    if (init?.method !== 'PATCH' || path !== '/api/kthx-sites/chores')
      return new Response(null, { status: 404 });
    const body = JSON.parse(String(init.body));
    writes.push(body);
    owner = body.owner;
    return Response.json({ owner });
  }) as typeof fetch;
  try {
    await act(async () =>
      root.render(<SiteGrants siteName="chores" isAdmin={false} />),
    );
    expect(host.textContent).not.toContain('Change owner');
    await act(async () =>
      root.render(<SiteGrants siteName="chores" isAdmin />),
    );
    const button = nodes(host).find(
      (n) => n.tagName === 'BUTTON' && n.textContent === 'Change owner',
    )!;
    await act(async () => handler(button, 'onClick')());
    const picker = nodes(host)
      .filter(
        (n) =>
          n.tagName === 'BUTTON' &&
          n.getAttribute('aria-label') === 'New owner',
      )
      .at(-1)!;
    await chooseMenuOption(
      picker,
      dom.document.body,
      `Automation · Chores${recipient}`,
    );
    expect(writes).toEqual([]);
    const form = nodes(host).find(
      (n) =>
        n.tagName === 'FORM' && n.textContent.includes('Transfer ownership'),
    )!;
    await act(async () => handler(form, 'onSubmit')({ preventDefault() {} }));
    expect(writes).toEqual([{ owner: recipient }]);
    expect(host.textContent).toContain(`owner ${recipient}`);
    expect(host.textContent).toContain('Change owner');
  } finally {
    await act(async () => root.unmount());
    dom.restore();
    globalThis.fetch = original;
  }
});
