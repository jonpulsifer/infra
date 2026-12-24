import { expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  AgentEvals,
  parseEvalSuite,
  runEvalCase,
  serializeEvalSuite,
} from '../../src/web/views/mate/agent-evals.tsx';
import { ApiError } from '../../src/web/views/mate/lib/api.ts';
import type { AgentDefinition } from '../../src/web/views/mate/lib/types.ts';

import { type FakeNode, installDomShim } from '../harness/dom.ts';

const entry = {
  name: 'discord-chat',
  channel: 'discord',
  requester: 'mock',
  expect: 'same',
} as const;
const suite = { version: 1 as const, cases: [entry] };
const live: AgentDefinition = {
  prompt: 'saved prompt',
  setup: '',
  tools: null,
  skills: null,
  repositories: [],
};
const draft = { ...live, prompt: 'unsaved prompt' };
const section = {
  tier: 1,
  title: 'Identity',
  source: 'Agent',
  text: 'assembled prompt',
};

test('suite JSON round trips only the versioned case settings', () => {
  const decorated = {
    ...suite,
    cases: [{ ...entry, prompt: 'private input', results: [section] }],
  };
  const json = serializeEvalSuite(decorated);
  expect(parseEvalSuite(json)).toEqual(suite);
  expect(json).not.toContain('private input');
  expect(json).not.toContain(section.text);
});

test('import rejects invalid, oversized, ambiguous and unsupported suites', () => {
  for (const value of [
    'not json',
    ' '.repeat(8193),
    JSON.stringify({ ...suite, version: 2 }),
    JSON.stringify({ ...suite, extra: true }),
    JSON.stringify({ ...suite, cases: [] }),
    JSON.stringify({
      ...suite,
      cases: Array.from({ length: 13 }, (_, index) => ({
        ...entry,
        name: `test-${index}`,
      })),
    }),
    JSON.stringify({ ...suite, cases: [entry, entry] }),
    ...[
      { name: 'a'.repeat(49) },
      { channel: 'voice' },
      { requester: 'Alice' },
      { expect: 'pass' },
      { text: 'secret' },
    ].map((patch) =>
      JSON.stringify({ ...suite, cases: [{ ...entry, ...patch }] }),
    ),
  ])
    expect(() => parseEvalSuite(value)).toThrow();
});

test('sends both definitions with identical fixed inputs and compares actual preview text', async () => {
  const calls: unknown[] = [];
  const result = await runEvalCase(
    'crew',
    live,
    draft,
    entry,
    async (...args) => {
      calls.push(args);
      return [
        {
          ...section,
          text: args[1] === live ? 'live preview' : 'draft preview',
        },
      ];
    },
  );
  expect(calls).toEqual([
    ['crew', live, 'discord', 'Eval requester'],
    ['crew', draft, 'discord', 'Eval requester'],
  ]);
  expect(result).toEqual({
    kind: 'fail',
    firstChange: 1,
    liveCount: 1,
    draftCount: 1,
  });
});

test('equal assembled sections can pass despite definition edits; changes in order, metadata or count also count', async () => {
  const second = { ...section, title: 'Policy' };
  const sections = [section, second];
  expect(
    await runEvalCase('crew', live, draft, entry, async () =>
      sections.map((part) => ({ ...part })),
    ),
  ).toMatchObject({ kind: 'pass', firstChange: 0 });
  for (const [changed, firstChange] of [
    [[second, section], 1],
    [[section, { ...second, source: 'Shared' }], 2],
    [[section], 2],
  ] as const) {
    const result = await runEvalCase(
      'crew',
      live,
      draft,
      { ...entry, requester: 'none', expect: 'different' },
      async (_, definition, _channel, requester) => {
        expect(requester).toBeNull();
        return definition === live ? sections : [...changed];
      },
    );
    expect(result).toMatchObject({ kind: 'pass', firstChange });
  }
});

test('preview failures are actionable, side-specific and cannot pass an expected difference', async () => {
  const result = await runEvalCase(
    'crew',
    live,
    draft,
    { ...entry, expect: 'different' },
    async (_, definition) => {
      if (definition === draft) throw new ApiError(400, 'private input');
      return [section];
    },
  );
  expect(result).toEqual({
    kind: 'error',
    messages: [
      'Draft definition was rejected. Check its agent settings and retry.',
    ],
  });
  expect(
    await runEvalCase('crew', live, draft, entry, async () => [
      { ...section, tier: Number.NaN },
    ]),
  ).toMatchObject({ kind: 'error' });
});

