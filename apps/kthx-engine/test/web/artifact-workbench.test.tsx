import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { MateScreen } from '../../src/web/views/mate/index.tsx';
import {
  asMessage,
  emptyView,
  parseEvent,
  reduce,
} from '../../src/web/views/mate/lib/events.ts';
import type {
  Artifact,
  ContextInspector,
  Me,
  Message,
} from '../../src/web/views/mate/lib/types.ts';
import {
  ArtifactGlyph,
  MessageList,
} from '../../src/web/views/mate/messages.tsx';
import { SessionContext } from '../../src/web/views/mate/session-context.tsx';
import { SessionTimeline } from '../../src/web/views/mate/session-timeline.tsx';
import { WhatsActive } from '../../src/web/views/mate/whats-active.tsx';
import {
  ARTIFACT_IFRAME_ALLOW,
  ARTIFACT_IFRAME_SANDBOX,
  ArtifactWorkbench,
  directPreviewUrl,
  type WorkbenchTab,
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

function workbenchTabs(host: FakeNode): FakeNode[] {
  const list = findNodes(
    host,
    (node) => node.getAttribute('aria-label') === 'Workbench views',
  )[0]!;
  return findNodes(list, (node) => node.getAttribute('role') === 'tab');
}

async function selectTab(host: FakeNode, label: string) {
  const target = workbenchTabs(host).find((tab) => tab.textContent === label)!;
  expect(target).toBeDefined();
  await act(async () => {
    (reactProps(target).onKeyDown as (event: unknown) => void)({
      key: 'Enter',
      target,
      currentTarget: target,
    });
  });
  expect(target.getAttribute('aria-selected')).toBe('true');
}

function TestWorkbench({
  onSendPrompt,
}: {
  onSendPrompt: (text: string) => void;
}) {
  const [tab, setTab] = useState<WorkbenchTab>('preview');
  return (
    <ArtifactWorkbench
      artifacts={[ARTIFACT_V1]}
      selectedSite="chores"
      onSelectSite={() => undefined}
      tab={tab}
      onSelectTab={setTab}
      context={null}
      timeline={null}
      threadId="t1"
      me={ME}
      onUpdateArtifact={() => undefined}
      onDeleteArtifact={() => undefined}
      onSendPrompt={onSendPrompt}
      onClose={() => undefined}
    />
  );
}

describe('artifact workbench contracts and glyph', () => {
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

  test('shows one glyph instead of repeated artifact cards', () => {
    const markup = renderToStaticMarkup(
      <>
        <ArtifactGlyph
          artifacts={[ARTIFACT_V1]}
          writing={false}
          onOpen={() => undefined}
        />
        <MessageList
          threadId={null}
          emptyLabel="Crew"
          artifacts={[ARTIFACT_V1]}
          view={{
            messages: [
              {
                id: 'm1',
                role: 'assistant',
                author: 'mate',
                text: 'Live at https://chores.kthx.dev and https://chores.kthx.dev/settings',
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
        />
      </>,
    );
    expect(markup.match(/aria-label="Sites"/g)).toHaveLength(1);
    expect(markup).toContain(`title="Sites"`);
    expect(markup).not.toContain('Open in Workbench');
  });
});

const request: Message = {
  id: 'ask',
  text: 'Start here',
  author: 'alice',
  role: 'user',
  createdAt: '2026-12-08T00:00:00Z',
  tools: [],
  steps: [],
  outcome: null,
};
const reply: Message = {
  ...request,
  id: 'answer',
  role: 'assistant',
  text: 'Checking',
  outcome: 'failed',
  tools: [
    { id: 'sandbox', title: 'Provision', state: 'complete' },
    { id: 't', title: '$ bun test', state: 'error', failure: 'failed' },
  ],
};
async function click(host: FakeNode, match: (n: FakeNode) => boolean) {
  const button = findNodes(host, (n) => n.tagName === 'BUTTON' && match(n))[0];
  expect(button).toBeDefined();
  await act(async () => (reactProps(button!).onClick as () => void)());
}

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

  const inspector: ContextInspector = {
    tiers: [1, 5],
    skills: 8,
    repositoryInstructions: 2,
    repositorySkills: 1,
    agentMemory: false,
    sharedMemory: true,
    customPersona: false,
    agentInstructions: true,
    tools: 0,
    shell: false,
    delegation: true,
  };
  const contextTool = (summary: unknown) => ({
    id: 'context',
    title: 'Context',
    state: 'complete',
    context: { used: 100, limit: 1000, inspector: summary },
  });

  test('parses only complete, bounded inspector summaries, preserving legacy usage', () => {
    const parse = (summary: unknown) => {
      const event = parseEvent('tool', JSON.stringify(contextTool(summary)));
      return event?.type === 'tool' ? event.tool.context : undefined;
    };
    expect(parse(inspector)?.inspector).toEqual(inspector);
    for (const invalid of [
      undefined,
      null,
      [],
      {},
      { ...inspector, tiers: [0, 6] },
      { ...inspector, tiers: ['1'] },
      { ...inspector, tiers: [1.5] },
      { ...inspector, tiers: [1, 1] },
      { ...inspector, skills: Number.MAX_SAFE_INTEGER + 1 },
      { ...inspector, repositoryInstructions: -1 },
      { ...inspector, repositorySkills: 1.5 },
      { ...inspector, tools: '0' },
      { ...inspector, shell: 0 },
      { ...inspector, teamMemory: 'private' },
      { ...inspector, sharedMemory: undefined },
      { ...inspector, presence: 'private-person' },
    ]) {
      expect(parse(invalid)).toEqual({ used: 100, limit: 1000 });
    }
  });

  test('private snapshot details stay collapsed, bounded and out of serialized messages', () => {
    const render = (outsideBaseList: string[], ownerId = 'me') => {
      const message = asMessage({
        ...reply,
        tools: [
          {
            ...contextTool(inspector),
            snapshotDetails: { memory: 'included', outsideBaseList },
          },
        ],
      })!;
      expect(JSON.stringify(message)).not.toContain('snapshotDetails');
      return renderToStaticMarkup(
        <WhatsActive
          me={{
            person: { id: 'me', name: 'Me', voice: false, profile: 'p' },
            profiles: ['p'],
          }}
          thread={{
            id: 't',
            profile: 'p',
            title: 'Chat',
            updatedAt: '',
            state: 'idle',
            role: 'owner',
            visibility: 'private',
            ownerId,
          }}
          view={{ ...emptyView(), messages: [message] }}
        />,
      );
    };
    const html = render(['bash']);
    expect(html).toContain('Private memory: included');
    expect(html).toContain('bash · Not on');
    expect(html).not.toContain(' open=');
    for (const denied of [
      render(['hidden']),
      render(['bash', 'bash']),
      render(['bash'], 'other'),
    ]) {
      expect(denied).toContain('Private memory: unknown');
      expect(denied).not.toContain('Not on');
    }
  });
  test('Inspector separates session access from last-call memory and tools without exposing content', () => {
    const stored = asMessage({
      ...reply,
      text: 'private text',
      tools: [
        contextTool({
          ...inspector,
          teamMemory: true,
          sharedMemory: false,
          tools: 3,
        }),
      ],
    })!;
    const view = { ...emptyView(), messages: [stored] };
    const render = (profile: string, current = view) =>
      renderToStaticMarkup(
        <WhatsActive
          me={{
            person: { id: 'me', profile: 'personal', name: 'Me', voice: false },
            profiles: ['personal', 'team', 'agent'],
            personalProfile: { id: 'personal', personalChat: true },
            teamTargets: {
              team: { coordinator: 'Lead', description: 'private description' },
            },
          }}
          thread={{
            id: 't',
            title: 'private title',
            updatedAt: '',
            state: 'idle',
            profile,
            canDrive: false,
            canReply: false,
            canStop: true,
            source: 'slack',
          }}
          view={current}
        />,
      );
    const html = render('team');
    expect(html).toMatch(/^<details class=/);
    for (const label of [
      'What’s active',
      'Team · team',
      'Coordinator: Lead',
      '<dd>Stop</dd>',
      'Replies and steering',
      'Last reply',
      '<dd>Team</dd>',
      '3 offered',
      'Shell no',
      'Delegation yes',
    ])
      expect(html).toContain(label);
    expect(html).not.toContain('private');
    expect(render('personal')).toContain('Personal chat');
    expect(render('agent')).toContain('Named agent');
    expect(render('missing')).toContain('Unknown');
    const live = render('team', reduce(view, { type: 'working' }));
    expect(live).not.toContain('3 offered');
    expect(live).toContain('No model snapshot');
  });
  test('shows the last root input in Workbench and in turn context details', () => {
    const stored = asMessage({ ...reply, tools: [contextTool(inspector)] })!;
    const view = { ...emptyView(), messages: [stored] };
    const render = (current = view, inspect = false) =>
      renderToStaticMarkup(
        <SessionContext
          target={inspect ? { section: 'turn' } : undefined}
          thread={{
            id: 'demo',
            title: 'Test',
            profile: 'operator',
            updatedAt: stored.createdAt,
            state: 'idle',
          }}
          view={current}
          artifacts={[]}
          onPreview={() => {}}
          onJump={() => {}}
        />,
      );
    expect(render()).toContain('Context Inspector');
    expect(render()).toContain('Indexed skills');
    expect(render(reduce(view, { type: 'working' }))).not.toContain(
      'Context Inspector',
    );
    expect(
      render({
        ...view,
        messages: [stored, asMessage({ ...reply, id: 'next', tools: [] })!],
      }),
    ).not.toContain('Context Inspector');
    expect(render()).toContain('do not indicate credential grants');
    expect(render()).toContain('Guardrails, Agent &amp; Session');
    const live = (summary: unknown) =>
      reduce(view, parseEvent('tool', JSON.stringify(contextTool(summary)))!);
    expect(render(live({ ...inspector, tiers: [3] }))).toContain(
      'Repository Map',
    );
    expect(
      render(live({ ...inspector, presence: 'private-person' })),
    ).not.toContain('Context Inspector');
    expect(
      render({
        ...view,
        messages: [asMessage({ ...reply, tools: [contextTool(undefined)] })!],
      }),
    ).not.toContain('Context Inspector');

    expect(render(view, true)).toContain('Tools offered');
    for (const summary of [null, undefined]) {
      const details = render(live(summary), true);
      expect(details).not.toContain('Tools offered');
      expect(details).toContain('100 / 1,000 tokens');
    }
  });

  test('renders linked Markdown, one reference per URL and only live HTTPS metrics', async () => {
    const url = 'https://github.com/example/demo/pull/3';
    const metrics = 'https://grafana.example/d/worker';
    const host = dom.document.createElement('div');
    const root = createRoot(host as unknown as Element);
    const jumps: string[] = [];
    const view = emptyView();
    view.messages = [
      {
        ...request,
        id: 'old',
        text: 'https://chores.kthx.dev/ https://docs.kthx.dev/',
      },
      { ...request, text: 'Build it.' },
      {
        ...reply,
        text: `[PR #3](${url}) uses \`main\`.`,
      },
      { ...request, id: 'note', kind: 'note', text: 'https://docs.kthx.dev/' },
    ];
    const render = (workerMetricsUrl: string) =>
      root.render(
        <SessionContext
          thread={{
            id: 'demo',
            title: 'Test',
            profile: 'operator',
            updatedAt: request.createdAt,
            state: 'idle',
            sandbox: 'crew-demo',
            workerMetricsUrl,
            pullLinks: [url, 'javascript:alert(1)'],
            pullStates: { [url]: 'merged' },
          }}
          view={view}
          artifacts={[ARTIFACT_V1]}
          onPreview={(site) => jumps.push(site)}
          onJump={(id) => jumps.push(id)}
        />,
      );
    await act(async () => render('http://insecure.example'));
    const links = () =>
      findNodes(host, (n) => n.tagName === 'A').map((n) =>
        n.getAttribute('href'),
      );
    expect(links().sort()).toEqual([url, url, 'https://docs.kthx.dev/'].sort());
    expect(host.textContent).not.toContain('[PR #3]');
    expect(host.textContent).toContain('Build it.');
    expect(host.textContent).toContain('1 to check');
    expect(host.textContent).toContain('1 call');
    expect(host.textContent).not.toContain('2 calls');
    expect(findNodes(host, (n) => n.tagName === 'CODE')[0]?.textContent).toBe(
      'main',
    );
    await act(async () => render(metrics));
    expect(links()).toContain(metrics);
    await click(
      host,
      (n) => n.getAttribute('aria-label') === 'Jump to latest request',
    );
    await click(host, (n) => n.textContent.includes('Chore Board'));
    expect(jumps).toEqual(['ask', 'chores']);
    await act(async () => root.unmount());
  });

  test('filters the timeline by issue, image, request and tool, jumping to the chat row that owns the notice', async () => {
    const host = dom.document.createElement('div');
    const root = createRoot(host as unknown as Element);
    const jumps: string[] = [];
    const messages: Message[] = [
      request,
      reply,
      {
        ...request,
        id: 'error',
        role: 'notice',
        text: '⚠️ the agent hit an error: timeout',
      },
      {
        ...request,
        id: 'note',
        kind: 'note',
        text: 'Postscript',
        imageName: 'example.png',
      },
    ];
    await act(async () =>
      root.render(
        <SessionTimeline
          messages={messages}
          threadId="demo"
          hasEarlier
          loadEarlier={async () => {
            throw new Error('offline');
          }}
          onJump={(id) => jumps.push(id)}
        />,
      ),
    );
    expect(host.textContent).toContain('3 of 3 loaded');
    await click(host, (n) => n.textContent === 'Issues');
    expect(host.textContent).toContain('1 of 3 loaded');
    await click(host, (n) => n.textContent.includes('timeout'));
    await click(host, (n) => n.textContent === 'Images');
    expect(
      findNodes(host, (n) => n.tagName === 'IMG')[0]?.getAttribute('src'),
    ).toBe('/api/mate/threads/demo/images/note');
    await click(host, (n) => n.textContent === 'Requests');
    expect(host.textContent).not.toContain('Postscript');
    await click(host, (n) => n.textContent.includes('Start here'));
    await click(host, (n) => n.textContent === 'All');
    const input = findNodes(host, (n) => n.tagName === 'INPUT')[0]!;
    await act(async () =>
      (reactProps(input).onChange as (e: unknown) => void)({
        target: { value: 'BUN TEST' },
      }),
    );
    expect(host.textContent).toContain('1 of 3 loaded');
    await click(host, (n) => n.textContent.includes('$ bun test'));
    expect(jumps).toEqual(['answer', 'ask', 'answer']);
    await click(host, (n) => n.textContent === 'Load earlier messages');
    expect(host.textContent).toContain('Could not load earlier messages.');
    await act(async () => root.unmount());
  });

  test('opens Context without a site and keeps the preview across tab switches and artifact revisions', async () => {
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
              favourite: false,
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
        return Response.json({
          messages: [{ ...reply, tools: [], outcome: 'done' }],
          hasEarlier: false,
        });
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

    const toggle = findNodes(
      host,
      (n) =>
        n.tagName === 'BUTTON' &&
        n.getAttribute('aria-expanded') === 'false' &&
        n.textContent.includes('Workbench'),
    )[0];
    expect(toggle).toBeDefined();
    await act(async () => (reactProps(toggle!).onClick as () => void)());
    expect(workbenchTabs(host).map((n) => n.textContent)).toEqual([
      'Context',
      'Timeline',
      'Team',
      'Inspector',
    ]);
    expect(workbenchTabs(host)[0]?.getAttribute('aria-selected')).toBe('true');
    expect(host.textContent).toContain('Session summary');
    const actions = (n: FakeNode) =>
      n.getAttribute('aria-label') === 'Session actions';
    const pane = (n: FakeNode) =>
      n.tagName === 'BUTTON' &&
      ['Workbench', 'Back to chat'].includes(
        n.getAttribute('aria-label') ?? '',
      );
    expect(findNodes(host, actions)).toHaveLength(0);
    const star = (n: FakeNode) => n.getAttribute('aria-label') === 'Favourite';
    expect(findNodes(host, star)[0]?.getAttribute('aria-pressed')).toBe(
      'false',
    );
    await click(host, pane);
    expect(findNodes(host, actions)).toHaveLength(0);
    expect(findNodes(host, star)).toHaveLength(1);
    expect(findNodes(host, pane)[0]?.getAttribute('aria-pressed')).toBe('true');
    await click(host, pane);
    expect(findNodes(host, pane)[0]?.getAttribute('aria-pressed')).toBe(
      'false',
    );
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

    const iframe1 = findNodes(host, (n) => n.tagName === 'IFRAME')[0];
    expect(workbenchTabs(host).map((n) => n.textContent)).toEqual([
      'Context',
      'Timeline',
      'Team',
      'Inspector',
      'Preview',
      'Site',
      'Code',
      'Database',
      'Uploads',
      'Console',
    ]);
    expect(workbenchTabs(host)[4]?.getAttribute('aria-selected')).toBe('true');
    expect(host.textContent).not.toContain('Session summary');
    expect(host.textContent).not.toContain('Pin to Home Ops');
    expect(iframe1).toBeDefined();
    expect(iframe1?.getAttribute('src')).toContain('?_preview=1');
    expect(iframe1?.getAttribute('sandbox')).toBe(ARTIFACT_IFRAME_SANDBOX);
    expect(iframe1?.getAttribute('sandbox')).not.toContain(
      'allow-top-navigation',
    );

    await selectTab(host, 'Context');
    expect(host.textContent).toContain('Session summary');
    expect(host.textContent).toContain('2 files');
    expect(host.textContent).toContain('+14');
    expect(host.textContent).toContain('−0');
    expect(iframe1?.parentNode?.hasAttribute('hidden')).toBe(true);
    const sitesButton = findNodes(
      host,
      (n) => n.getAttribute('aria-label') === 'Sites',
    )[0];
    expect(sitesButton).toBeDefined();
    await click(host, (n) => n === sitesButton);
    expect(sitesButton?.getAttribute('aria-expanded')).toBe('true');
    await click(dom.document.body, (n) => n.textContent === 'Chore Board · v1');
    expect(workbenchTabs(host)[4]?.getAttribute('aria-selected')).toBe('true');
    expect(host.textContent).not.toContain('Session summary');
    expect(findNodes(host, (n) => n.tagName === 'IFRAME')[0]).toBe(iframe1);
    expect(iframe1?.parentNode?.hasAttribute('hidden')).toBe(false);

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

    expect(
      findNodes(host, (n) => n.getAttribute('aria-label') === 'Sites'),
    ).toHaveLength(1);
    const iframe2 = findNodes(host, (n) => n.tagName === 'IFRAME')[0];
    expect(iframe2?.getAttribute('src')).toContain('?_preview=2');

    await act(async () => {
      sources[0]?.emit('artifact', {
        ...ARTIFACT_V1,
        version: 2,
        deleted: true,
      });
    });
    expect(workbenchTabs(host).map((n) => n.textContent)).toEqual([
      'Context',
      'Timeline',
      'Team',
      'Inspector',
    ]);
    expect(host.textContent).toContain('Session summary');
    expect(findNodes(host, (n) => n.tagName === 'IFRAME')).toHaveLength(0);

    await selectTab(host, 'Timeline');
    await act(async () => {
      sources[0]?.emit('artifact', ARTIFACT_V1);
    });
    expect(workbenchTabs(host)[1]?.getAttribute('aria-selected')).toBe('true');
    const preview = findNodes(host, (n) => n.tagName === 'IFRAME')[0];
    expect(preview).toBeDefined();
    await act(async () => {
      sources[0]?.emit('message', {
        ...reply,
        id: 'old',
        text: 'Original reply',
        steps: ['Model: first'],
        tools: [
          {
            ...contextTool(inspector),
            context: {
              ...contextTool(inspector).context,
              sizes: [
                { label: 'Prompt', tokens: 31 },
                { label: 'Other tools', tokens: 7 },
                { label: 'MCP · test', tokens: 12 },
                { label: 'Session incl. tool results', tokens: 42 },
              ],
            },
          },
          { id: 'compression:1', title: 'Window threshold', state: 'complete' },
        ],
      });
      sources[0]?.emit('message', {
        ...reply,
        id: 'new',
        text: 'Another reply',
        steps: ['Model: second'],
        tools: [
          { ...contextTool(undefined), context: { used: 42, limit: 100 } },
          { id: 'sandbox', title: 'worker ready', state: 'complete' },
        ],
      });
      sources[0]?.emit('state', {
        busy: false,
        sandbox: 'current-worker',
        sandboxState: 'active',
        workerMetricsUrl: 'https://grafana.example/?var-pod=pod-name',
      });
    });
    await click(host, (n) => n.getAttribute('aria-description') === 'first');
    expect(dom.document.body.textContent).toContain('Prompt 31');
    expect(dom.document.body.textContent).toContain('Tools 19');
    expect(dom.document.body.textContent).toContain('Other 50');
    expect(
      findNodes(
        dom.document.body,
        (n) => n.getAttribute('class') === 'bg-status-building',
      )[0]?.parentNode?.style.width,
    ).toBe('10%');
    await click(
      dom.document.body,
      (n) => n.textContent === 'Inspect in Workbench',
    );
    expect(workbenchTabs(host)[0]?.getAttribute('aria-selected')).toBe('true');
    const context = () =>
      findNodes(host, (n) => n.getAttribute('aria-label') === 'Turn context')[0]
        ?.textContent;
    expect(context()).toContain('100 / 1,000 tokens');
    expect(context()).toContain('Window threshold');
    expect(context()).toContain('Tools offered');
    await click(host, (n) => n.textContent === 'Show latest');
    expect(context()).toContain('42 / 100 tokens');
    expect(context()).not.toContain('Window threshold');
    expect(context()).not.toContain('Tools offered');
    await click(
      host,
      (n) =>
        n.getAttribute('title') === 'Sandbox details' &&
        n.getAttribute('aria-description') === 'current-worker' &&
        n.parentNode?.getAttribute('data-slot') !== 'turn-header',
    );
    expect(context()).toContain('42 / 100 tokens');
    const sandbox = findNodes(
      dom.document.body,
      (n) => n.getAttribute('aria-label') === 'Sandbox and runtime',
    )[0];
    expect(sandbox?.textContent).toContain('Checkpoints');
    expect(sandbox?.textContent).toContain('current-worker');
    expect(sandbox?.textContent).toContain('pod-name');
    const avatar = (n: FakeNode) =>
      n.getAttribute('data-slot') === 'agent-avatar';
    await click(host, avatar);
    expect(
      findNodes(
        dom.document.body,
        (n) => n.getAttribute('aria-label') === 'Agent activity',
      ),
    ).toHaveLength(1);
    expect(context()).toContain('42 / 100 tokens');
    await click(host, avatar);
    expect(
      findNodes(
        dom.document.body,
        (n) => n.getAttribute('aria-label') === 'Agent activity',
      ),
    ).toHaveLength(0);
    expect(findNodes(host, (n) => n.tagName === 'IFRAME')[0]).toBe(preview);
    await act(async () => root.unmount());
  });

  test('keeps site settings and inspector tools accessible on their own tabs', async () => {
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

    await act(async () =>
      root.render(
        <TestWorkbench onSendPrompt={(text) => sentPrompts.push(text)} />,
      ),
    );
    await selectTab(host, 'Site');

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
      'Private (owner and invited viewers)',
      'Internal',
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

    await selectTab(host, 'Code');
    expect(host.textContent).toContain('index.html');
    expect(host.textContent).toContain('<h1>Chore Tracker</h1>');
    expect(
      findNodes(host, (n) => n.getAttribute('data-filename') === 'index.html')
        .length,
    ).toBeGreaterThan(0);

    await selectTab(host, 'Database');
    expect(host.textContent).toContain('tasks');
    expect(host.textContent).toContain('Dishes');

    await selectTab(host, 'Uploads');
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
    await selectTab(host, 'Console (1)');
    expect(host.textContent).toContain('TypeError: boom');

    const sendErrBtn = findNodes(
      host,
      (n) =>
        n.tagName === 'BUTTON' && n.textContent.includes('Send error to Crew'),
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
          tab="preview"
          onSelectTab={() => undefined}
          context={null}
          timeline={null}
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

  test('renders private visibility badge and selector option on Site tab', () => {
    const privateArtifact: Artifact = {
      ...ARTIFACT_V1,
      visibility: 'private',
    };
    const markup = renderToStaticMarkup(
      <ArtifactWorkbench
        artifacts={[privateArtifact]}
        selectedSite="chores"
        onSelectSite={() => undefined}
        tab="site"
        onSelectTab={() => undefined}
        context={null}
        timeline={null}
        threadId="t1"
        me={ME}
        onUpdateArtifact={() => undefined}
        onDeleteArtifact={() => undefined}
        onSendPrompt={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(markup).toContain('Owner and platform admins');
    expect(markup).toContain('Private (owner and invited viewers)');
    expect(markup).toContain('Access grants');
  });
});
