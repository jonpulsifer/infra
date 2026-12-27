import { expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { ScopedMemory } from '../../src/web/views/mate/scoped-memory.tsx';
import { type FakeNode, installDomShim } from '../harness/dom.ts';

test('members see a separate private memory editor without shared selectors', () => {
  const page = renderToStaticMarkup(<ScopedMemory superAdmin={false} />);
  expect(page).toContain('My private memory');
  expect(page).toContain('prior transcripts');
  expect(page).not.toContain('#/agents');
  expect(page).not.toContain('#/settings/controls');
  expect(page).not.toContain('Agent memory');
  expect(page).not.toContain('Workflow memory');
  expect(page).toContain('textarea');
  expect(page).toContain('disabled');
});

test('superadmins can choose shared scopes without a selector for other users', () => {
  const page = renderToStaticMarkup(
    <ScopedMemory sharedOnly superAdmin canManageTeams />,
  );
  expect(page).toContain('Agent memory');
  expect(page).toContain('Workflow memory');
  expect(page.match(/<option/g)).toHaveLength(2);
  expect(page).not.toContain('My private memory');
  expect(page).toContain('href="/agents?section=teams"');
});

function nodes(n: FakeNode): FakeNode[] {
  return [n, ...n.childNodes.flatMap(nodes)];
}
function props(n: FakeNode) {
  return Reflect.get(
    n,
    Object.keys(n).find((k) => k.startsWith('__reactProps$'))!,
  ) as {
    value: string;
    onClick(): void;
    onChange(e: { target: { value: string } }): void;
    onSubmit(e: { preventDefault(): void }): void;
  };
}

function button(host: FakeNode, label: string) {
  return props(
    nodes(host).find((n) => n.tagName === 'BUTTON' && n.textContent === label)!,
  );
}

test('a stale editor keeps its draft until the user reviews and resubmits against the latest revision', async () => {
  const dom = installDomShim();
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const original = globalThis.fetch;
  const writes: unknown[] = [];
  let version = 'one';
  const control = (name: string) =>
    props(nodes(host).find((n) => n.tagName === name)!);
  try {
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(String(input)).toBe('/api/mate/memories');
        if (init?.method === 'GET') expect(init?.cache).toBe('no-store');
        if (init?.method === 'POST') {
          writes.push(JSON.parse(String(init.body)));
          if (writes.length === 1) {
            version = 'two';
            return Response.json({ error: 'Conflict' }, { status: 409 });
          }
          version = 'three';
        }
        return Response.json({
          items: [
            {
              id: 'legacy',
              source: 'legacy',
              pending: false,
              text: version === 'three' ? 'draft' : `note ${version}`,
              revision: version,
              updatedAt: '2026-12-18T00:00:00Z',
              updatedBy: 'jo',
              maxLength: 16000,
            },
          ],
        });
      },
      original,
    );
    await act(async () => root.render(<ScopedMemory superAdmin={false} />));
    expect(host.textContent).toContain('by jo');
    await act(async () => button(host, 'Edit').onClick());
    act(() => control('TEXTAREA').onChange({ target: { value: 'draft' } }));
    const submit = () =>
      act(async () => control('FORM').onSubmit({ preventDefault() {} }));
    await submit();
    expect(host.textContent).toContain('changed elsewhere');
    await act(async () => button(host, 'Load latest and keep draft').onClick());
    expect(control('TEXTAREA').value).toBe('draft');
    expect(host.textContent).toContain('note two');
    expect(writes).toHaveLength(1);
    await submit();
    expect(writes).toEqual([
      { id: 'legacy', action: 'edit', text: 'draft', revision: 'one' },
      { id: 'legacy', action: 'edit', text: 'draft', revision: 'two' },
    ]);
    expect(host.textContent).toContain('Memory saved.');
  } finally {
    globalThis.fetch = original;
    await act(async () => root.unmount());
    dom.restore();
  }
});

