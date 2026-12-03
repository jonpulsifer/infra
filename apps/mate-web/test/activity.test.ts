import { expect, test } from 'bun:test';
import { groupActivity } from '../src/lib/activity.ts';
import type { ToolCall } from '../src/lib/types.ts';

test('live and archived calls share summaries and retain their redacted details', () => {
  const calls: ToolCall[] = [
    { id: '1', title: 'read docs/index.md', state: 'complete' },
    { id: '2', title: '$ gh run list', state: 'in_progress' },
    { id: '3', title: '$ cat [redacted]', state: 'error' },
    { id: '4', title: 'unknown_tool', state: 'complete' },
  ];
  const groups = groupActivity(calls);
  expect([...groups.keys()]).toEqual([
    'File reading',
    'GitHub workflows',
    'Tool activity',
  ]);
  expect(groups.get('File reading')).toEqual([calls[0], calls[2]]);
});