test('without a saved baseline the view explains the limit and disables the run button', () => {
  const html = renderToStaticMarkup(<AgentEvals id="crew" draft={draft} />);
  expect(html).toContain('Save the agent to establish a live baseline.');
  expect(html).toMatch(/<button[^>]+disabled[^>]*>Run suite<\/button>/);
  expect(html).toContain('Import / export suite');
  expect(html).not.toContain(draft.prompt);
});

test('a draft edit drops completed results and stops an obsolete run after its in-flight pair', async () => {
  const dom = installDomShim();
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const originalFetch = globalThis.fetch;
  let unblock = () => {};
  const paused = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  let pause = false;
  let calls = 0;
  function nodes(node: FakeNode): FakeNode[] {
    return [node, ...node.childNodes.flatMap(nodes)];
  }
  const render = (definition: AgentDefinition) =>
    act(async () => {
      root.render(<AgentEvals id="crew" draft={definition} live={live} />);
    });
  const start = () =>
    act(async () => {
      const button = nodes(host).find(
        (node) => node.tagName === 'BUTTON' && node.textContent === 'Run suite',
      )!;
      const key = Object.keys(button).find((name) =>
        name.startsWith('__reactProps$'),
      )!;
      const props = Reflect.get(button, key) as { onClick(): Promise<void> };
      void props.onClick();
    });
  try {
    globalThis.fetch = (async (path, init) => {
      expect(String(path)).toEndWith('/agents/crew/preview');
      expect(init?.method).toBe('POST');
      calls++;
      if (pause) await paused;
      return Response.json([section]);
    }) as typeof fetch;
    await render(draft);
    await start();
    expect(host.textContent).toContain('3 passed');
    expect(calls).toBe(6);

    await render(live);
    expect(host.textContent).not.toContain('3 passed');
    pause = true;
    await start();
    expect(host.textContent).toContain('Running: 0 of 3 complete');
    await render(draft);
    await act(async () => unblock());
    expect(calls).toBe(8);
    expect(host.textContent).toContain('3 cases ready');
    expect(host.textContent).not.toContain('Sections match exactly');
  } finally {
    unblock();
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    dom.restore();
  }
});

test('visual editor adds, validates, edits and removes bounded cases', async () => {
  const dom = installDomShim();
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  function nodes(node: FakeNode): FakeNode[] {
    return [node, ...node.childNodes.flatMap(nodes)];
  }
  function props(node: FakeNode) {
    const key = Object.keys(node).find((name) =>
      name.startsWith('__reactProps$'),
    )!;
    return Reflect.get(node, key) as {
      onChange(event: { target: { value: string } }): void;
      onClick(): void;
    };
  }
  const click = (label: string) =>
    act(async () =>
      props(
        nodes(host).find(
          (node) => node.tagName === 'BUTTON' && node.textContent === label,
        )!,
      ).onClick(),
    );
  const change = (selector: (node: FakeNode) => boolean, value: string) =>
    act(async () =>
      props(nodes(host).find(selector)!).onChange({ target: { value } }),
    );
  const picker = (node: FakeNode) =>
    node.tagName === 'SELECT' && node.textContent?.includes('web-chat');
  const name = (node: FakeNode) => node.tagName === 'INPUT';
  const expectField = (node: FakeNode) =>
    node.tagName === 'SELECT' && !!node.getAttribute('id')?.endsWith('-expect');
  try {
    await act(async () =>
      root.render(<AgentEvals id="crew" live={live} draft={draft} />),
    );
    await change((node) => !!picker(node), '-1');
    await change(name, 'web-chat');
    await click('Add case');
    expect(host.textContent).toContain('That case name is already in use');
    await change(name, 'web-regression');
    await change(expectField, 'different');
    await click('Add case');
    expect(host.textContent).toContain('4 cases ready');
    expect(host.textContent).toContain('Expect a difference');
    await change(name, 'renamed');
    await click('Save case');
    expect(host.textContent).toContain('renamed');
    expect(host.textContent).not.toContain('web-regression');
    await click('Remove case');
    expect(host.textContent).toContain('3 cases ready');
  } finally {
    await act(async () => root.unmount());
    dom.restore();
  }
});
