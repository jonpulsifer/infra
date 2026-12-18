import { expect, test } from 'bun:test';
import { Type } from 'typebox';
import { inputSizes, inspectInput } from '../src/context-size.ts';

test('attributes only active schemas and keeps preferences out of session', () => {
  const tool = {
    name: 'forecast',
    description: 'weather',
    parameters: Type.Object({}),
  };
  const rows = inputSizes(
    {
      tools: [{ ...tool, name: 'old' }],
      messages: [
        {
          role: 'system',
          timestamp: 0,
          content: 'base',
          toolsAdded: [tool],
          toolsRemoved: [{ name: 'old' }],
        },
        { role: 'user', content: 'rain?', timestamp: 0 },
      ],
    },
    [{ name: 'weather', online: true, tools: ['forecast'] }],
    'note',
  );
  expect(Object.fromEntries(rows.map((r) => [r.label, r.tokens]))).toEqual({
    'MCP · weather': Math.ceil(JSON.stringify(tool).length / 4),
    'Other tools': 0,
    Prompt: 2,
    'Session incl. tool results': 2,
  });
});

test('only the matching active prompt can supply facts; tool availability follows the final registry', () => {
  const tool = {
    name: 'bash',
    description: 'sensitive',
    parameters: Type.Object({}),
  };
  const facts = {
    tiers: [1, 2, 5],
    skills: 0,
    repositoryInstructions: 0,
    repositorySkills: 0,
    agentMemory: false,
    sharedMemory: false,
    customPersona: false,
    agentInstructions: true,
  };
  const context = {
    tools: [tool],
    messages: [
      {
        role: 'system' as const,
        timestamp: 0,
        content: '',
        sections: { mate: 'first' },
      },
      {
        role: 'system' as const,
        timestamp: 1,
        content: '',
        sections: { mate: 'last' },
        toolsRemoved: [{ name: 'bash' }],
        toolsAdded: [{ ...tool, name: 'subagent_run' }],
      },
    ],
  };
  expect(
    inspectInput(context, [], null, { prompt: 'first', facts }).inspector,
  ).toBeUndefined();
  expect(
    inspectInput(context, [], null, { prompt: 'last', facts }).inspector,
  ).toEqual({ ...facts, tools: 1, shell: false, delegation: true });
});
