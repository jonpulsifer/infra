import { expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { DeliveryInspector } from '../../src/web/views/mate/delivery.tsx';
import type { Me, Thread } from '../../src/web/views/mate/lib/types.ts';
import { type FakeNode, installDomShim } from '../harness/dom.ts';

function nodes(node: FakeNode): FakeNode[] {
  return [node, ...node.childNodes.flatMap(nodes)];
}

test('delivery lookup is opt-in, private and cleared on failure or a change of context', async () => {
  const requests: unknown[] = [];
  const dom = installDomShim({
    fetch: async (url: string, init: RequestInit) => {
      requests.push([url, init.method, JSON.parse(String(init.body))]);
      return requests.length === 2
        ? new Response(null, { status: 403 })
        : Response.json({
            version: 3,
            checkout: 'example/project',
            pull: 1,
            revision: 'a'.repeat(40),
            merged: 'b'.repeat(40),
            state: 'verification-pending',
            pending: [
              {
                target: 'test',
                check: 'health',
                reason: 'missing',
                owner: 'reviewer',
              },
            ],
            history: [
              {
                at: '2025-01-01T00:00:00Z',
                kind: 'ci',
                version: 1,
                summary: 'checks passed',
              },
            ],
          });
    },
  });
  const me = {
    canManagePersonalGithub: true,
    person: { id: 'jo' },
    personalProfile: { id: 'operator' },
  } as Me;
  const thread = {
    id: 'first',
    profile: 'operator',
    ownerId: 'jo',
    visibility: 'private',
  } as Thread;
  const container = dom.document.createElement('div');
  const root = createRoot(container as unknown as Element);
  const render = (data: Partial<Thread> = {}, access = true) =>
    act(() => {
      root.render(
        <DeliveryInspector
          me={{ ...me, canManagePersonalGithub: access }}
          thread={{ ...thread, ...data }}
        />,
      );
    });
  function props(tag: string) {
    const node = nodes(container).find((n) => n.tagName === tag)!;
    return Reflect.get(
      node,
      Object.keys(node).find((k) => k.startsWith('__reactProps$'))!,
    ) as { onSubmit(event: unknown): void; onChange(event: unknown): void };
  }
  const submit = () =>
    act(async () => {
      props('FORM').onSubmit({ preventDefault() {} });
    });
  try {
    await render({}, false);
    expect(container.textContent).toBe('');
    for (const patch of [
      { ownerId: 'other' },
      { profile: 'other' },
      { memberCount: 1 },
      { automationId: 'run' },
    ]) {
      await render(patch);
      expect(container.textContent).toBe('');
    }
    await render();
    const repository = 'example/tasks';
    await act(() =>
      props('INPUT').onChange({ target: { value: `${repository}#5` } }),
    );
    expect(requests).toHaveLength(0);
    await submit();
    expect(requests).toEqual([
      ['/api/mate/admin/delivery/lookup', 'POST', { repository, issue: 5 }],
    ]);
    expect(container.textContent).toContain('Verification pending');
    expect(container.textContent).toContain('reviewer');
    expect(container.textContent).toContain('checks passed');
    await submit();
    expect(container.textContent).toContain('Delivery unavailable');
    expect(container.textContent).not.toContain('reviewer');
    await submit();
    expect(container.textContent).toContain('reviewer');
    await render({ id: 'second' });
    expect(container.textContent).not.toContain('reviewer');
  } finally {
    await act(() => root.unmount());
    dom.restore();
  }
});

test('outstanding work loads only on demand, opens a record and clears private references on failure', async () => {
  const requests: unknown[] = [];
  const follow = {
    repository: 'test/tasks',
    issue: 7,
    reason: 'Waiting for rollout evidence',
    responsible: 'developer',
    nextAt: '2026-10-10T01:23:45.000Z',
  };
  const dom = installDomShim({
    fetch: async (url: string, init: RequestInit) => {
      requests.push([url, init.method, JSON.parse(String(init.body))]);
      if (requests.length === 2)
        return Response.json({
          version: 1,
          checkout: 'test/service',
          pull: 13,
          revision: 'f'.repeat(40),
          state: 'verification-pending',
          pending: [],
          history: [],
          follow,
        });
      if (requests.length === 4) return new Response(null, { status: 403 });
      return Response.json({ items: [follow], after: 8 });
    },
  });
  const container = dom.document.createElement('div');
  const root = createRoot(container as unknown as Element);
  const me = {
    canManagePersonalGithub: true,
    person: { id: 'jo' },
    personalProfile: { id: 'operator' },
  } as Me;
  const thread = {
    id: 'first',
    profile: 'operator',
    ownerId: 'jo',
    visibility: 'private',
  } as Thread;
  const click = async (text: string) =>
    act(async () => {
      const node = nodes(container).find(
        (n) => n.tagName === 'BUTTON' && n.textContent === text,
      )!;
      Reflect.get(
        node,
        Object.keys(node).find((k) => k.startsWith('__reactProps$'))!,
      ).onClick();
    });
  try {
    await act(() => root.render(<DeliveryInspector me={me} thread={thread} />));
    expect(requests).toEqual([]);
    await click('Outstanding work');
    expect(container.textContent).toContain('test/tasks#7');
    expect(container.textContent).toContain('developer');
    expect(container.textContent).toContain('2026-10-10 01:23 UTC');
    await click('test/tasks#7');
    expect(container.textContent).toContain('PR 13');
    expect(container.textContent).toContain('Waiting for rollout evidence');
    await click('Outstanding work');
    await click('Next page');
    expect(container.textContent).toContain('Follow-ups unavailable');
    expect(container.textContent).not.toContain('test/tasks');
    expect(container.textContent).not.toContain('developer');
    expect(requests).toEqual([
      ['/api/mate/admin/delivery/outstanding', 'POST', {}],
      [
        '/api/mate/admin/delivery/lookup',
        'POST',
        { repository: 'test/tasks', issue: 7 },
      ],
      ['/api/mate/admin/delivery/outstanding', 'POST', {}],
      ['/api/mate/admin/delivery/outstanding', 'POST', { after: 8 }],
    ]);
  } finally {
    await act(() => root.unmount());
    dom.restore();
  }
});

test('delivery banners are independent of turn notices and never enter chat history', async () => {
  const { emptyView, parseEvent, reduce } = await import(
    '../../src/web/views/mate/lib/events.ts'
  );
  const view = reduce(emptyView(), { type: 'notice', text: 'turn status' });
  const banner = reduce(
    view,
    parseEvent('delivery', JSON.stringify({ text: 'Review rollout' }))!,
  );
  expect(banner.delivery).toBe('Review rollout');
  expect(banner.messages).toEqual([]);
  expect(banner.notice).toBe('turn status');
  expect(
    reduce(banner, parseEvent('delivery', '{"text":null}')!).delivery,
  ).toBeNull();
});
