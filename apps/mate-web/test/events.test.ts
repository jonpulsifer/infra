import { describe, expect, test } from 'bun:test';
import { items, toThreadMessage } from '../src/lib/convert.ts';
import {
  emptyView,
  isRunning,
  loaded,
  parseEvent,
  reduce,
  refetched,
  type ThreadEvent,
  type ThreadView,
} from '../src/lib/events.ts';
import type { Message } from '../src/lib/types.ts';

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
});

describe('what the runtime renders', () => {
  test('the turn in flight is a running assistant message with its status', () => {
    const view = replay(emptyView(), [
      ['message', message({ id: 'm1', text: 'hi' })],
      ['working', {}],
      ['tool', { id: 't1', title: 'search', state: 'in_progress' }],
      ['live', { text: 'Looking', status: 'searching' }],
    ]);
    const rendered = items(view).map(toThreadMessage);
    expect(rendered).toHaveLength(2);
    const live = rendered[1];
    expect(live?.role).toBe('assistant');
    expect(live?.status).toEqual({ type: 'running' });
    expect(live?.metadata?.custom).toMatchObject({
      status: 'searching',
      tools: [{ id: 't1', title: 'search', state: 'in_progress' }],
    });
    expect(live?.content).toEqual([{ type: 'text', text: 'Looking' }]);
  });

  test('completed tool calls stay in assistant metadata, not the message body', () => {
    const rendered = toThreadMessage({
      kind: 'message',
      message: message({
        id: 'a',
        role: 'assistant',
        text: 'Done.',
        tools: [{ id: 't1', title: 'kubectl get nodes', state: 'complete' }],
      }),
    });
    expect(rendered.content).toEqual([{ type: 'text', text: 'Done.' }]);
    expect(rendered.metadata?.custom).toMatchObject({
      tools: [{ id: 't1', title: 'kubectl get nodes', state: 'complete' }],
    });
  });

  test('outcomes map to message status, and notices to system lines', () => {
    const view = loaded(emptyView(), [
      message({ id: 'a', role: 'assistant', outcome: 'stopped' }),
      message({ id: 'b', role: 'assistant', outcome: 'failed' }),
      message({ id: 'c', role: 'notice', text: 'Turn cap reached.' }),
    ]);
    const [stopped, failed, notice] = items(view).map(toThreadMessage);
    expect(stopped?.status).toEqual({
      type: 'incomplete',
      reason: 'cancelled',
    });
    expect(failed?.status).toEqual({ type: 'incomplete', reason: 'error' });
    expect(notice?.role).toBe('system');
  });
});
