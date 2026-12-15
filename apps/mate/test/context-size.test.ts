import { expect, test } from 'bun:test';
import { Type } from 'typebox';
import { inputSizes } from '../src/context-size.ts';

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
