import { describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SiteView } from '../../src/commands/views.ts';
import { parseEvent } from '../../src/web/views/mate/lib/events.ts';
import { siteLink } from '../../src/web/views/mate/lib/links-handoff.ts';
import {
  ARTIFACT_IFRAME_SANDBOX,
  SitePreview,
} from '../../src/web/views/sites/preview.tsx';
import { SiteDetail } from '../../src/web/views/sites/site.tsx';
import { SITE_VIEW } from '../fixtures/scenarios.ts';
import { type FakeNode, installDomShim } from '../harness/dom.ts';

const render = (site: SiteView = SITE_VIEW) =>
  renderToStaticMarkup(<SiteDetail site={site} onReload={() => undefined} />);

const words = (markup: string) =>
  markup
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, ' ');

describe('the site workspace', () => {
  test('restricted links preserve the current console and deep path without sharing a login', () => {
    const url = 'https://acme.sites.example/notes?q=1#today';
    for (const origin of [
      'https://tail.test',
      'https://folly.test',
      'https://control.test',
    ]) {
      for (const visibility of ['household', 'private']) {
        expect(siteLink('acme', visibility, url, origin)).toBe(
          visibility === 'household'
            ? 'https://acme.internal.sites.example/notes?q=1#today'
            : origin + '/open-site/acme?next=%2Fnotes%3Fq%3D1%23today',
        );
        expect(
          parseEvent(
            'artifact',
            JSON.stringify({ site: 'acme', visibility, url }),
          ),
        ).toMatchObject({ artifact: { visibility } });
      }
      for (const visibility of ['unlisted', 'public'])
        expect(siteLink('acme', visibility, url, origin)).toBe(url);
    }
  });

  test('Crew opens private sites through the Sites edge, not its blocked management API', () => {
    const url = 'https://acme.kthx.dev/notes?q=1#today';
    expect(siteLink('acme', 'private', url, 'https://crew.kthx.dev')).toBe(url);
  });

  test('a Crew preview loads the site without calling the management API', async () => {
    const calls: string[] = [];
    const dom = installDomShim({
      location: { origin: 'https://crew.kthx.dev' },
      fetch: async (path: string) => {
        calls.push(path);
        return Response.json({});
      },
    });
    const host = dom.document.createElement('div');
    const root = createRoot(host as unknown as Element);
    try {
      await act(async () => {
        root.render(
          <SitePreview
            site="acme"
            url="https://acme.kthx.dev"
            version={3}
            authenticated
            mobile={false}
            nonce={0}
          />,
        );
      });
      expect(calls).toEqual([]);
      expect(host.childNodes[0]?.getAttribute('src')).toBe(
        'https://acme.kthx.dev/?_preview=3',
      );
    } finally {
      act(() => root.unmount());
      dom.restore();
    }
  });

  test('the top flow shows the published bundle and its actual ingress URL, without a build', () => {
    const markup = render();
    const flow = markup.slice(
      markup.indexOf('aria-label="Release flow"'),
      markup.indexOf('>Usage<'),
    );
    const text = words(flow);
    expect(text).toContain('Source Static files Artifact Bundle');
    expect(text).toContain('Deploy Site · release 7');
    expect(text).not.toContain('Build');
    expect(flow).toContain('href="https://acme.sites.example"');
  });
  test('the header names the site and opens it in a new tab', () => {
    const markup = render();
    expect(words(markup)).toContain(' site ');
    expect(markup).toContain('>acme</span></h1>');
    expect(markup).toContain('href="https://acme.sites.example"');
    expect(markup).toContain('target="_blank"');
    expect(words(markup)).toContain('Open site');
  });

  test('the summary states status, release, owner, address and database', () => {
    const text = words(render());
    expect(text).toContain('Status Live');
    expect(text).toContain('release 7 · held');
    expect(text).toContain('Owner ada@example.org');
    expect(text).toContain('Address https://acme.sites.example');
    expect(text).toContain('Database ready');
  });

  test('an anonymous claim says so, and an agent sees no Owner row', () => {
    expect(words(render({ ...SITE_VIEW, owner: null }))).toContain(
      'Owner anonymous',
    );
    const { owner: _, ...agentView } = SITE_VIEW;
    expect(words(render(agentView))).not.toContain('Owner');
  });

  test('a database kthx has not made yet is repairing', () => {
    expect(words(render({ ...SITE_VIEW, provisioned: false }))).toContain(
      'Database repairing',
    );
  });

  test('the releases mark the serving one, and held only on it', () => {
    const markup = render();
    const text = words(markup);
    expect(text).toContain('7 serving held');
    expect(text.match(/serving/g)).toHaveLength(1);
    expect(text).toContain('7a1c7a1c7a1c');
    expect(markup).toContain(`title="sha256:${'7a1c'.repeat(16)}"`);
    expect(text).toContain('180 KiB');
    expect(text).toContain('2.3 MiB');
  });

  test('a released but unheld site is not marked held', () => {
    const text = words(render({ ...SITE_VIEW, held: false }));
    expect(text).toContain('7 serving');
    expect(text).not.toContain('held');
  });

  test('a site with no upload says so and has no serving release', () => {
    const text = words(
      render({
        ...SITE_VIEW,
        release: null,
        held: false,
        releases: [],
        at: undefined,
        when: undefined,
      }),
    );
    expect(text).toContain('Status Never deployed');
    expect(text).toContain('Nothing uploaded yet.');
    expect(text).not.toContain('serving');
  });

  test('usage reads against each quota', () => {
    const text = words(render());
    expect(text).toContain('Database 1.2 MiB of 100 MiB');
    expect(text).toContain('Files 50 MiB of 1.0 GiB');
    expect(text).toContain('AI requests today 12 of 200');
    expect(text).toContain('AI tokens today 48,210 of 500,000');
  });

  test('without a principal only reload and copy buttons appear', () => {
    const markup = render();
    const buttons = markup.match(/<button[^>]*>.*?<\/button>/g) ?? [];
    const labels = buttons.map(
      (button) =>
        button.match(/aria-label="([^"]+)"/)?.[1] ?? words(button).trim(),
    );
    expect(labels).toEqual([
      'Copy site link',
      'Reload',
      ...SITE_VIEW.releases.map((r) => `Copy digest of release ${r.n}`),
    ]);
    expect(words(markup)).not.toMatch(/\b(delete|roll ?back|claim|hold)\b/i);
  });

  test('no copy names the engine', () => {
    expect(render()).not.toMatch(/spindrift/i);
  });
});

