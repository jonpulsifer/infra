import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MateScreen } from '../../src/web/views/mate/index.tsx';
import { groupThreads } from '../../src/web/views/mate/lib/admin.ts';
import { parseEvent } from '../../src/web/views/mate/lib/events.ts';
import {
  publishMateThreads,
  resetSessionsStore,
} from '../../src/web/views/mate/lib/sessions-store.ts';
import type { Thread } from '../../src/web/views/mate/lib/types.ts';
import { ShareModal } from '../../src/web/views/mate/share-modal.tsx';
import { parseTalk, talkUrl } from '../../src/web/views/mate/voice/talk.ts';
import { type DomShim, type FakeNode, installDomShim } from '../harness/dom.ts';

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

describe('multiplayer thread grouping, presence parsing, and listen voice URLs', () => {
  test('groups threads into spaces, shared, mine, and automations', () => {
    const sample: Thread[] = [
      {
        id: 'ops-1',
        title: 'Cluster alert',
        profile: 'investigator',
        state: 'idle',
        updatedAt: '2026-12-08T00:00:00Z',
        visibility: 'space',
        spaceId: 'ops',
      },
      {
        id: 'hh-1',
        title: 'Meal planner',
        profile: 'builder',
        state: 'idle',
        updatedAt: '2026-12-08T00:00:00Z',
        visibility: 'space',
        spaceId: 'household',
      },
      {
        id: 'shared-1',
        title: 'Trip',
        profile: 'builder',
        state: 'idle',
        updatedAt: '2026-12-08T00:00:00Z',
        visibility: 'household',
        ownerId: 'alice',
      },
      {
        id: 'mine-1',
        title: 'Notes',
        profile: 'builder',
        state: 'idle',
        updatedAt: '2026-12-08T00:00:00Z',
        visibility: 'private',
        ownerId: 'bob',
      },
      {
        id: 'auto-1',
        title: 'Custodian daily',
        profile: 'custodian',
        state: 'idle',
        updatedAt: '2026-12-08T00:00:00Z',
      },
    ];
    const grouped = groupThreads(sample, 'bob');
    expect(grouped.spaces.ops.map((t) => t.id)).toEqual(['ops-1']);
    expect(grouped.spaces.household.map((t) => t.id)).toEqual(['hh-1']);
    expect(grouped.shared.map((t) => t.id)).toEqual(['shared-1']);
    expect(grouped.mine.map((t) => t.id)).toEqual(['mine-1']);
    expect(grouped.automation.map((t) => t.id)).toEqual(['auto-1']);
  });

  test('parses SSE presence and voice call_peers / listen URLs', () => {
    expect(
      parseEvent(
        'presence',
        JSON.stringify({
          participants: [{ personId: 'jon', name: 'Jon' }],
          typing: [{ personId: 'sarah', name: 'Sarah' }],
        }),
      ),
    ).toEqual({
      type: 'presence',
      presence: {
        participants: [{ personId: 'jon', name: 'Jon' }],
        typing: [{ personId: 'sarah', name: 'Sarah' }],
      },
    });
    expect(
      talkUrl(
        { protocol: 'https:', host: 'kthx.tail.test' },
        't1',
        '',
        'listen',
      ),
    ).toBe('wss://kthx.tail.test/talk?thread=t1&mode=listen');
    expect(
      parseTalk(
        JSON.stringify({
          type: 'call_peers',
          peers: [{ id: 'jon', name: 'Jon', mode: 'talk' }],
        }),
      ),
    ).toEqual({
      type: 'call_peers',
      peers: [{ id: 'jon', name: 'Jon', mode: 'talk' }],
    });
  });
});

