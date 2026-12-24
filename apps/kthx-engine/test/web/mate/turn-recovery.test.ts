import { expect, test } from 'bun:test';
import {
  act,
  createElement,
  createRef,
  type Ref,
  useImperativeHandle,
} from 'react';
import { createRoot } from 'react-dom/client';
import {
  asMessage,
  asSubagent,
  type ThreadEvent,
} from '../../../src/web/views/mate/lib/events.ts';
import { TurnRecovery } from '../../../src/web/views/mate/lib/turn-recovery.ts';
import type {
  Message,
  SubagentSummary,
} from '../../../src/web/views/mate/lib/types.ts';
import { useThreadView } from '../../../src/web/views/mate/lib/useThreadView.ts';
import { installDomShim } from '../../harness/dom.ts';

const message = (id: string) =>
  asMessage({ id, text: id, role: 'assistant', outcome: 'done' })!;
const worker = (id: string, status = 'running', second = 0) =>
  asSubagent({
    id,
    role: 'reviewer',
    status,
    updatedAt: `2026-12-01T00:00:0${second}Z`,
  })!;
const page = (...messages: Message[]) => ({ messages, hasEarlier: false });

function queue<T>() {
  const requests: ReturnType<typeof Promise.withResolvers<T>>[] = [];
  const read = () => {
    const response = Promise.withResolvers<T>();
    requests.push(response);
    return response.promise;
  };
  return { read, requests, latest: () => requests.at(-1)! };
}

function visit() {
  const messages = queue<ReturnType<typeof page>>();
  const subagents = queue<SubagentSummary[]>();
  const recovery = new TurnRecovery('a', {
    messages: messages.read,
    subagents: subagents.read,
  });
  const receive = (event: ThreadEvent) =>
    recovery.receive(event, () => {
      throw new Error('unexpected stream restart');
    });
  recovery.open();
  return {
    recovery,
    receive,
    messages,
    subagents,
    snapshot: recovery.snapshot,
  };
}

for (const last of ['messages', 'subagents', 'state']) {
  test(`a reset keeps the last display until ${last} catches up, then restores only current history and newer events`, async () => {
    const { recovery, receive, messages, subagents, snapshot } = visit();
    messages.latest().resolve({ ...page(message('gone')), hasEarlier: true });
    subagents.latest().resolve([worker('gone')]);
    await Promise.resolve();
    receive({ type: 'live', text: 'partial', status: 'reading' });
    receive({ type: 'notice', text: 'waiting' });
    const previous = snapshot();
    const earlier = recovery.loadEarlier();
    const oldPage = messages.latest();
    recovery.disconnect();
    expect(snapshot()).toEqual({ ...previous, reconnecting: true });
    recovery.open();
    const oldList = subagents.latest();
    const oldLatest = messages.latest();
    receive({ type: 'reset' });
    receive({ type: 'final', message: message('B') });
    receive({ type: 'subagent', subagent: worker('review', 'done') });
    const finish = (part: string) => {
      if (part === 'messages') messages.latest().resolve(page(message('A')));
      if (part === 'subagents')
        subagents.latest().resolve([worker('review'), worker('new')]);
      if (part === 'state') receive({ type: 'state', busy: false });
    };
    for (const part of ['messages', 'subagents', 'state'])
      if (part !== last) finish(part);
    await Promise.resolve();
    expect(snapshot()).toEqual({ ...previous, reconnecting: true });
    finish(last);
    await Promise.resolve();
    expect(snapshot().reconnecting).toBe(false);
    expect(snapshot().view).toMatchObject({
      messages: [message('A'), message('B')],
      stale: false,
      awaiting: false,
      turn: null,
      notice: null,
    });
    expect(snapshot().subagents).toEqual([
      worker('review', 'done'),
      worker('new'),
    ]);
    const recovered = snapshot();
    oldLatest.resolve(page(message('old latest')));
    oldPage.resolve({ ...page(message('old page')), hasEarlier: true });
    oldList.resolve([worker('obsolete')]);
    await earlier;
    expect(snapshot()).toBe(recovered);
    expect(snapshot().hasEarlier).toBe(false);
    recovery.close();
  });
}

