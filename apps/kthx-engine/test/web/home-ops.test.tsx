import { expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { Screen } from '../../src/web/app.tsx';
import { askMateHref } from '../../src/web/views/mate/lib/links.ts';
import { ClusterReadings } from '../../src/web/views/operations/cluster-usage.tsx';
import { Overview } from '../../src/web/views/operations/overview.tsx';
import { type FakeNode, installDomShim } from '../harness/dom.ts';

test('Overview renders the pinned widget, recent automation and role-specific actions', () => {
  for (const isAdmin of [true, false]) {
    const markup = renderToStaticMarkup(
      <Overview
        apps={[]}
        deploys={[]}
        builds={[]}
        targets={[]}
        isAdmin={isAdmin}
        onNavigate={() => {}}
        pinnedArtifacts={[
          {
            site: 'house-board',
            threadId: 'board',
            url: 'https://board.example.test',
            visibility: 'public',
            title: 'Live household board',
            pinnedTitle: null,
            version: 2,
            pinnedToOps: true,
          },
        ]}
        opsThreads={[
          {
            id: 'check',
            title: 'Daily check',
            profile: 'investigator',
            automationId: 'backup-summary',
            state: 'idle',
            summary: 'One backup needs attention.',
            updatedAt: '2026-01-01T12:00:00Z',
          },
        ]}
      />,
    );
    expect(markup).toContain('Live household board');
    expect(markup).toContain('sandbox=');
    expect(markup).toContain('One backup needs attention.');
    expect(markup.includes('Create App')).toBe(isAdmin);
    expect(markup.includes('>Automations</button>')).toBe(isAdmin);
  }
});

function findTag(node: FakeNode, tag: string): FakeNode | undefined {
  if (node.tagName === tag) return node;
  for (const child of node.childNodes) {
    const found = findTag(child, tag);
    if (found) return found;
  }
}

test('an Ask Crew link seeds a new member thread with the resource context', async () => {
  const dom = installDomShim();
  const original = globalThis.fetch;
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const posts: unknown[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    if (url.endsWith('/me'))
      return Response.json({
        person: {
          id: 'resident',
          name: 'Resident',
          profile: 'builder',
          voice: false,
        },
        profiles: ['builder', 'investigator'],
      });
    if (url.endsWith('/threads') && init.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      return Response.json({
        thread: {
          id: 'context-thread',
          title: 'Check',
          state: 'idle',
          updatedAt: new Date().toISOString(),
          profile: 'investigator',
        },
      });
    }
    return Response.json({ threads: [] });
  }) as typeof fetch;
  try {
    const path = askMateHref('Inspect quick site', {
      context: 'Example & family',
      profile: 'operator',
      space: 'ops',
    });
    await act(async () =>
      root.render(
        <Screen
          principal={{
            id: 'resident',
            displayName: 'Resident',
            role: 'member',
          }}
          path={path}
          onNavigate={() => {}}
        />,
      ),
    );
    const form = findTag(host, 'FORM');
    expect(form).toBeDefined();
    expect(posts).toHaveLength(0);
    const props = Object.keys(form!).find((k) =>
      k.startsWith('__reactProps$'),
    )!;
    const handler = (
      form as unknown as Record<
        string,
        { onSubmit(event: { preventDefault(): void }): void }
      >
    )[props]!;
    await act(async () => handler.onSubmit({ preventDefault() {} }));
    expect(posts).toMatchObject([
      {
        text: 'Inspect quick site\n\nExample & family',
        profile: 'investigator',
        spaceId: 'ops',
      },
    ]);
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = original;
    dom.restore();
  }
});

