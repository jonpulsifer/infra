import { expect, test } from 'bun:test';
import {
  activityTitle,
  lifecycleSection,
  turnActivity,
  wakeCopy,
} from '../../../src/web/views/mate/lib/activity.ts';
import type { ToolCall } from '../../../src/web/views/mate/lib/types.ts';

test('replays metadata in order without assuming the position of old tool calls', () => {
  const tools = [
    { id: 'sandbox', title: 'Sandbox ready', state: 'complete', afterSteps: 0 },
    {
      id: '1',
      title: '$ cd /workspace && kubectl get pods',
      state: 'complete',
      afterSteps: 2,
    },
    { id: '2', title: 'wake', state: 'complete' },
  ] as const satisfies readonly ToolCall[];
  const steps = ['Model: test', 'Ready for the check.', 'The result is clear.'];
  expect(turnActivity(tools, steps, 'The result is clear. All done.')).toEqual({
    entries: [
      { kind: 'tool', action: 'Sandbox ready', calls: [tools[0]] },
      { kind: 'update', index: 1, text: 'Ready for the check.' },
      { kind: 'tool', action: 'Inspect live state', calls: [tools[1]] },
      { kind: 'tool', action: 'Request a follow-up', calls: [tools[2]] },
    ],
    models: ['test'],
  });
});

test('does not describe arbitrary shell commands as read-only checks', () => {
  const tools: ToolCall[] = [
    { id: 'a', title: '$ gh run watch 42', state: 'in_progress' },
    { id: 'b', title: '$ gh run rerun 42', state: 'complete' },
    { id: 'c', title: '$ gh run watch 42 && git push', state: 'complete' },
    { id: 'd', title: '$ kubectl delete pod test', state: 'complete' },
  ];
  expect(
    turnActivity(tools, [], '').entries.flatMap((entry) =>
      entry.kind === 'tool' ? entry.calls.map(() => entry.action) : [],
    ),
  ).toEqual(['Check CI', 'Rerun CI', 'Run a command', 'Run a command']);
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

test('groups adjacent successes only inside one step and keeps every call in order', () => {
  const tools: ToolCall[] = [
    'complete',
    'complete',
    'complete',
    'error',
    'complete',
    'in_progress',
  ].map((state, i) => ({
    id: String(i),
    title: '$ echo hello',
    state: state as ToolCall['state'],
    afterSteps: i < 2 ? 0 : 1,
  }));
  const { entries } = turnActivity(tools, ['Checking the console'], '');
  expect(
    entries.map((entry) =>
      entry.kind === 'tool' ? entry.calls.map((call) => call.id) : entry.text,
    ),
  ).toEqual([['0', '1'], 'Checking the console', ['2'], ['3'], ['4'], ['5']]);
  expect(activityTitle(entries, true)).toBe('Checking the console');
  expect(activityTitle(entries, false)).toBe('6 actions in 5 steps');
});

test('describes subagent, worktree, and handoff tool calls clearly', () => {
  const tools: ToolCall[] = [
    { id: '1', title: 'subagent (researcher): scan auth', state: 'complete' },
    {
      id: '2',
      title: 'subagent (reviewer): diff review',
      state: 'complete',
      subagent: {
        id: '1-rev',
        role: 'reviewer',
        model: 'opencode-go/qwen3.8-max',
        isolation: 'shared',
        status: 'done',
      },
    },
    { id: '3', title: 'subagent message 1-rev', state: 'complete' },
    { id: '4', title: 'subagent wait (all)', state: 'complete' },
    { id: '5', title: 'worktree integrate 2-fix-tests', state: 'complete' },
    { id: '6', title: 'handoff: resume on clean context', state: 'complete' },
  ];
  expect(
    turnActivity(tools, [], '').entries.flatMap((entry) =>
      entry.kind === 'tool' ? entry.calls.map(() => entry.action) : [],
    ),
  ).toEqual([
    'Delegate subagent',
    'Subagent: reviewer',
    'Delegate subagent',
    'Delegate subagent',
    'Manage worktree',
    'Context handoff',
  ]);
});