test('initial and manual lists cannot reverse streamed status or remove streamed rows, and a later run can advance', async () => {
  const { recovery, receive, subagents, snapshot } = visit();
  receive({ type: 'subagent', subagent: worker('one', 'idle', 1) });
  subagents.latest().resolve([worker('one', 'running', 1), worker('two')]);
  await Promise.resolve();
  expect(snapshot().subagents).toEqual([
    worker('one', 'idle', 1),
    worker('two'),
  ]);
  recovery.refreshSubagents();
  const slow = subagents.latest();
  recovery.refreshSubagents();
  receive({ type: 'subagent', subagent: worker('one', 'failed', 2) });
  receive({ type: 'subagent', subagent: worker('three') });
  subagents
    .latest()
    .resolve([worker('one', 'running', 2), worker('two', 'done', 1)]);
  slow.resolve([worker('one', 'running', 3), worker('obsolete')]);
  await Promise.resolve();
  expect(snapshot().subagents).toEqual([
    worker('one', 'failed', 2),
    worker('two', 'done', 1),
    worker('three'),
  ]);
  recovery.refreshSubagents();
  subagents.latest().resolve([worker('one', 'idle', 1)]);
  await Promise.resolve();
  expect(snapshot().subagents[0]?.status).toBe('failed');
  recovery.refreshSubagents();
  subagents.latest().resolve([worker('one', 'running', 3)]);
  await Promise.resolve();
  receive({ type: 'subagent', subagent: worker('one', 'failed', 2) });
  expect(snapshot().subagents[0]).toEqual(worker('one', 'running', 3));
  recovery.close();
});

test('a partial recovery retries only the failed read and keeps incoming progress, even if the latest page contains the prior final', async () => {
  const retried = Promise.withResolvers<void>();
  const list = queue<SubagentSummary[]>();
  let pages = 0;
  const recovery = new TurnRecovery(
    'a',
    {
      messages: async () => {
        pages++;
        return page(message('first'));
      },
      subagents: () => {
        if (list.requests.length === 2) retried.resolve();
        return list.read();
      },
    },
    false,
    1,
  );
  const next = (event: ThreadEvent) => recovery.receive(event, () => {});
  recovery.open();
  list.latest().resolve([worker('one')]);
  await Promise.resolve();
  next({ type: 'live', text: 'before', status: null });
  recovery.disconnect();
  recovery.open();
  next({ type: 'state', busy: true });
  next({ type: 'subagent', subagent: worker('one', 'done') });
  list.latest().reject(new Error('temporarily unavailable'));
  await retried.promise;
  expect(recovery.snapshot().reconnecting).toBe(true);
  expect(recovery.snapshot().view.turn?.text).toBe('before');
  next({
    type: 'final',
    message: { ...message('first'), text: 'authoritative' },
  });
  next({ type: 'working' });
  next({ type: 'live', text: 'next', status: 'checking' });
  list.latest().resolve([worker('one')]);
  await Promise.resolve();
  const { view, reconnecting, subagents } = recovery.snapshot();
  expect(reconnecting).toBe(false);
  expect(view.messages.map((m) => m.text)).toEqual(['authoritative']);
  expect(view.turn?.text).toBe('next');
  expect(subagents).toEqual([worker('one', 'done')]);
  expect(pages).toBe(2);
  recovery.close();
});

test('the newest reset invalidates an earlier recovery, including its staged final and outstanding list', async () => {
  const { recovery, receive, messages, subagents, snapshot } = visit();
  receive({ type: 'reset' });
  receive({ type: 'final', message: message('obsolete') });
  const slow = subagents.latest();
  messages.latest().resolve(page(message('old')));
  await Promise.resolve();
  receive({ type: 'reset' });
  receive({ type: 'state', busy: false });
  receive({ type: 'final', message: message('B') });
  receive({ type: 'working' });
  receive({ type: 'live', text: 'in progress', status: null });
  slow.resolve([worker('obsolete')]);
  messages
    .latest()
    .resolve(page(message('A'), { ...message('B'), text: 'stale' }));
  await Promise.resolve();
  expect(snapshot().reconnecting).toBe(true);
  subagents.latest().resolve([]);
  await Promise.resolve();
  expect(snapshot().view.messages).toEqual([message('A'), message('B')]);
  expect(snapshot().view.turn?.text).toBe('in progress');
  expect(snapshot().subagents).toEqual([]);
  recovery.close();
});

