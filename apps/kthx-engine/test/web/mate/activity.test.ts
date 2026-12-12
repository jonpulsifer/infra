import { expect, test } from 'bun:test';
import {
  lifecycleSection,
  turnActivity,
  wakeCopy,
} from '../../../src/web/views/mate/lib/activity.ts';
import type { ToolCall } from '../../../src/web/views/mate/lib/types.ts';

test('groups consecutive work without losing chronological order or failures', () => {
  const tools = [
    { id: 'sandbox', title: 'Sandbox ready', state: 'complete' },
    {
      id: '1',
      title: '$ cd /workspace && kubectl get pods',
      state: 'complete',
    },
    { id: '2', title: '$ flux get helmrelease', state: 'error' },
    { id: '3', title: 'edit release.yaml', state: 'complete' },
    { id: '4', title: '$ kubectl get pods', state: 'in_progress' },
    { id: '5', title: 'wake', state: 'complete' },
  ] as const satisfies readonly ToolCall[];
  expect(turnActivity(tools)).toEqual({
    infrastructure: [tools[0]],
    wakes: [tools[5]],
    phases: [
      { label: 'Inspect live state', calls: tools.slice(1, 3) },
      { label: 'Make changes', calls: [tools[3]] },
      { label: 'Inspect live state', calls: [tools[4]] },
    ],
  });
});

test('only lifecycle notices get a dedicated heading', () => {
  expect(lifecycleSection('⏰ checking back at noon')).toBe('Wake timer');
  expect(lifecycleSection('🔄 mate restarted mid-turn')).toBe('Infrastructure');
  expect(lifecycleSection('⚠️ the agent hit an error')).toBeNull();
});

test('puts the check result first and keeps the follow-up in details', () => {
  expect(wakeCopy('⏰ PR #6785 at 657d452: 4 success\nCheck CI')).toEqual({
    summary: 'Follow-up started: 4 GitHub Actions runs passed for #6785',
    detail: 'Commit: 657d452\nCheck CI',
  });
});

test('does not imply mixed workflow results all passed', () => {
  expect(
    wakeCopy('⏰ PR #42 at 657d452: 1 success, 1 failure (Test)\nCheck CI'),
  ).toEqual({
    summary: 'Follow-up started: GitHub Actions finished for #42',
    detail:
      'Commit: 657d452\nWorkflow results: 1 success, 1 failure (Test)\nCheck CI',
  });
});
