import { expect, test } from 'bun:test';
import {
  agentBlockPatch,
  agentBlockSchema,
  agentBlockValues,
} from '@repo/agent-blocks';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { AgentLinkedBlocks } from '../../src/web/views/mate/agent-linked-blocks.tsx';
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
    const block = agentBlockSchema.parse({
      version: 1,
      kind,
      name: 'Reusable block',
      values: agentBlockValues(kind, draft),
    });
    expect<Record<string, unknown>>(block).toEqual({
      version: 1,
      kind,
      name: 'Reusable block',
      values: cases[kind],
    });
    expect(agentBlockSchema.parse(JSON.parse(JSON.stringify(block)))).toEqual(
      block,
    );
  }
});

test('block schema rejects malformed and out-of-contract values', () => {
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
    expect(() => agentBlockSchema.parse(bad)).toThrow();
  }
});

test('applying a block replaces its settings, including unset defaults, but preserves other fields', () => {
  const block = agentBlockSchema.parse({
    version: 1,
    name: 'Reset',
    kind: 'model-delegation',
    values: {},
  });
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
  };
}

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

test('reviews existing pins without creating links or adopting local overrides by default', async () => {
  const dom = installDomShim();
  const container = dom.document.createElement('div');
  const root = createRoot(container as unknown as Element);
  const pinned = {
    ...draft,
    ...linkedBlockPatch(draft, 'communication', initialSource),
  };
  let current = {
    ...pinned,
    ...linkedBlockPatch(pinned, 'instructions', initialSource),
  };
  let source = initialSource;
  const calls: Partial<AgentDefinition>[] = [];
  const render = () =>
    root.render(
      <AgentLinkedBlocks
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
  try {
    await act(render);
    expect(button('Preview roster block')).toBeUndefined();
    expect(button('Link to roster source in draft')).toBeUndefined();
    expect(calls).toEqual([]);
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