test('a live bundle without release history is not an empty site', () => {
  const markup = render({ ...SITE_VIEW, held: false, releases: [] });
  expect(words(markup)).toContain('Published bundle');
  expect(words(markup)).not.toContain('Nothing uploaded yet.');
  expect(markup).not.toContain('Copy digest');
});

test('usage caps overages without losing the actual count or dividing by zero', () => {
  const markup = render({
    ...SITE_VIEW,
    usage: { ...SITE_VIEW.usage, aiRequestsToday: 251 },
    quotas: { ...SITE_VIEW.quotas, dbBytes: 0 },
  });
  expect(markup).toContain('aria-valuenow="100"');
  expect(markup).toContain('aria-valuetext="251 of 200"');
  expect(markup).not.toMatch(/NaN|Infinity/);
  expect(words(markup)).toContain('Database 1.2 MiB of 0 B');
});

test('a site without a deployment has no preview tab', () => {
  const markup = renderToStaticMarkup(
    <SiteDetail
      site={{ ...SITE_VIEW, held: false, release: null, releases: [] }}
      principal={{ id: 'ada' }}
      onNavigate={() => {}}
    />,
  );
  expect(words(markup)).not.toContain('Preview');
  expect(words(markup)).toContain('Graduate to Built App');
});

function nodes(node: FakeNode): FakeNode[] {
  return [node, ...node.childNodes.flatMap(nodes)];
}

