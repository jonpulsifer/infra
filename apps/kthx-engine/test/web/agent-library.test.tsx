import { expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { AgentLibrary } from '../../src/web/views/mate/agent-library.tsx';
import {
  agentBlockPatch,
  makeAgentBlock,
  readAgentBlock,
} from '../../src/web/views/mate/lib/agent-blocks.ts';
import type { AgentDefinition } from '../../src/web/views/mate/lib/types.ts';
import { type FakeNode, installDomShim } from '../harness/dom.ts';

const draft: AgentDefinition = {
  prompt: 'Original prompt',
  persona: 'Original persona',
  displayName: 'Private identity',
  defaultModel: 'default',
  subagentDefaults: { researcher: { routing: 'fast', maxTurns: 3 } },
  tools: ['private-tool'],
  skills: ['private-skill'],
  repositories: [{ name: 'private/repo', access: 'read-write' }],
  setup: 'private setup',
  communication: { progress: 'milestones', toolLabels: false },
};

test('round-trips each named block with only its own fields', () => {
  const cases = {
    instructions: { prompt: 'Original prompt', persona: 'Original persona' },
    'model-delegation': {
      defaultModel: 'default',
      subagentDefaults: { researcher: { routing: 'fast', maxTurns: 3 } },
    },
    communication: {
      communication: { progress: 'milestones', toolLabels: false },
    },
  } as const;
  for (const kind of [
    'instructions',
    'model-delegation',
    'communication',
  ] as const) {
    const block = makeAgentBlock(kind, 'Reusable block', draft);
    expect<Record<string, unknown>>(block).toEqual({
      version: 1,
      kind,
      name: 'Reusable block',
      values: cases[kind],
    });
    expect(readAgentBlock(JSON.stringify(block))).toEqual(block);
  }
});

test('rejects malformed and out-of-contract imports', () => {
  const base = {
    version: 1,
    kind: 'instructions',
    name: 'Block',
    values: { prompt: 'Use plain text' },
  };
  for (const bad of [
    null,
    [base],
    { ...base, version: 2 },
    { ...base, identityEmail: 'private@example.test' },
    { ...base, kind: 'tools' },
    { ...base, name: ' ' },
    { ...base, values: {} },
    { ...base, values: { prompt: 1 } },
    { ...base, values: { ...base.values, setup: '' } },
    { ...base, values: { ...base.values, repositories: [] } },
    {
      ...base,
      kind: 'communication',
      values: { communication: { toolLabels: 'false' } },
    },
    {
      ...base,
      kind: 'communication',
      values: { communication: { displayName: 'Other' } },
    },
    {
      ...base,
      kind: 'model-delegation',
      values: { subagentDefaults: { admin: {} } },
    },
    {
      ...base,
      kind: 'model-delegation',
      values: { subagentDefaults: { planner: { maxTurns: 81 } } },
    },
    {
      ...base,
      kind: 'model-delegation',
      values: {
        subagentDefaults: { planner: { model: 'x', routing: 'fast' } },
      },
    },
  ]) {
    expect(() => readAgentBlock(JSON.stringify(bad))).toThrow();
  }
  expect(() => readAgentBlock('{')).toThrow();
  expect(() => readAgentBlock(' '.repeat(512_001))).toThrow();
});

test('applying a block replaces its settings, including unset defaults, but preserves other fields', () => {
  const block = readAgentBlock(
    '{"version":1,"name":"Reset","kind":"model-delegation","values":{}}',
  );
  const next = { ...draft, ...agentBlockPatch(block) };
  expect(next.defaultModel).toBeUndefined();
  expect(next.subagentDefaults).toBeUndefined();
  expect(next.repositories).toBe(draft.repositories);
  expect(next.tools).toBe(draft.tools);
  expect(next.displayName).toBe(draft.displayName);
  expect(next.communication).toBe(draft.communication);
});

function descendants(node: FakeNode): FakeNode[] {
  return [node, ...node.childNodes.flatMap(descendants)];
}

function props(node: FakeNode) {
  const key = Object.keys(node).find((name) =>
    name.startsWith('__reactProps$'),
  )!;
  return Reflect.get(node, key) as {
    onClick(): void;
    onChange(event: { target: { value: string } }): void;
  };
}

test('roster and import previews require explicit apply and render text literally', async () => {
  const dom = installDomShim();
  const container = dom.document.createElement('div');
  const root = createRoot(container as unknown as Element);
  const calls: Partial<AgentDefinition>[] = [];
  const source = {
    ...draft,
    persona: undefined,
    prompt: '<script>literal</script>',
  };
  const button = (text: string) =>
    descendants(container).find(
      (node) => node.tagName === 'BUTTON' && node.textContent === text,
    )!;
  const select = () =>
    descendants(container).filter((node) => node.tagName === 'SELECT')[1]!;
  const textarea = () =>
    descendants(container).find((node) => node.tagName === 'TEXTAREA')!;
  try {
    await act(() =>
      root.render(
        <AgentLibrary
          draft={draft}
          change={(patch) => calls.push(patch)}
          agents={[
            { id: 'known', mode: 'test', tools: [], definition: source },
          ]}
        />,
      ),
    );
    await act(() => props(select()).onChange({ target: { value: 'known' } }));
    await act(() => props(button('Preview roster copy')).onClick());
    expect(container.textContent).toContain('Before');
    expect(container.textContent).toContain('Original prompt');
    expect(container.textContent).toContain('After');
    expect(container.textContent).toContain('<script>literal</script>');
    expect(
      descendants(container).some((node) => node.tagName === 'SCRIPT'),
    ).toBe(false);
    expect(calls).toEqual([]);
    await act(() => props(button('Apply to draft')).onClick());
    expect(calls).toEqual([{ prompt: source.prompt, persona: undefined }]);

    await act(() =>
      props(textarea()).onChange({
        target: {
          value:
            '{"version":1,"name":"Quiet","kind":"communication","values":{"communication":{"progress":"none"}}}',
        },
      }),
    );
    await act(() => props(button('Preview JSON import')).onClick());
    expect(container.textContent).toContain('Quiet');
    expect(calls).toHaveLength(1);
    await act(() => props(button('Apply to draft')).onClick());
    expect(calls[1]).toEqual({
      communication: { progress: 'none' },
      webNarration: undefined,
    });
  } finally {
    await act(() => root.unmount());
    dom.restore();
  }
});
