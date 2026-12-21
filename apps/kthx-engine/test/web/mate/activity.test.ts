import { expect, test } from 'bun:test';
import {
  activityNote,
  activityReport,
  lifecycleSection,
  matchesAction,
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
    summary: 'Follow-up started: #6785 · 4 runs passed',
    detail: 'Commit: 657d452\nCheck CI',
  });
});

test('does not imply mixed workflow results all passed', () => {
  expect(
    wakeCopy('⏰ PR #42 at 657d452: 1 success, 1 failure (Test)\nCheck CI'),
  ).toEqual({
    summary: 'Follow-up started: #42 · 1 success, 1 failure',
    detail: 'Commit: 657d452\nWorkflows to check: Test\nCheck CI',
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
  expect(activityNote(activityReport(entries, true), true).text).toBe(
    'Checking the console',
  );
  expect(activityNote(activityReport(entries, false), false).text).toBe(
    'Outcome unknown',
  );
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
        model: 'aperture/gpt-6-luna',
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

test('a named progress step groups different tools without losing any action or its position', () => {
  const tools: ToolCall[] = [
    { id: '1', title: 'read player.ts', state: 'complete', afterSteps: 1 },
    { id: '2', title: 'edit player.ts', state: 'complete', afterSteps: 1 },
    {
      id: '3',
      title: '$ bun test',
      state: 'error',
      failure: 'failed',
      diagnostic: 'Process exited with code 2.',
      afterSteps: 2,
    },
    {
      id: '4',
      title: '$ bun test',
      state: 'complete',
      retryOf: ['3'],
      afterSteps: 2,
      tests: { passed: 5, failed: 0, skipped: 1 },
    },
    { id: '5', title: 'read file', state: 'complete' },
  ];
  const { entries } = turnActivity(
    tools,
    ['Update the player', 'Test playback'],
    '',
  );
  const report = activityReport(entries, false);
  expect(
    report.tasks.map((t) => [t.title, t.calls.map((c) => c.call.id)]),
  ).toEqual([
    ['Update the player', ['1', '2']],
    ['Test playback', ['3', '4']],
    [undefined, ['5']],
  ]);
  expect(activityNote(report, false).text).toBe('Passed on retry');
  expect(report.recovered[0]?.proof?.number).toBe(4);
  expect(report.unresolved).toHaveLength(0);
  for (const [query, ids] of [
    ['player.ts', [1, 2]],
    ['Test playback', [3, 4]],
    ['CODE 2', [3]],
    ['5 passed', [4]],
    ['recovered', [3]],
    ['bun test', [3, 4]],
    ['', [1, 2, 3, 4, 5]],
  ] as const)
    expect(
      report.attempts
        .filter((row) => matchesAction(row, query))
        .map((c) => c.number),
    ).toEqual([...ids]);
});

test('never treats a similar title, interruption, unknown result, or different successful tool as recovery', () => {
  const base = {
    title: '$ bun test',
    state: 'error',
    failure: 'failed',
  } as const;
  const { entries } = turnActivity(
    [
      { ...base, id: 'a' },
      { id: 'b', title: base.title, state: 'complete' },
      { ...base, id: 'c', failure: 'interrupted' },
      { ...base, id: 'd', failure: 'unknown' },
      {
        id: 'e',
        title: base.title,
        state: 'complete',
        retryOf: ['c', 'd', 'later'],
      },
      { id: 'f', title: '$ git push', state: 'complete', retryOf: ['a'] },
      { ...base, id: 'later' },
    ],
    [],
    '',
  );
  const report = activityReport(entries, false);
  expect(report.recovered).toHaveLength(0);
  expect(report.unresolved.map((c) => c.call.id)).toEqual([
    'a',
    'c',
    'd',
    'later',
  ]);
});

test('uses the running action label rather than an unrelated step across model switches', () => {
  const task = 'Checking the rollout';
  const call = {
    id: '1',
    title: '$ kubectl get pods',
    state: 'in_progress',
  } as const;
  const steps = [task, 'Model: second', task];
  const note = (afterSteps?: number, reply = '') =>
    activityNote(
      activityReport(
        turnActivity([{ ...call, afterSteps }], steps, reply).entries,
        true,
      ),
      true,
    ).text;
  expect(note(1)).toBe(task);
  expect(note(3)).toBe(task);
  expect(note(2)).toBe('Inspect live state');
  expect(note(3, task)).toBe('Inspect live state');
  expect(note()).toBe('Inspect live state');
  const shell = turnActivity([{ ...call, afterSteps: 1 }], [call.title], '');
  expect(activityNote(activityReport(shell.entries, true), true).text).toBe(
    'Inspect live state',
  );
});

test('only reports combined time with complete timings and prioritizes unresolved evidence', () => {
  const call = {
    id: '1',
    title: '$ bun test',
    state: 'complete',
    durationMs: 510,
  } as const;
  const note = (last: ToolCall) =>
    activityNote(
      activityReport(turnActivity([call, last], [], '').entries, false),
      false,
    ).text;
  const other = { ...call, id: '2' };
  expect(note(other)).toBe('1.0s');
  expect(note({ ...other, durationMs: undefined })).toBeUndefined();
  expect(note({ ...other, state: 'error', failure: 'interrupted' })).toBe(
    'Outcome unknown',
  );
  expect(
    note({
      ...other,
      state: 'error',
      failure: 'failed',
      tests: { passed: 1, failed: 2, skipped: 0 },
    }),
  ).toBe('2 tests failed');
});

test('pending wake counts down while history keeps Atlantic time', () => {
  const iso = '2026-12-22T09:20:00.000Z';
  const text = '⏰ checking back at ' + iso;
  for (const [minutes, label] of [
    [2880, 'in 2 days'],
    [1440, 'in 1 day'],
    [120, 'in 2 hours'],
    [60, 'in 1 hour'],
    [5, 'in 5 minutes'],
    [1, 'in 1 minute'],
    [0.5, 'in less than a minute'],
    [0, 'soon'],
  ] as const) {
    expect(wakeCopy(text, Date.parse(iso) - minutes * 60000).summary).toBe(
      'Checking back ' + label,
    );
  }
  expect(wakeCopy(text).summary).toContain('05:20 Atlantic');
  expect(
    wakeCopy(
      '⏰ watching PR #7; checking back when its checks finish, or at ' + iso,
      Date.parse(iso) - 300000,
    ).summary,
  ).toContain('Checking back in 5 minutes');
});
