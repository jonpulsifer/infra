import { describe, expect, test } from 'bun:test';
import {
  asSubagent,
  emptyView,
  isRunning,
  loaded,
  parseEvent,
  reduce,
  refetched,
  subagentUsageLabel,
  type ThreadEvent,
  type ThreadView,
  upsertSubagent,
} from '../../../src/web/views/mate/lib/events.ts';
import type {
  Message,
  SubagentSummary,
} from '../../../src/web/views/mate/lib/types.ts';

const message = (over: Partial<Message> & { id: string }): Message => ({
  role: 'user',
  author: 'jonathan',
  text: '',
  tools: [],
  steps: [],
  outcome: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  ...over,
});

function replay(view: ThreadView, frames: [string, unknown][]): ThreadView {
  return frames.reduce((current, [type, data]) => {
    const event = parseEvent(type, JSON.stringify(data));
    if (!event) throw new Error(`unparsed ${type}`);
    return reduce(current, event);
  }, view);
}

describe('a turn over the event stream', () => {
  const question = message({ id: 'm1', text: 'is the lab up?' });
  const answer = message({
    id: 'm2',
    role: 'assistant',
    author: 'mate',
    text: 'Everything is up.',
    tools: [{ id: 't1', title: 'kubectl get nodes', state: 'complete' }],
    steps: ['read the nodes'],
    outcome: 'done',
    createdAt: '2026-12-01T10:00:05.000Z',
  });

  test('streams the answer, its tools and its status, then stores it', () => {
    let view = replay(emptyView(true), [
      ['message', question],
      ['working', {}],
    ]);
    expect(view.turn).toEqual({ text: '', status: null, tools: [], steps: [] });
    expect(isRunning(view)).toBe(true);

    view = replay(view, [
      ['live', { text: 'Every', status: 'checking nodes' }],
      ['tool', { id: 't1', title: 'kubectl get nodes', state: 'in_progress' }],
      ['live', { text: 'Everything is', status: 'checking nodes' }],
      ['tool', { id: 't1', title: 'kubectl get nodes', state: 'complete' }],
      ['step', { text: 'read the nodes' }],
    ]);
    expect(view.turn).toEqual({
      text: 'Everything is',
      status: 'checking nodes',
      tools: [{ id: 't1', title: 'kubectl get nodes', state: 'complete' }],
      steps: ['read the nodes'],
    });

    view = replay(view, [['final', answer]]);
    expect(view.turn).toBeNull();
    expect(isRunning(view)).toBe(false);
    expect(view.messages.map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(view.messages[1]?.outcome).toBe('done');
  });

  test('a reconnect reports busy without inventing a reply and clears stale live state when idle', () => {
    const busy = replay(emptyView(), [['state', { busy: true }]]);
    expect(isRunning(busy)).toBe(true);
    expect(busy.turn).toBeNull();
    const live = replay(busy, [['live', { text: 'partial', status: null }]]);
    expect(replay(live, [['state', { busy: true }]]).turn?.text).toBe(
      'partial',
    );
    expect(isRunning(replay(live, [['state', { busy: false }]]))).toBe(false);
  });

  test('a live frame replaces the answer rather than appending to it', () => {
    const view = replay(emptyView(), [
      ['working', {}],
      ['live', { text: 'Hello', status: null }],
      ['live', { text: 'Hi there', status: '' }],
    ]);
    expect(view.turn?.text).toBe('Hi there');
    expect(view.turn?.status).toBeNull();
  });

  test('a frame that arrives before `working`, as after a reconnect, opens the turn', () => {
    const view = replay(emptyView(), [
      ['live', { text: 'Half', status: null }],
    ]);
    expect(view.turn?.text).toBe('Half');
  });

  test('a stopped turn ends with its outcome', () => {
    const view = replay(emptyView(), [
      ['working', {}],
      ['final', { ...answer, text: 'Every', outcome: 'stopped' }],
    ]);
    expect(view.turn).toBeNull();
    expect(view.messages[0]?.outcome).toBe('stopped');
  });

  test('a stored notice ends the wait for a turn that never ran', () => {
    const view = replay(emptyView(true), [
      [
        'message',
        message({ id: 'n1', role: 'notice', text: 'Daily turns used up.' }),
      ],
    ]);
    expect(isRunning(view)).toBe(false);
  });

  test('a notice event sets and clears the transient notice line', () => {
    let view = replay(emptyView(), [['notice', { text: 'queued behind 2' }]]);
    expect(view.notice).toBe('queued behind 2');
    view = replay(view, [['notice', { text: null }]]);
    expect(view.notice).toBeNull();
  });
});

describe('messages', () => {
  test('the same message from the POST answer and the stream appears once', () => {
    const sent = message({ id: 'm1', text: 'hi' });
    let view = reduce(emptyView(), { type: 'message', message: sent });
    view = replay(view, [['message', sent]]);
    expect(view.messages).toHaveLength(1);
  });

  test('messages are ordered by creation time whatever order they arrive in', () => {
    const view = replay(emptyView(), [
      ['message', message({ id: 'b', createdAt: '2026-12-01T10:00:02Z' })],
      ['message', message({ id: 'a', createdAt: '2026-12-01T10:00:01Z' })],
    ]);
    expect(view.messages.map((m) => m.id)).toEqual(['a', 'b']);
  });

  test('an earlier page merges in front of what the stream delivered', () => {
    const streamed = replay(emptyView(), [
      ['message', message({ id: 'c', createdAt: '2026-12-01T10:00:03Z' })],
    ]);
    const view = loaded(streamed, [
      message({ id: 'a', createdAt: '2026-12-01T10:00:01Z' }),
      message({ id: 'b', createdAt: '2026-12-01T10:00:02Z' }),
    ]);
    expect(view.messages.map((m) => m.id)).toEqual(['a', 'b', 'c']);
  });

  test('a reset marks the view stale until the refetch replaces it', () => {
    let view = replay(emptyView(), [
      ['message', message({ id: 'gone' })],
      ['reset', {}],
    ]);
    expect(view.stale).toBe(true);
    view = refetched(view, [message({ id: 'kept' })]);
    expect(view.stale).toBe(false);
    expect(view.messages.map((m) => m.id)).toEqual(['kept']);
  });
});

describe('parseEvent', () => {
  test('drops malformed and unknown frames', () => {
    expect(parseEvent('live', '{not json')).toBeNull();
    expect(parseEvent('surprise', '{}')).toBeNull();
    expect(parseEvent('message', '{"text":"no id"}')).toBeNull();
    expect(parseEvent('tool', '{"title":"no id"}')).toBeNull();
  });

  test('fills a partial message with safe defaults', () => {
    const event = parseEvent('final', '{"id":"m9","role":"assistant"}');
    expect(event).toEqual({
      type: 'final',
      message: {
        id: 'm9',
        role: 'assistant',
        author: '',
        text: '',
        tools: [],
        steps: [],
        outcome: null,
        createdAt: '',
      },
    } satisfies ThreadEvent);
  });

  test('parses subagent SSE frames, preserves tool subagent summaries, and upserts sorted list', () => {
    const rawSubagent = {
      id: '1-worker',
      role: 'implementer',
      title: 'Fix auth',
      model: 'openai-codex/gpt-6-sol',
      isolation: 'worktree',
      mode: 'foreground',
      status: 'running',
      branch: 'mate/sub/1-worker',
      toolCount: 2,
      turns: 1,
      costUsd: 0.012,
      costEstimated: true,
      totalTokens: 1200,
      createdAt: '2026-12-14T00:00:01Z',
      updatedAt: '2026-12-14T00:00:02Z',
    };
    const parsedEvent = parseEvent('subagent', JSON.stringify(rawSubagent));
    expect(parsedEvent?.type).toBe('subagent');
    const summary = asSubagent(rawSubagent);
    expect(subagentUsageLabel(summary!)).toBe('est. $0.0120');
    expect(subagentUsageLabel({ ...summary!, costUsd: 0 })).toBe(
      '1,200 tokens',
    );
    expect(subagentUsageLabel({ costUsd: 0 })).toBe('—');
    expect(summary).toMatchObject({
      id: '1-worker',
      role: 'implementer',
      status: 'running',
      branch: 'mate/sub/1-worker',
    });

    const first = upsertSubagent([], summary!);
    const second = upsertSubagent(first, {
      ...summary!,
      id: '2-review',
      role: 'reviewer',
      createdAt: '2026-12-14T00:00:05Z',
    } satisfies SubagentSummary);
    const updated = upsertSubagent(second, {
      ...summary!,
      status: 'done',
      costUsd: 0.02,
      costEstimated: true,
      totalTokens: 2000,
    });
    expect(updated.map((s) => s.id)).toEqual(['1-worker', '2-review']);
    expect(updated[0]?.status).toBe('done');
    expect(updated[0]?.costUsd).toBe(0.02);

    const toolEvent = parseEvent(
      'tool',
      JSON.stringify({
        id: 'subagent:1-worker',
        title: 'subagent (implementer): Fix auth',
        state: 'complete',
        subagentId: '1-worker',
        subagent: {
          id: '1-worker',
          role: 'implementer',
          model: 'openai-codex/gpt-6-sol',
          isolation: 'worktree',
          status: 'done',
          branch: 'mate/sub/1-worker',
          toolCount: 2,
          turns: 1,
          costUsd: 0.02,
          costEstimated: true,
          totalTokens: 2000,
          summary: 'All good',
        },
      }),
    );
    expect(toolEvent?.type).toBe('tool');
    if (toolEvent?.type !== 'tool') throw new Error('expected tool event');
    expect(toolEvent.tool.subagentId).toBe('1-worker');
    expect(toolEvent.tool.subagent?.summary).toBe('All good');
    expect(toolEvent.tool.subagent).toMatchObject({
      costEstimated: true,
      totalTokens: 2000,
    });
  });
});

test('worker events expose only positive run numbers for failed background workers', () => {
  const worker = {
    id: 'worker',
    role: 'reviewer',
    mode: 'background',
    status: 'failed',
  };
  expect(
    parseEvent('subagent', JSON.stringify({ ...worker, retryRun: 2 })),
  ).toMatchObject({
    type: 'subagent',
    subagent: { retryRun: 2 },
  });
  for (const fields of [
    { retryRun: 0 },
    { retryRun: -1 },
    { retryRun: 1.5 },
    { retryRun: '2' },
    { retryRun: 2, status: 'aborted' },
    { retryRun: 2, mode: 'foreground' },
  ]) {
    expect(asSubagent({ ...worker, ...fields })?.retryRun).toBeUndefined();
  }
});

test('worker events keep positive per-run turn limits only', () => {
  const worker = { id: 'w', role: 'reviewer', status: 'running' };
  expect(asSubagent({ ...worker, maxTurns: 7 })?.maxTurns).toBe(7);
  for (const maxTurns of [undefined, 0, -1, 1.5, '7'])
    expect(asSubagent({ ...worker, maxTurns })?.maxTurns).toBeUndefined();
});

test('worker events expose a valid tool gate only while a background worker runs', () => {
  const toolGate = { run: 1, revision: 0, held: false };
  const worker = {
    id: 'w',
    role: 'reviewer',
    status: 'running',
    mode: 'background',
    toolGate,
  };
  expect(parseEvent('subagent', JSON.stringify(worker))).toMatchObject({
    type: 'subagent',
    subagent: { toolGate },
  });
  for (const fields of [
    { status: 'idle' },
    { mode: 'foreground' },
    { toolGate: { ...toolGate, run: 0 } },
    { toolGate: { ...toolGate, run: 1.5 } },
    { toolGate: { ...toolGate, revision: -1 } },
    { toolGate: { ...toolGate, revision: '0' } },
    { toolGate: { ...toolGate, held: 'false' } },
  ])
    expect(asSubagent({ ...worker, ...fields })?.toolGate).toBeUndefined();
});