test('a faulty live release is not counted as healthy or linked, and sorts ahead of healthy apps', () => {
  const app = {
    name: 'healthy-app',
    id: 'one',
    phase: 'LIVE',
    kind: 'service',
    source: 'archive',
    artifact: '',
    url: 'one.example.test',
    urlLive: true,
    vessel: 'rack',
    target: 'kubernetes',
    deployId: 1,
  } as const;
  const markup = renderToStaticMarkup(
    <Overview
      apps={[
        app,
        {
          ...app,
          id: 'two',
          name: 'faulty-app',
          faulty: true,
          url: 'two.example.test',
        },
      ]}
      targets={[]}
      builds={[]}
      deploys={[]}
      onNavigate={() => {}}
    />,
  );
  expect(markup).toContain('1 of 2 apps live.');
  expect(markup.indexOf('faulty-app')).toBeLessThan(
    markup.indexOf('healthy-app'),
  );
  expect(markup).toContain('Faulty');
  expect(markup).not.toContain('two.example.test');
  expect(markup).toContain('https://one.example.test');
  expect(markup).not.toContain('No pinned widgets');
  expect(markup).not.toContain('No active conversations');
});

test('aggregate gauges weight capacity and identify missing samples rather than counting them as idle', () => {
  const gib = 1024 ** 3;
  const base = {
    name: 'one',
    ready: true,
    capacity: { cpu: 2, memory: 4 * gib },
    usage: { cpu: 1, memory: gib },
    sampledAt: '2026-01-01T12:00:00Z',
  };
  const missing = {
    ...base,
    name: 'three',
    ready: false,
    usage: null,
    sampledAt: null,
  };
  const markup = renderToStaticMarkup(
    <ClusterReadings
      nodes={[
        base,
        { ...base, name: 'two', capacity: { cpu: 6, memory: 12 * gib } },
        missing,
      ]}
    />,
  );
  expect(markup).toContain('2/3 nodes ready');
  expect(markup).toContain('Usage covers 2 of 3 nodes.');
  expect(markup).toContain('aria-valuenow="25"');
  expect(markup).toContain('aria-valuenow="13"');
  expect(markup).toContain('2.0 / 8 cores');
  expect(markup).toContain('2.0 / 16 GiB');
  const unavailable = renderToStaticMarkup(
    <ClusterReadings nodes={[missing]} />,
  );
  expect(unavailable).toContain('No recent CPU or memory samples.');
  expect(unavailable).not.toContain('progressbar');
});

test('only admin overview polls connected clusters and isolates a failed read', async () => {
  const requests: string[] = [];
  const dom = installDomShim({
    fetch: async (url: string, init?: RequestInit) => {
      if (!url.endsWith('getClusterUsage')) return Response.json({});
      const id = JSON.parse(String(init?.body)).targetId;
      requests.push(id);
      if (id === 'offline') throw new Error('timeout');
      return Response.json({
        ok: true,
        value: {
          nodes: [
            {
              name: 'machine',
              ready: true,
              capacity: null,
              usage: null,
              sampledAt: null,
            },
          ],
        },
      });
    },
  });
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const target = {
    id: 'online',
    vessel: 'east',
    adapter: 'kubernetes',
    rank: 1,
    health: 'healthy',
    prerequisites: [],
    kinds: [],
    canonical: null,
    status: 'connected',
    configured: true,
    inspectedAt: null,
    connectionDivergence: [],
    edit: null,
    vesselRoles: [],
  } as const;
  const view = (isAdmin: boolean) => (
    <Overview
      apps={[]}
      deploys={[]}
      builds={[]}
      targets={[
        target,
        { ...target, id: 'offline', vessel: 'west' },
        { ...target, id: 'detached', status: 'disconnected' },
      ]}
      isAdmin={isAdmin}
      pinnedArtifacts={[]}
      opsThreads={[]}
      onNavigate={() => {}}
    />
  );
  try {
    await act(async () => root.render(view(false)));
    expect(requests).toEqual([]);
    expect(host.textContent).not.toContain('Investigate in Crew');
    await act(async () => root.render(view(true)));
    expect(requests).toEqual(['online', 'offline']);
    expect(host.textContent).toContain('1/1 nodes ready');
    expect(host.textContent).toContain('Node data unavailable.');
    expect(host.textContent).toContain('2/3 healthy');
    expect(host.textContent).toContain('Disconnected');
  } finally {
    await act(async () => root.unmount());
    dom.restore();
  }
});