describe('multiplayer workspace & ShareModal integration', () => {
  let dom: DomShim;
  const origFetch = globalThis.fetch;
  const origEventSource = globalThis.EventSource;

  beforeAll(() => {
    dom = installDomShim();
  });

  afterAll(() => {
    globalThis.fetch = origFetch;
    globalThis.EventSource = origEventSource;
    dom.restore();
  });

  function workspace(threads: Thread[]) {
    resetSessionsStore();
    const writes: string[] = [];
    const worker = {
      id: 'a/1',
      title: 'Review tests',
      role: 'reviewer',
      mode: 'background',
      status: 'running',
      run: 1,
      toolGate: { held: false, run: 1, revision: 1 },
      createdAt: '2026-12-08T00:00:00Z',
      updatedAt: '2026-12-08T00:00:01Z',
    };
    globalThis.EventSource = class {
      addEventListener() {}
      close() {}
    } as unknown as typeof EventSource;
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const url = String(input);
      if (init?.method && init.method !== 'GET') {
        writes.push(`${init.method} ${url}`);
        return Response.json({ stopping: true });
      }
      if (url === '/api/mate/me')
        return Response.json({
          person: { id: 'jon', name: 'Jon', profile: 'operator', voice: true },
          profiles: ['operator'],
          models: [],
        });
      if (url === '/api/mate/threads') return Response.json({ threads });
      if (url.endsWith('/subagents') && url.includes('slack%3A'))
        return Response.json({ subagents: [worker] });
      if (url.endsWith('/subagents/a%2F1'))
        return Response.json({ subagent: worker, transcript: [] });
      return Response.json({});
    }) as typeof fetch;
    const host = dom.document.createElement('div');
    const root = createRoot(host as unknown as Element);
    return {
      host,
      writes,
      label: (label: string) =>
        findNodes(host, (n) => n.getAttribute('aria-label') === label)[0],
      open: (id: string) =>
        act(async () =>
          root.render(
            <MateScreen
              principal={{ id: 'jon', displayName: 'Jon', role: 'member' }}
              threadId={id}
              onNavigate={() => {}}
            />,
          ),
        ),
      refresh: (...next: Thread[]) =>
        act(async () => {
          threads = next;
          publishMateThreads(threads);
        }),
      async [Symbol.asyncDispose]() {
        await act(async () => root.unmount());
        resetSessionsStore();
        globalThis.fetch = origFetch;
        globalThis.EventSource = origEventSource;
      },
    };
  }

  const slack: Thread = {
    id: 'slack:one',
    source: 'slack',
    title: 'Slack chat',
    profile: 'operator',
    state: 'running',
    updatedAt: '2026-12-08T00:00:00Z',
    canDrive: false,
    canReply: false,
    canStop: true,
  };
  const discord: Thread = { ...slack, id: 'discord:two', source: 'discord' };

  test('a Slack chat without a sender offers Turn and assignment Stop, not a composer or worker writes', async () => {
    await using screen = workspace([slack]);
    await screen.open(slack.id);
    expect(screen.host.textContent).toContain('stop active work');
    expect(screen.host.textContent).toContain('can’t reply');
    expect(screen.host.textContent).not.toContain('Review tests');
    await act(async () =>
      (reactProps(screen.label('Workbench')!).onClick as () => void)(),
    );
    expect(
      findNodes(screen.host, (n) => n.tagName === 'TEXTAREA'),
    ).toHaveLength(0);
    for (const label of ['Steer message', 'Voice call', 'Follow-up message'])
      expect(screen.label(label)).toBeUndefined();
    expect(screen.host.textContent).not.toContain('Steer');
    expect(screen.host.textContent).not.toContain('Hold tools');
    const stops = findNodes(
      screen.host,
      (n) => n.getAttribute('title')?.startsWith('Stop Review tests.') === true,
    );
    expect(stops).toHaveLength(1);
    for (const stop of stops) expect(stop.hasAttribute('disabled')).toBe(false);
    await act(async () => (reactProps(stops[0]!).onClick as () => void)());
    await act(async () =>
      (reactProps(screen.label('Stop entire Turn')!).onClick as () => void)(),
    );
    expect(screen.writes).toEqual([
      'POST /api/mate/threads/slack%3Aone/subagents/a%2F1/stop',
      'POST /api/mate/threads/slack%3Aone/stop',
    ]);
    expect(screen.host.textContent).toContain('Stopping');
  });

  test('a new Thread view can independently revoke Reply or Stop; stale actions cannot cross threads', async () => {
    const normal = {
      ...discord,
      canDrive: true,
      canReply: true,
      canStop: false,
    };
    await using screen = workspace([normal]);
    await screen.open(normal.id);
    expect(screen.label('Steer message')).toBeDefined();
    expect(screen.label('Stop')).toBeUndefined();
    const input = () => reactProps(screen.label('Message')!);
    const change = { currentTarget: { value: 'A reply' } };
    await act(async () =>
      (input().onChange as (event: typeof change) => void)(change),
    );
    const event = { key: 'Enter', preventDefault() {} };
    const enter = input().onKeyDown as (key: typeof event) => void;
    await act(async () => enter(event));
    expect(screen.writes).toEqual([
      'POST /api/mate/threads/discord%3Atwo/messages',
    ]);
    await screen.refresh({ ...normal, canReply: false });
    expect(screen.label('Message')).toBeUndefined();
    expect(screen.label('Steer message')).toBeUndefined();
    expect(screen.label('Stop')).toBeUndefined();
    await act(async () => enter(event));
    await screen.refresh(discord, slack);
    expect(screen.label('Message')).toBeUndefined();
    const stop = reactProps(screen.label('Stop')!).onClick as () => void;
    await screen.open(slack.id);
    await act(async () => stop());
    expect(screen.writes).toHaveLength(1);
    await screen.open(discord.id);
    await act(async () =>
      (reactProps(screen.label('Stop')!).onClick as () => void)(),
    );
    expect(screen.writes.at(-1)).toBe(
      'POST /api/mate/threads/discord%3Atwo/stop',
    );
  });

  test('a Stop grant alone neither starts work nor unlocks an idle chat', async () => {
    const idle: Thread = {
      ...discord,
      state: 'idle',
      canDrive: undefined,
      canReply: undefined,
    };
    await using screen = workspace([idle]);
    await screen.open(idle.id);
    expect(screen.host.textContent).toContain('can’t reply');
    expect(screen.label('Message')).toBeUndefined();
    expect(screen.label('Stop')).toBeUndefined();
    await screen.refresh({ ...idle, state: 'running' });
    expect(screen.label('Stop')).toBeDefined();
    expect(screen.label('Message')).toBeUndefined();
    expect(screen.writes).toEqual([]);
  });

  test('missing, archived, viewer, call and legacy denied views grant neither Stop nor Reply', async () => {
    const legacy = { ...slack, canReply: undefined, canStop: undefined };
    await using screen = workspace([]);
    await screen.open(slack.id);
    const denied = () => {
      expect(screen.label('Message')).toBeUndefined();
      expect(screen.host.textContent).not.toContain('Steer');
      expect(screen.host.textContent).not.toContain('Stop');
    };
    denied();
    await screen.refresh({ ...legacy, canDrive: true });
    expect(screen.label('Message')).toBeDefined();
    const oldStop = reactProps(screen.label('Stop entire Turn')!)
      .onClick as () => void;
    for (const view of [
      legacy,
      { ...legacy, canDrive: undefined },
      { ...slack, archived: true, canDrive: true, canReply: true },
      { ...slack, role: 'viewer' as const, canDrive: true, canReply: true },
      { ...slack, canStop: false },
    ]) {
      await screen.refresh(view);
      denied();
      await act(async () => oldStop());
    }
    await screen.refresh();
    denied();
    const call = { ...discord, id: 'discord:call', canStop: false };
    await screen.refresh(call);
    await screen.open(call.id);
    denied();
    expect(screen.writes).toEqual([]);
  });

  test('renders presence, typing indicator, active call banner, operator viewer banner, and fork action', async () => {
    const sources: { emit: (type: string, data: unknown) => void }[] = [];
    const calls: { url: string; method: string; body?: string }[] = [];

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
    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      calls.push({
        url,
        method,
        body: init?.body ? String(init.body) : undefined,
      });
      if (url === '/api/mate/me') {
        return Response.json({
          person: {
            id: 'sarah',
            name: 'Sarah',
            profile: 'builder',
            voice: true,
            admin: false,
          },
          profiles: ['builder', 'default'],
          models: [],
        });
      }
      if (url === '/api/mate/threads') {
        return Response.json({
          threads: [
            {
              id: 't-op',
              title: 'Cluster repair',
              profile: 'operator',
              state: 'idle',
              updatedAt: '2026-12-08T00:00:00Z',
              visibility: 'space',
              spaceId: 'ops',
              ownerId: 'jon',
              role: 'viewer',
              canDrive: false,
              callPeers: [{ id: 'jon', name: 'Jon', mode: 'talk' }],
            },
          ],
        });
      }
      if (url.startsWith('/api/mate/threads/t-op/messages')) {
        return Response.json({
          messages: [
            {
              id: 'm1',
              role: 'user',
              author: 'jon',
              authorName: 'Jon',
              kind: 'note',
              text: 'Historical household note',
              tools: [],
              steps: [],
              outcome: null,
              createdAt: '2026-12-08T00:00:00Z',
            },
          ],
          hasEarlier: false,
        });
      }
      if (url === '/api/mate/threads/t-op/artifacts') {
        return Response.json({ artifacts: [] });
      }
      if (url === '/api/mate/threads/t-op/fork' && method === 'POST') {
        return Response.json({
          thread: {
            id: 't-fork',
            title: 'Cluster repair',
            profile: 'builder',
            state: 'idle',
            updatedAt: '2026-12-08T00:00:00Z',
            visibility: 'private',
            role: 'owner',
            canDrive: true,
          },
        });
      }
      return Response.json({});
    }) as typeof fetch;

    const navigated: string[] = [];
    const host = dom.document.createElement('div');
    const root = createRoot(host as unknown as Element);

    await act(async () => {
      root.render(
        <MateScreen
          principal={{ id: 'sarah', displayName: 'Sarah', role: 'member' }}
          threadId="t-op"
          onNavigate={(p) => navigated.push(p)}
        />,
      );
    });
    await act(async () => new Promise((r) => setTimeout(r, 20)));

    expect(host.textContent).toContain('This session is read-only');
    expect(host.textContent).toContain('Historical household note');
    expect(findNodes(host, (n) => n.tagName === 'TEXTAREA')).toHaveLength(0);
    expect(host.textContent).toContain('Jon is on a call');
    expect(host.textContent).toContain('Listen in');

    await act(async () => {
      sources[0]?.emit('presence', {
        participants: [
          { personId: 'jon', name: 'Jon' },
          { personId: 'sarah', name: 'Sarah' },
        ],
        typing: [{ personId: 'jon', name: 'Jon' }],
      });
    });
    expect(host.textContent).toContain('Jon is typing…');

    const forkBtn = findNodes(
      host,
      (n) => n.tagName === 'BUTTON' && n.textContent.includes('Fork chat'),
    )[0];
    await act(async () => (reactProps(forkBtn!).onClick as () => void)?.());
    expect(
      calls.some(
        (c) => c.url === '/api/mate/threads/t-op/fork' && c.method === 'POST',
      ),
    ).toBe(true);
    expect(navigated).toContain('/mate/t-fork');

    await act(async () => root.unmount());
  });

  test('ShareModal updates visibility and invites household members', async () => {
    const calls: { url: string; method: string; body?: string }[] = [];
    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      calls.push({
        url,
        method,
        body: init?.body ? String(init.body) : undefined,
      });
      if (url === '/api/mate/threads/t1/members' && method === 'GET') {
        return Response.json({
          owner: { id: 'jon', name: 'Jon', profile: 'operator' },
          members: [],
          role: 'owner',
          canDrive: true,
        });
      }
      if (url === '/api/mate/people') {
        return Response.json({
          people: [
            { id: 'jon', name: 'Jon', profile: 'operator', admin: true },
            { id: 'sarah', name: 'Sarah', profile: 'builder', admin: false },
          ],
        });
      }
      if (url === '/api/mate/threads/t1' && method === 'PATCH') {
        return Response.json({
          thread: {
            id: 't1',
            title: 'Test',
            profile: 'builder',
            state: 'idle',
            updatedAt: '2026-12-08T00:00:00Z',
            visibility: 'household',
          },
        });
      }
      if (url === '/api/mate/threads/t1/members' && method === 'POST') {
        return Response.json({
          member: {
            personId: 'sarah',
            name: 'Sarah',
            profile: 'builder',
            role: 'editor',
            addedBy: 'jon',
          },
        });
      }
      return Response.json({});
    }) as typeof fetch;

    const host = dom.document.createElement('div');
    dom.document.body.appendChild(host);
    const root = createRoot(host as unknown as Element);

    await act(async () => {
      root.render(
        <ShareModal
          thread={{
            id: 't1',
            title: 'Test',
            profile: 'builder',
            state: 'idle',
            updatedAt: '2026-12-08T00:00:00Z',
            visibility: 'private',
            ownerId: 'jon',
            role: 'owner',
          }}
          meId="jon"
          isAdmin={true}
          onUpdated={() => undefined}
          onClose={() => undefined}
        />,
      );
    });
    await act(async () => new Promise((r) => setTimeout(r, 20)));

    const householdBtn = findNodes(
      dom.document.body,
      (n) => n.tagName === 'BUTTON' && n.textContent.includes('Household'),
    )[0];
    await act(async () =>
      (reactProps(householdBtn!).onClick as () => void)?.(),
    );
    expect(
      calls.some(
        (c) =>
          c.url === '/api/mate/threads/t1' &&
          c.method === 'PATCH' &&
          c.body?.includes('"household"'),
      ),
    ).toBe(true);

    const inviteBtn = findNodes(
      dom.document.body,
      (n) => n.tagName === 'BUTTON' && n.textContent.includes('Invite'),
    )[0];
    await act(async () => (reactProps(inviteBtn!).onClick as () => void)?.());
    expect(
      calls.some(
        (c) =>
          c.url === '/api/mate/threads/t1/members' &&
          c.method === 'POST' &&
          c.body?.includes('sarah'),
      ),
    ).toBe(true);

    await act(async () => root.unmount());
    host.remove();
  });
});