test('forget requires confirmation and uses the open note revision, never a person selector', async () => {
  const dom = installDomShim();
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const original = globalThis.fetch;
  const writes: unknown[] = [];
  let approve = false;
  try {
    window.confirm = () => approve;
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(String(input)).toBe('/api/mate/memories');
        if (init?.method === 'POST') writes.push(JSON.parse(String(init.body)));
        return Response.json({
          items: writes.length
            ? []
            : [
                {
                  id: 'legacy',
                  source: 'legacy',
                  pending: false,
                  text: 'legacy',
                  revision: writes.length ? null : 'old',
                  updatedAt: null,
                  updatedBy: null,
                  maxLength: 16000,
                },
              ],
        });
      },
      original,
    );
    await act(async () => root.render(<ScopedMemory superAdmin />));
    expect(host.textContent).toContain('Last edit unknown');
    const forget = () =>
      props(
        nodes(host).find(
          (n) => n.textContent === 'Delete' && n.tagName === 'BUTTON',
        )!,
      ).onClick();
    await act(async () => forget());
    expect(writes).toHaveLength(0);
    approve = true;
    await act(async () => forget());
    expect(writes).toEqual([
      { id: 'legacy', action: 'delete', revision: 'old' },
    ]);
    expect(host.textContent).toContain('No saved memories');
  } finally {
    globalThis.fetch = original;
    await act(async () => root.unmount());
    dom.restore();
  }
});

test('pause and resume send only state and the current revision', async () => {
  const dom = installDomShim();
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const original = globalThis.fetch;
  const writes: unknown[] = [];
  try {
    globalThis.fetch = Object.assign(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'POST') writes.push(JSON.parse(String(init.body)));
        return Response.json({
          items: [
            {
              id: 'legacy',
              source: 'legacy',
              pending: false,
              text: 'note',
              revision: String(writes.length),
              updatedAt: null,
              updatedBy: null,
              maxLength: 16000,
              paused: writes.length === 1,
              lastIncludedAt: '2026-01-01T00:00:00Z',
            },
          ],
        });
      },
      original,
    );
    await act(async () =>
      root.render(
        <ScopedMemory superAdmin={false} canManageTeams canManageShared />,
      ),
    );
    expect(host.textContent).toContain('Last recorded inclusion');
    for (const label of ['Pause', 'Resume']) {
      await act(async () =>
        props(
          nodes(host).find(
            (n) => n.tagName === 'BUTTON' && n.textContent === label,
          )!,
        ).onClick(),
      );
      expect(host.textContent).toContain('note');
    }
    expect(writes).toEqual([
      { id: 'legacy', action: 'pause', revision: '0' },
      { id: 'legacy', action: 'resume', revision: '1' },
    ]);
  } finally {
    globalThis.fetch = original;
    await act(async () => root.unmount());
    dom.restore();
  }
});

test('suggestions stay separate until approved and new facts require a save', async () => {
  const dom = installDomShim();
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const original = globalThis.fetch;
  const edits: unknown[] = [];
  globalThis.fetch = (async (_, init) => {
    if (init?.body) edits.push(JSON.parse(String(init.body)));
    return Response.json({
      items: [
        {
          id: 'note',
          revision: '123',
          text: 'Pet cat',
          source: 'chat',
          paused: false,
          pending: !edits.length,
        },
      ],
    });
  }) as typeof fetch;
  try {
    await act(async () => root.render(<ScopedMemory superAdmin={false} />));
    expect(host.textContent).toContain('Suggestions (1)');
    expect(host.textContent).toContain('No saved memories');
    expect(edits).toHaveLength(0);
    await act(async () => button(host, 'Approve').onClick());
    expect(host.textContent).toContain('Saved memories (1)');
    expect(host.textContent).toContain('From /remember');
    act(() =>
      props(nodes(host).find((n) => n.tagName === 'TEXTAREA')!).onChange({
        target: { value: 'Use Atlantic time' },
      }),
    );
    expect(edits).toHaveLength(1);
    await act(async () =>
      props(nodes(host).find((n) => n.tagName === 'FORM')!).onSubmit({
        preventDefault() {},
      }),
    );
    expect(edits).toEqual([
      { action: 'approve', id: 'note', revision: '123' },
      { action: 'add', text: 'Use Atlantic time' },
    ]);
  } finally {
    globalThis.fetch = original;
    await act(async () => root.unmount());
    dom.restore();
  }
});
