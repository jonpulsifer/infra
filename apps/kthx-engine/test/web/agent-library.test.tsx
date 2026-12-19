import { expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { AgentLibrary } from '../../src/web/views/mate/agent-library.tsx';
import {
  agentBlockPatch,
  makeAgentBlock,
  readAgentBlock,
} from '../../src/web/views/mate/lib/agent-blocks.ts';
import {
  linkedSetting,
  linksForReview,
} from '../../src/web/views/mate/lib/agent-link-status.ts';
import {
  blockImpacts,
  linkedBlockPatch,
} from '../../src/web/views/mate/lib/agent-links.ts';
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

function rosterAgent(id: string, definition: AgentDefinition) {
  return { id, definition, mode: 'test', tools: [] };
}

const initialSource = rosterAgent('source', {
  ...draft,
  prompt: 'Pinned prompt',
  persona: 'Pinned persona',
});
const updatedSource = rosterAgent('source', {
  ...draft,
  prompt: 'Updated prompt',
  persona: undefined,
});

test('reports only changed whitelisted fields of live direct links', () => {
  const linked = {
    ...draft,
    ...linkedBlockPatch(draft, 'instructions', initialSource),
  };
  const indirect = {
    ...draft,
    ...linkedBlockPatch(draft, 'instructions', rosterAgent('linked', linked)),
  };
  const agents = [
    initialSource,
    rosterAgent('linked', linked),
    rosterAgent('indirect', indirect),
  ];
  expect(blockImpacts('source', updatedSource.definition, agents)).toEqual([
    { id: 'linked', kind: 'instructions', fields: ['prompt', 'persona'] },
  ]);
  expect(
    blockImpacts(
      'source',
      { ...initialSource.definition, setup: 'changed' },
      agents,
    ),
  ).toEqual([]);
  expect(blockImpacts('missing', draft, agents)).toEqual([]);
});

test('links following preview and reviews removals without adopting local overrides by default', async () => {
  const dom = installDomShim();
  const container = dom.document.createElement('div');
  const root = createRoot(container as unknown as Element);
  let current = {
    ...draft,
    ...linkedBlockPatch(draft, 'communication', initialSource),
  };
  let source = initialSource;
  const calls: Partial<AgentDefinition>[] = [];
  const render = () =>
    root.render(
      <AgentLibrary
        agentId="self"
        draft={current}
        change={(patch) => {
          calls.push(patch);
          current = { ...current, ...patch };
          render();
        }}
        agents={[source, rosterAgent('self', draft)]}
      />,
    );
  const button = (text: string) =>
    descendants(container).find(
      (node) => node.tagName === 'BUTTON' && node.textContent === text,
    );
  const click = (text: string) => act(() => props(button(text)!).onClick());
  const choose = (value: string) =>
    act(() =>
      props(
        descendants(container).filter((node) => node.tagName === 'SELECT')[1]!,
      ).onChange({ target: { value } }),
    );
  try {
    await act(render);
    await choose('self');
    await click('Preview roster block');
    expect(button('Link to roster source in draft')).toBeUndefined();
    await choose('source');
    await click('Preview roster block');
    expect(calls).toEqual([]);
    await click('Link to roster source in draft');
    expect(current.links?.instructions).toEqual({
      source: 'source',
      base: { prompt: 'Pinned prompt', persona: 'Pinned persona' },
    });
    current = { ...current, prompt: 'My override' };
    source = updatedSource;
    await act(render);
    expect(container.textContent).toContain('Source changed');
    expect(container.textContent).toContain('Local overrides: prompt');
    await click('Review linked block');
    expect(container.textContent).toContain('Updated prompt');
    expect(container.textContent).toContain('Unset');
    await click('Apply review to draft');
    expect(current.prompt).toBe('My override');
    expect(current.persona).toBeUndefined();
    expect(current.links?.instructions?.base).toStrictEqual({
      prompt: 'Updated prompt',
    });
    expect(current.links?.communication?.source).toBe('source');
    await click('Review linked block');
    await click('Reset block to source');
    expect(current.prompt).toBe('Updated prompt');
    source = rosterAgent('replacement', draft);
    await act(render);
    expect(container.textContent).toContain('Source missing');
    await act(() => props(button('Unlink and keep values')!).onClick());
    expect(current.prompt).toBe('Updated prompt');
    expect(current.links?.instructions).toBeUndefined();
    expect(current.links?.communication?.source).toBe('source');
  } finally {
    await act(() => root.unmount());
    dom.restore();
  }
});

test('selective adoption applies only selected fields while refreshing the full pin', () => {
  const pinned = {
    ...draft,
    ...linkedBlockPatch(draft, 'instructions', initialSource),
  };
  for (const local of [pinned, { ...pinned, persona: 'My override' }]) {
    const next = {
      ...local,
      ...linkedBlockPatch(local, 'instructions', updatedSource, ['prompt']),
    };
    expect(next.prompt).toBe('Updated prompt');
    expect(next.persona).toBe(local.persona);
    expect(next.links?.instructions?.base).toStrictEqual({
      prompt: 'Updated prompt',
    });
    const reloaded = JSON.parse(JSON.stringify(next));
    expect(linkedSetting('persona', reloaded)).toEqual({
      source: 'source',
      overridden: true,
    });
    expect(linkedSetting('prompt', reloaded)).toEqual({
      source: 'source',
      overridden: false,
    });
    expect(
      linksForReview([updatedSource, rosterAgent('self', reloaded)]).size,
    ).toBe(0);
  }
  expect(initialSource.definition.prompt).toBe('Pinned prompt');
  expect(updatedSource.definition.links).toBeUndefined();
});
