import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { MateScreen } from '../../src/web/views/mate/index.tsx';
import { parseEvent } from '../../src/web/views/mate/lib/events.ts';
import type { Artifact, Me } from '../../src/web/views/mate/lib/types.ts';
import { MessageList } from '../../src/web/views/mate/messages.tsx';
import {
  ARTIFACT_IFRAME_ALLOW,
  ARTIFACT_IFRAME_SANDBOX,
  ArtifactWorkbench,
  directPreviewUrl,
} from '../../src/web/views/mate/workbench.tsx';
import { type DomShim, type FakeNode, installDomShim } from '../harness/dom.ts';

const ME: Me = {
  person: {
    id: 'alice',
    name: 'Alice',
    profile: 'builder',
    voice: false,
    admin: false,
  },
  profiles: ['builder', 'default'],
  models: [],
};

const ARTIFACT_V1: Artifact = {
  site: 'chores',
  url: 'https://chores.kthx.dev',
  title: 'Chore Board',
  visibility: 'unlisted',
  version: 1,
  pinnedToOps: false,
  pinnedTitle: null,
};

function findNodes(
  root: FakeNode,
  pred: (node: FakeNode) => boolean,
  out: FakeNode[] = [],
): FakeNode[] {
  if (pred(root)) out.push(root);
  for (const child of root.childNodes) findNodes(child, pred, out);
  return out;
}

function reactProps(node: FakeNode): Record<string, unknown> {
  const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'));
  return key
    ? ((node as unknown as Record<string, Record<string, unknown>>)[key] ?? {})
    : {};
}

describe('artifact workbench contracts and inline cards', () => {
  test('sandbox attributes allow interactive scripts without top navigation', () => {
    const tokens = ARTIFACT_IFRAME_SANDBOX.split(/\s+/);
    expect(tokens).toContain('allow-scripts');
    expect(tokens).toContain('allow-same-origin');
    expect(tokens).not.toContain('allow-top-navigation');
    expect(ARTIFACT_IFRAME_ALLOW).toBe('clipboard-write');
    expect(directPreviewUrl('https://chores.kthx.dev', 3, 2)).toBe(
      'https://chores.kthx.dev/?_preview=3&_r=2',
    );
  });

  test('parses artifact SSE events including version and deleted flags', () => {
    expect(
      parseEvent(
        'artifact',
        JSON.stringify({
          site: 'chores',
          url: 'https://chores.kthx.dev',
          title: 'Chore Board',
          visibility: 'household',
          version: 4,
          pinnedToOps: true,
          pinnedTitle: 'Chores',
          filesChanged: ['index.html'],
        }),
      ),
    ).toEqual({
      type: 'artifact',
      artifact: {
        site: 'chores',
        url: 'https://chores.kthx.dev',
        title: 'Chore Board',
        visibility: 'household',
        version: 4,
        pinnedToOps: true,
        pinnedTitle: 'Chores',
        filesChanged: ['index.html'],
      },
    });
  });

  test('renders inline artifact cards inside assistant turns', () => {
    const markup = renderToStaticMarkup(
      <MessageList
        threadId={null}
        emptyLabel="Mate"
        artifacts={[ARTIFACT_V1]}
        onOpenArtifact={() => undefined}
        view={{
          messages: [
            {
              id: 'm1',
              role: 'assistant',
              author: 'mate',
              text: 'Live at https://chores.kthx.dev',
              tools: [],
              steps: [],
              outcome: 'done',
              createdAt: '2026-12-08T00:00:00Z',
            },
          ],
          turn: null,
          awaiting: false,
          notice: null,
          stale: false,
        }}
      />,
    );
    expect(markup).toContain('Chore Board');
    expect(markup).toContain('>v1<');
    expect(markup).toContain('Open in Workbench');
  });
});