test('member tabs read real grants, skip Internal handoff and preserve the preview while inspecting code', async () => {
  const dom = installDomShim();
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const original = globalThis.fetch;
  const calls: string[] = [];
  let uploaded: unknown;
  globalThis.fetch = (async (path: string, init?: RequestInit) => {
    calls.push(path);
    if (path.endsWith('/grants'))
      return Response.json({
        owner: SITE_VIEW.owner,
        visibility: 'household',
        items: [
          {
            subject: 'guest@example.org',
            role: 'viewer',
            grantedBy: SITE_VIEW.owner,
          },
        ],
      });
    if (path.endsWith('/handoff'))
      return Response.json({ url: 'https://acme.sites.example/_kthx/handoff' });
    if (path.endsWith('/files') && init?.method === 'PUT') {
      uploaded = JSON.parse(String(init.body));
      return Response.json({});
    }
    if (path.endsWith('/files'))
      return Response.json({
        canWrite: true,
        files: [
          { path: 'index.html', size: 4, content: 'demo', encoding: 'utf8' },
          ...(uploaded
            ? [
                {
                  path: 'asset.bin',
                  size: 3,
                  content: 'AP9/',
                  encoding: 'base64',
                },
              ]
            : []),
        ],
      });
    return new Response(null, { status: 403 });
  }) as typeof fetch;
  const tabs = () =>
    nodes(host).filter((n) => n.getAttribute('role') === 'tab');
  const frame = () => nodes(host).find((n) => n.tagName === 'IFRAME');
  async function select(label: string) {
    const tab = tabs().find((n) => n.textContent === label)!;
    const key = Object.keys(tab).find((k) => k.startsWith('__reactProps$'))!;
    await act(async () => {
      Reflect.get(tab, key).onKeyDown({
        key: 'Enter',
        target: tab,
        currentTarget: tab,
      });
    });
    expect(tab.getAttribute('aria-selected')).toBe('true');
  }
  try {
    await act(async () =>
      root.render(
        <SiteDetail
          site={SITE_VIEW}
          principal={{ id: 'ada' }}
          isAdmin={false}
          onNavigate={() => {}}
        />,
      ),
    );
    expect(tabs().map((n) => n.textContent)).toEqual([
      'Overview',
      'Preview',
      'Code',
      'Database',
      'Uploads',
      'Access',
    ]);
    expect(host.textContent).toContain('Ask Crew');
    expect(host.textContent).not.toContain('Graduate to Built App');
    await select('Access');
    expect(host.textContent).toContain('guest@example.org');
    expect(host.textContent).not.toContain('Grant access');
    expect(host.textContent).not.toContain('Revoke');
    expect(frame()).toBeUndefined();
    expect(calls).toEqual(['/api/kthx-sites/acme/grants']);
    await select('Preview');
    const live = frame();
    expect(live?.getAttribute('src')).toContain(
      'https://acme.internal.sites.example/?_preview=',
    );
    expect(live?.getAttribute('sandbox')).toBe(ARTIFACT_IFRAME_SANDBOX);
    await select('Code');
    expect(host.textContent).toContain('index.html');
    expect(live?.parentNode?.hasAttribute('hidden')).toBe(true);
    await select('Preview');
    expect(frame()).toBe(live);
    expect(calls).toEqual([
      '/api/kthx-sites/acme/grants',
      '/api/kthx-sites/acme/files',
    ]);

    await select('Code');
    expect(host.textContent).toContain('Upload file');
    const picker = nodes(host).find((n) => n.tagName === 'INPUT')!;
    const props = Object.keys(picker).find((k) =>
      k.startsWith('__reactProps$'),
    )!;
    const asset = new File([new Uint8Array([0, 255, 127])], 'asset.bin');
    await act(async () => {
      Reflect.get(picker, props).onChange({
        currentTarget: { files: [asset], value: 'asset.bin' },
      });
    });
    expect(uploaded).toEqual({
      files: [{ path: 'asset.bin', content: 'AP9/', encoding: 'base64' }],
    });
    const selected = nodes(host).find(
      (n) => n.textContent === 'asset.bin' && n.tagName === 'BUTTON',
    );
    expect(selected?.getAttribute('aria-pressed')).toBe('true');
    expect(host.textContent).toContain('index.html');
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = original;
    dom.restore();
  }
});
