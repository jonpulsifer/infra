import { expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { Screen } from '../../src/web/app.tsx';
import { askMateHref } from '../../src/web/views/mate/lib/links.ts';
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
