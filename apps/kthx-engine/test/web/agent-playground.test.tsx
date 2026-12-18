import { expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { AgentPlayground } from '../../src/web/views/mate/agent-playground.tsx';
import { AgentsTab } from '../../src/web/views/mate/agents.tsx';
import type { AgentDefinition } from '../../src/web/views/mate/lib/types.ts';
import { type FakeNode, installDomShim } from '../harness/dom.ts';

const draft: AgentDefinition = {
  prompt: 'Unpublished prompt',
  setup: '',
  tools: null,
  skills: null,
  repositories: [],
};
const reply = {
  text: '<img src="bad"> [link](https://example.invalid)',
  model: 'first',
  inputTokens: 12,
  outputTokens: 8,
  costUsd: null,
};

function mount() {
  const dom = installDomShim();
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const originalFetch = globalThis.fetch;
  function nodes(node: FakeNode): FakeNode[] {
    return [node, ...node.childNodes.flatMap(nodes)];
  }
  function props(tag: string, label?: string) {
    const node = nodes(host).find(
      (candidate) =>
        candidate.tagName === tag &&
        (label === undefined || candidate.textContent === label),
    )!;
    const key = Object.keys(node).find((name) =>
      name.startsWith('__reactProps$'),
    )!;
    return Reflect.get(node, key) as {
      disabled?: boolean;
      maxLength?: number;
      value?: string;
      onClick(): void;
      onSubmit(event: { preventDefault(): void }): void;
      onChange(event: { target: { value: string } }): void;
    };
  }
  return {
    host,
    nodes: () => nodes(host),
    renderEditor: (key: string) =>
      act(async () => root.render(<AgentsTab key={key} />)),
    props,
    render: (id = 'crew', definition = draft) =>
      act(async () => {
        root.render(
          <AgentPlayground
            id={id}
            draft={definition}
            limits={{
              models: ['first', 'second'],
              maxMessages: 3,
              maxCharacters: 64,
            }}
          />,
        );
      }),
    click: (label: string) => act(async () => props('BUTTON', label).onClick()),
    change: (tag: string, value: string) =>
      act(async () => props(tag).onChange({ target: { value } })),
    async close() {
      await act(async () => root.unmount());
      globalThis.fetch = originalFetch;
      dom.restore();
    },
  };
}

test('only paid Send posts alternating, bounded history with the unsaved definition; replies stay plain text', async () => {
  const ui = mount();
  const calls: unknown[] = [];
  try {
    globalThis.fetch = (async (path, init) => {
      expect(path).toBe('/api/mate/admin/agents/crew/playground');
      expect(init?.method).toBe('POST');
      calls.push(JSON.parse(String(init?.body)));
      return Response.json(reply);
    }) as typeof fetch;
    await ui.render();
    expect(ui.props('BUTTON', 'Send (paid)').disabled).toBe(true);
    await ui.change('TEXTAREA', 'x'.repeat(65));
    expect(ui.props('BUTTON', 'Send (paid)').disabled).toBe(true);
    await ui.change('TEXTAREA', '  hello  ');
    expect(calls).toHaveLength(0);
    await ui.click('Send (paid)');
    expect(calls).toEqual([
      {
        definition: draft,
        model: 'first',
        messages: [{ role: 'user', text: 'hello' }],
      },
    ]);
    expect(ui.host.textContent).toContain(reply.text);
    expect(ui.host.textContent).toContain('Cost unavailable');
    expect(ui.nodes().some((node) => ['A', 'IMG'].includes(node.tagName))).toBe(
      false,
    );
    expect(ui.props('TEXTAREA').maxLength).toBe(64 - 5 - reply.text.length);
    await ui.change('TEXTAREA', 'next');
    await ui.click('Send (paid)');
    expect(calls[1]).toMatchObject({
      messages: [
        { role: 'user', text: 'hello' },
        { role: 'assistant', text: reply.text },
        { role: 'user', text: 'next' },
      ],
    });
    expect(ui.props('BUTTON', 'Send (paid)').disabled).toBe(true);
    await ui.click('Clear chat');
    expect(ui.host.textContent).not.toContain(reply.text);
    expect(ui.props('TEXTAREA').maxLength).toBe(64);
  } finally {
    await ui.close();
  }
});

test('clear, model, agent and draft changes abort pending work and ignore obsolete replies', async () => {
  const ui = mount();
  const calls: { signal: AbortSignal; resolve(response: Response): void }[] =
    [];
  try {
    globalThis.fetch = ((_path, init) =>
      new Promise<Response>((resolve) => {
        calls.push({ signal: init?.signal as AbortSignal, resolve });
      })) as typeof fetch;
    await ui.render();
    for (const reset of [
      () => ui.click('Clear chat'),
      () => ui.change('SELECT', 'second'),
      () => ui.render('another-agent'),
      () => ui.render('another-agent', { ...draft, prompt: 'New draft' }),
    ]) {
      await ui.change('TEXTAREA', 'message');
      await ui.click('Send (paid)');
      const call = calls.at(-1)!;
      expect(call.signal.aborted).toBe(false);
      expect(ui.props('BUTTON', 'Sending…').disabled).toBe(true);
      await reset();
      expect(call.signal.aborted).toBe(true);
      await act(async () => call.resolve(Response.json(reply)));
      expect(ui.host.textContent).not.toContain(reply.text);
      expect(ui.props('TEXTAREA').value).toBe('');
    }
    expect(calls).toHaveLength(4);
  } finally {
    await ui.close();
  }
});

test('the editor gates Playground on the catalogue GET and keeps it after saving', async () => {
  const ui = mount();
  const catalogue = {
    agents: [{ id: 'crew', mode: 'interactive', definition: draft, tools: [] }],
    repositories: [],
    customTools: [],
    skills: [],
  };
  let writes = 0;
  let permitted = true;
  try {
    globalThis.fetch = (async (path, init) => {
      if (String(path).endsWith('/admin/agents')) {
        return Response.json({
          ...catalogue,
          playground: permitted
            ? { models: ['first'], maxMessages: 3, maxCharacters: 64 }
            : undefined,
        });
      }
      if (
        String(path).endsWith('/admin/agents/crew') &&
        init?.method === 'PUT'
      ) {
        writes++;
        return Response.json(catalogue);
      }
      return Response.json({ apps: [], sites: [], repositories: [] });
    }) as typeof fetch;
    await ui.renderEditor('permitted');
    await ui.click('Playground');
    expect(ui.host.textContent).toContain('Playground model');
    await act(async () => ui.props('FORM').onSubmit({ preventDefault() {} }));
    expect(writes).toBe(1);
    expect(ui.props('BUTTON', 'Playground')).toBeDefined();

    permitted = false;
    await ui.renderEditor('different-identity');
    expect(
      ui
        .nodes()
        .some(
          (node) =>
            node.tagName === 'BUTTON' && node.textContent === 'Playground',
        ),
    ).toBe(false);
    expect(ui.host.textContent).not.toContain('Playground model');
  } finally {
    await ui.close();
  }
});

test('replay keeps original answers and future turns local, sending only reviewed text on demand', async () => {
  const ui = mount();
  const requests: unknown[] = [];
  try {
    globalThis.fetch = (async (_path, init) => {
      requests.push(JSON.parse(String(init?.body)));
      return Response.json(reply);
    }) as typeof fetch;
    await ui.render();
    await ui.change('TEXTAREA', 'Preserve my input');
    await ui.click('Replay conversation');
    const history = [
      { role: 'user', text: 'first' },
      { role: 'assistant', text: 'first reply' },
    ];
    const transcript = [
      ...history,
      { role: 'user', text: 'next' },
      { role: 'assistant', text: 'original answer' },
      { role: 'user', text: 'future turn' },
    ];
    for (const bad of [
      'bad',
      JSON.stringify([{ ...history[0], metadata: 'x' }]),
      JSON.stringify(history.slice(1)),
      JSON.stringify(transcript),
    ]) {
      await ui.change('TEXTAREA', bad);
      expect(ui.host.textContent).toContain('Use a JSON array');
    }
    await ui.change('TEXTAREA', JSON.stringify(transcript.slice(0, 4)));
    await ui.click('Review turn 2');
    expect(requests).toHaveLength(0);
    expect(ui.host.textContent).toContain('original answer');
    await ui.click('Send (paid)');
    expect(requests).toEqual([
      {
        definition: draft,
        model: 'first',
        messages: [...history, { role: 'user', text: 'next' }],
      },
    ]);
    expect(ui.host.textContent).toContain(reply.text);
    await ui.click('Change turn');
    await ui.click('Review turn 1');
    await ui.click('Send (paid)');
    expect(requests[1]).toMatchObject({ messages: history.slice(0, 1) });
    await ui.click('Exit replay');
    expect(ui.props('TEXTAREA').value).toBe('Preserve my input');
    expect(ui.host.textContent).not.toContain('original answer');
  } finally {
    await ui.close();
  }
});