describe('ArtifactWorkbench and live SSE integration', () => {
  let dom: DomShim;
  const origFetch = globalThis.fetch;
  const origEventSource = globalThis.EventSource;
  const msgListeners = new Set<(event: MessageEvent) => void>();

  beforeAll(() => {
    dom = installDomShim({
      addEventListener: (type: string, fn: (event: MessageEvent) => void) => {
        if (type === 'message') msgListeners.add(fn);
      },
      removeEventListener: (
        type: string,
        fn: (event: MessageEvent) => void,
      ) => {
        if (type === 'message') msgListeners.delete(fn);
      },
    });
  });

  afterAll(() => {
    globalThis.fetch = origFetch;
    globalThis.EventSource = origEventSource;
    dom.restore();
  });

  test('keeps workbench collapsed until opened and bumps preview version when artifact SSE arrives', async () => {
    const sources: { emit: (type: string, data: unknown) => void }[] = [];

    class FakeEventSource {
      private listeners = new Map<string, ((event: unknown) => void)[]>();
      constructor(public url: string) {
        sources.push({
          emit: (type, data) => {
            const payload = { data: JSON.stringify(data) };
            for (const fn of this.listeners.get(type) ?? []) fn(payload);
          },
        });
        queueMicrotask(() => {
          for (const fn of this.listeners.get('open') ?? []) fn({});
        });
      }
      addEventListener(type: string, fn: (event: unknown) => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      close() {}
    }

    globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/mate/me') return Response.json(ME);
      if (url === '/api/mate/threads') {
        return Response.json({
          threads: [
            {
              id: 't1',
              title: 'Build app',
              pullLinks: ['https://github.com/example/demo/pull/3'],
              pullDiffs: {
                'https://github.com/example/demo/pull/3': {
                  files: 2,
                  additions: 14,
                  deletions: 0,
                },
              },
              profile: 'builder',
              state: 'idle',
              updatedAt: '2026-12-08T00:00:00Z',
            },
          ],
        });
      }
      if (url === '/api/mate/threads/t1/artifacts') {
        return Response.json({ artifacts: [] });
      }
      if (url.startsWith('/api/mate/threads/t1/messages')) {
        return Response.json({ messages: [], hasEarlier: false });
      }
      return Response.json({});
    }) as typeof fetch;

    const host = dom.document.createElement('div');
    const root = createRoot(host as unknown as Element);

    await act(async () => {
      root.render(
        <MateScreen
          principal={{ id: 'alice', displayName: 'Alice', role: 'member' }}
          threadId="t1"
          onNavigate={() => undefined}
        />,
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(findNodes(host, (n) => n.tagName === 'IFRAME')).toHaveLength(0);

    await act(async () => {
      sources[0]?.emit('artifact', {
        site: 'chores',
        url: 'https://chores.kthx.dev',
        title: 'Chore Board',
        visibility: 'unlisted',
        version: 1,
        pinnedToOps: false,
      });
    });

    expect(findNodes(host, (n) => n.tagName === 'IFRAME')).toHaveLength(0);
    const toggle = findNodes(
      host,
      (n) =>
        n.tagName === 'BUTTON' &&
        n.getAttribute('aria-expanded') === 'false' &&
        n.textContent.includes('Workbench'),
    )[0];
    expect(toggle).toBeDefined();
    await act(async () => (reactProps(toggle!).onClick as () => void)());
    const iframe1 = findNodes(host, (n) => n.tagName === 'IFRAME')[0];
    expect(host.textContent).toContain('2 files');
    expect(host.textContent).toContain('+14');
    expect(host.textContent).toContain('−0');
    expect(iframe1).toBeDefined();
    expect(iframe1?.getAttribute('src')).toContain('?_preview=1');
    expect(iframe1?.getAttribute('sandbox')).toBe(ARTIFACT_IFRAME_SANDBOX);
    expect(iframe1?.getAttribute('sandbox')).not.toContain(
      'allow-top-navigation',
    );

    await act(async () => {
      sources[0]?.emit('artifact', {
        site: 'chores',
        url: 'https://chores.kthx.dev',
        title: 'Chore Board',
        visibility: 'unlisted',
        version: 2,
        pinnedToOps: false,
      });
    });

    const iframe2 = findNodes(host, (n) => n.tagName === 'IFRAME')[0];
    expect(iframe2?.getAttribute('src')).toContain('?_preview=2');

    await act(async () => root.unmount());
  });

  test('supports visibility patching, Pin to Home Ops, Inspector tabs, and Send error to Mate', async () => {
    const patches: unknown[] = [];
    const sentPrompts: string[] = [];

    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (
        url === '/api/mate/threads/t1/artifacts/chores' &&
        init?.method === 'PATCH'
      ) {
        const body = JSON.parse(String(init.body));
        patches.push(body);
        return Response.json({ artifact: { ...ARTIFACT_V1, ...body } });
      }
      if (url === '/api/kthx-sites/chores/files') {
        return Response.json({
          name: 'chores',
          visibility: 'unlisted',
          generation: '1',
          files: [
            {
              path: 'index.html',
              content: '<h1>Chore Tracker</h1>',
              encoding: 'utf8',
              size: 22,
              contentType: 'text/html',
            },
          ],
        });
      }
      if (url === '/api/kthx-sites/chores/db/query') {
        const body = JSON.parse(String(init?.body ?? '{}'));
        if (!body.collection) {
          return Response.json({ collections: ['tasks'] });
        }
        return Response.json({ items: [{ id: '1', title: 'Dishes' }] });
      }
      if (url === '/api/kthx-sites/chores/uploads') {
        return Response.json({
          items: [
            {
              path: 'photo.png',
              url: 'https://chores.kthx.dev/files/photo.png',
              size: 2048,
              type: 'image/png',
              updated_at: '2026-12-08T00:00:00Z',
            },
          ],
        });
      }
      return Response.json({});
    }) as typeof fetch;

    const host = dom.document.createElement('div');
    const root = createRoot(host as unknown as Element);

    await act(async () => {
      root.render(
        <ArtifactWorkbench
          artifacts={[ARTIFACT_V1]}
          selectedSite="chores"
          onSelectSite={() => undefined}
          threadId="t1"
          me={ME}
          onUpdateArtifact={() => undefined}
          onDeleteArtifact={() => undefined}
          onSendPrompt={(prompt) => sentPrompts.push(prompt)}
          onClose={() => undefined}
        />,
      );
    });

    const visibilityTrigger = findNodes(
      host,
      (n) => n.getAttribute('aria-label') === 'Artifact visibility',
    )[0];
    expect(visibilityTrigger?.textContent).toContain('Public link (Unlisted)');

    await act(async () => {
      (
        reactProps(visibilityTrigger!).onKeyDown as
          | ((ev: {
              key: string;
              defaultPrevented: boolean;
              preventDefault(): void;
              stopPropagation(): void;
            }) => void)
          | undefined
      )?.({
        key: 'Enter',
        defaultPrevented: false,
        preventDefault() {},
        stopPropagation() {},
      });
    });

    const menuItems = findNodes(
      dom.document.body,
      (n) => n.getAttribute('role') === 'menuitem',
    );
    expect(menuItems.map((item) => item.textContent.trim())).toEqual([
      'Household',
      'Public link (Unlisted)',
      'Public (Listed on kthx.dev)',
    ]);

    const publicItem = menuItems.find((item) =>
      item.textContent.includes('Public (Listed on kthx.dev)'),
    );
    await act(async () => {
      (
        reactProps(publicItem!).onClick as
          | ((ev: {
              defaultPrevented: boolean;
              preventDefault(): void;
              currentTarget: FakeNode;
            }) => void)
          | undefined
      )?.({
        defaultPrevented: false,
        preventDefault() {},
        currentTarget: publicItem!,
      });
    });
    expect(patches[0]).toEqual({ visibility: 'public' });

    const pinBtn = findNodes(
      host,
      (n) =>
        n.tagName === 'BUTTON' && n.textContent.includes('Pin to Home Ops'),
    )[0];
    await act(async () => (reactProps(pinBtn!).onClick as () => void)?.());
    expect(patches[1]).toMatchObject({ pinnedToOps: true });

    const inspectorTab = findNodes(
      host,
      (n) =>
        n.getAttribute('role') === 'tab' && n.textContent.includes('Inspector'),
    )[0];
    await act(async () =>
      (reactProps(inspectorTab!).onClick as () => void)?.(),
    );
    await act(async () => new Promise((r) => setTimeout(r, 20)));
    expect(host.textContent).toContain('index.html');
    expect(host.textContent).toContain('<h1>Chore Tracker</h1>');

    const dbTab = findNodes(
      host,
      (n) =>
        n.getAttribute('role') === 'tab' && n.textContent.includes('Database'),
    )[0];
    await act(async () => (reactProps(dbTab!).onClick as () => void)?.());
    await act(async () => new Promise((r) => setTimeout(r, 20)));
    expect(host.textContent).toContain('tasks');
    expect(host.textContent).toContain('Dishes');

    const uploadsTab = findNodes(
      host,
      (n) =>
        n.getAttribute('role') === 'tab' &&
        n.textContent.includes('Files store'),
    )[0];
    await act(async () => (reactProps(uploadsTab!).onClick as () => void)?.());
    await act(async () => new Promise((r) => setTimeout(r, 20)));
    expect(host.textContent).toContain('/files/photo.png');

    await act(async () => {
      for (const listener of msgListeners) {
        listener(
          new MessageEvent('message', {
            origin: 'https://chores.kthx.dev',
            data: {
              type: 'kthx:error',
              site: 'chores',
              message: 'TypeError: boom',
            },
          }),
        );
      }
    });
    const consoleTab = findNodes(
      host,
      (n) =>
        n.getAttribute('role') === 'tab' && n.textContent.includes('Console'),
    )[0];
    await act(async () => (reactProps(consoleTab!).onClick as () => void)?.());
    expect(host.textContent).toContain('TypeError: boom');

    const sendErrBtn = findNodes(
      host,
      (n) =>
        n.tagName === 'BUTTON' && n.textContent.includes('Send error to Mate'),
    )[0];
    await act(async () => (reactProps(sendErrBtn!).onClick as () => void)?.());
    expect(sentPrompts[0]).toContain('TypeError: boom');

    await act(async () => root.unmount());
  });

  test('mints handoff URLs for authenticated non-household sites and refreshes on kthx:auth-expired', async () => {
    const handoffCalls: string[] = [];
    let handoffCount = 0;

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/kthx-sites/chores/handoff') {
        handoffCount += 1;
        handoffCalls.push(url);
        return Response.json({
          token: `tok-${handoffCount}`,
          url: `https://chores.kthx.dev/_kthx/handoff?token=tok-${handoffCount}`,
        });
      }
      return Response.json({});
    }) as typeof fetch;

    const host = dom.document.createElement('div');
    const root = createRoot(host as unknown as Element);

    await act(async () => {
      root.render(
        <ArtifactWorkbench
          artifacts={[ARTIFACT_V1]}
          selectedSite="chores"
          onSelectSite={() => undefined}
          threadId="t1"
          me={ME}
          onUpdateArtifact={() => undefined}
          onDeleteArtifact={() => undefined}
          onSendPrompt={() => undefined}
          onClose={() => undefined}
        />,
      );
    });
    await act(async () => new Promise((r) => setTimeout(r, 20)));

    expect(handoffCalls).toHaveLength(1);
    const frame1 = findNodes(host, (n) => n.tagName === 'IFRAME')[0];
    expect(frame1?.getAttribute('src')).toContain('token=tok-1');

    await act(async () => {
      for (const listener of msgListeners) {
        listener(
          new MessageEvent('message', {
            origin: 'https://chores.kthx.dev',
            data: { type: 'kthx:auth-expired', site: 'chores' },
          }),
        );
      }
    });
    await act(async () => new Promise((r) => setTimeout(r, 20)));

    expect(handoffCalls).toHaveLength(2);
    const frame2 = findNodes(host, (n) => n.tagName === 'IFRAME')[0];
    expect(frame2?.getAttribute('src')).toContain('token=tok-2');

    await act(async () => root.unmount());
  });
});
