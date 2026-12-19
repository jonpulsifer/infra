import { expect, test } from 'bun:test';
import {
  agentBlockPatch,
  agentBlockValues,
  changedBlockFields,
  linkedBlockPatch,
  matchesBlock,
} from '../src/index.ts';

test('snapshots omit absent fields, while selected resets explicitly clear them', () => {
  const source = {
    id: 'example',
    definition: {
      prompt: 'Published',
      persona: undefined,
      links: {
        instructions: { source: 'other', base: { prompt: 'Upstream' } },
      },
      tools: ['write'],
      githubPolicy: { mode: 'all' },
    },
  };
  const values = agentBlockValues('instructions', source.definition);
  expect(values).toStrictEqual({ prompt: 'Published' });
  expect(agentBlockPatch({ kind: 'instructions', values })).toStrictEqual({
    prompt: 'Published',
    persona: undefined,
  });
  const links = { instructions: { source: 'example', base: values } };
  expect(
    linkedBlockPatch({}, 'instructions', source, ['persona']),
  ).toStrictEqual({
    persona: undefined,
    links,
  });
  expect(linkedBlockPatch({}, 'instructions', source, [])).toStrictEqual({
    links,
  });
});

test('nested keys compare by value across JSON round trips without conflating null, false or empty text with absence', () => {
  const base = {
    defaultModel: null,
    delegationFlow: '',
    subagentDefaults: {
      reviewer: { maxTurns: 4, instructions: undefined, model: 'test' },
    },
  };
  const source = {
    ...base,
    subagentDefaults: { reviewer: { model: 'test', maxTurns: 4 } },
  };
  expect(matchesBlock('model-delegation', base, source)).toBe(true);
  expect(changedBlockFields('model-delegation', base, source)).toEqual([]);
  expect(changedBlockFields('model-delegation', base, {})).toEqual([
    'defaultModel',
    'delegationFlow',
    'subagentDefaults',
  ]);
  expect(
    changedBlockFields('communication', { webNarration: false }, {}),
  ).toEqual(['webNarration']);
  expect(matchesBlock('communication', { webNarration: false }, {})).toBe(
    false,
  );
});

test('editing nested draft values cannot mutate the pin or the source', () => {
  const source = {
    id: 'example',
    definition: { communication: { toolLabels: true } },
  };
  const patch = linkedBlockPatch({}, 'communication', source);
  patch.communication!.toolLabels = false;
  expect(source.definition.communication.toolLabels).toBe(true);
  source.definition.communication.toolLabels = false;
  expect(patch.links.communication?.base).toStrictEqual({
    communication: { toolLabels: true },
  });
});