test('a busy reset requests a fresh stream snapshot instead of inheriting progress from the lost turn', async () => {
  const { recovery, receive, messages, subagents, snapshot } = visit();
  receive({ type: 'step', text: 'obsolete' });
  receive({ type: 'live', text: 'partial', status: null });
  receive({ type: 'reset' });
  messages.latest().resolve(page(message('A')));
  subagents.latest().resolve([]);
  await Promise.resolve();
  let restarts = 0;
  recovery.receive({ type: 'state', busy: true }, () => {
    restarts++;
    recovery.disconnect();
    recovery.open();
  });
  expect(restarts).toBe(1);
  expect(snapshot().view.turn?.text).toBe('partial');
  expect(snapshot().reconnecting).toBe(true);
  receive({ type: 'state', busy: true });
  receive({ type: 'working' });
  receive({ type: 'step', text: 'restored' });
  receive({ type: 'live', text: 'now', status: 'reviewing' });
  messages.latest().resolve(page(message('A')));
  subagents.latest().resolve([worker('one')]);
  await Promise.resolve();
  expect(snapshot().reconnecting).toBe(false);
  expect(snapshot().view.turn).toMatchObject({
    text: 'now',
    steps: ['restored'],
  });
  expect(snapshot().view.messages).toEqual([message('A')]);
  recovery.close();
});

function View({
  thread,
  ref,
}: {
  thread: string;
  ref: Ref<ReturnType<typeof useThreadView>>;
}) {
  const result = useThreadView(thread, false, () => {});
  useImperativeHandle(ref, () => result);
  return null;
}

test('A to B to A isolates outstanding reads, events and UI callbacks from the previous visit without submitting work', async () => {
  const streams: EventTarget[] = [];
  class Source extends EventTarget {
    static CLOSED = 2;
    readyState = 1;
    constructor() {
      super();
      streams.push(this);
    }
    close() {
      this.readyState = Source.CLOSED;
    }
  }
  const reads = queue<Response>();
  const methods: string[] = [];
  const signals: (AbortSignal | null | undefined)[] = [];
  const dom = installDomShim({
    EventSource: Source,
    fetch: (_url: string, init: RequestInit) => {
      methods.push(init.method ?? 'GET');
      signals.push(init.signal);
      return reads.read();
    },
  });
  const root = createRoot(
    dom.document.createElement('div') as unknown as Element,
  );
  const ref = createRef<ReturnType<typeof useThreadView>>();
  const show = (thread: string) =>
    act(async () => root.render(createElement(View, { thread, ref })));
  try {
    await show('a');
    const first = ref.current!;
    await show('b');
    await show('a');
    await act(async () => {
      reads.requests[4]!.resolve(Response.json(page(message('latest'))));
      reads.requests[5]!.resolve(
        Response.json({ subagents: [worker('latest')] }),
      );
    });
    await act(async () => {
      for (const old of reads.requests.slice(0, 4))
        old.resolve(
          Response.json({
            ...page(message('obsolete')),
            subagents: [worker('obsolete')],
          }),
        );
      streams[0]!.dispatchEvent(new Event('error'));
      streams[0]!.dispatchEvent(new Event('open'));
      first.refreshSubagents();
      first.add(message('obsolete'));
      first.awaiting(true);
    });
    const current = ref.current!;
    expect(current.view.messages).toEqual([message('latest')]);
    expect(current.subagents).toEqual([worker('latest')]);
    expect(current.reconnecting).toBe(false);
    expect(current.view.awaiting).toBe(false);
    const active = streams.at(-1)!;
    await act(async () => {
      active.dispatchEvent(new Event('error'));
      active.dispatchEvent(new Event('open'));
      active.dispatchEvent(
        new MessageEvent('state', { data: JSON.stringify({ busy: false }) }),
      );
      reads.requests[6]!.resolve(Response.json(page(message('latest'))));
    });
    expect(ref.current?.reconnecting).toBe(true);
    await act(async () => {
      active.dispatchEvent(
        new MessageEvent('subagent', {
          data: JSON.stringify(worker('latest', 'done')),
        }),
      );
      reads.requests[7]!.resolve(
        Response.json({ subagents: [worker('latest')] }),
      );
    });
    expect(ref.current?.reconnecting).toBe(false);
    expect(ref.current?.subagents).toEqual([worker('latest', 'done')]);
    expect(methods).toEqual(Array(8).fill('GET'));
    expect(signals.every(Boolean)).toBe(true);
  } finally {
    await act(async () => root.unmount());
    dom.restore();
  }
});

test('disconnect clears a private follow-up even when the next stream sends no banner', async () => {
  const { recovery, receive, messages, subagents, snapshot } = visit();
  receive({ type: 'delivery', text: 'Review checks' });
  expect(snapshot().view.delivery).toBe('Review checks');
  recovery.disconnect();
  expect(snapshot().view.delivery).toBeNull();
  recovery.open();
  receive({ type: 'state', busy: false });
  messages.latest().resolve(page());
  subagents.latest().resolve([]);
  await Promise.resolve();
  expect(snapshot().reconnecting).toBe(false);
  expect(snapshot().view.delivery).toBeNull();
  recovery.close();
});
