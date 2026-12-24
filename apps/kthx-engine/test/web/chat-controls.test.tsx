import { expect, test } from 'bun:test';
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { AssignmentButtons } from '../../src/web/views/mate/assignment-buttons.tsx';
import { Composer } from '../../src/web/views/mate/composer.tsx';
import { useChatControls } from '../../src/web/views/mate/lib/chat-controls.ts';
import { Drafts } from '../../src/web/views/mate/lib/drafts.ts';
import { asSubagent } from '../../src/web/views/mate/lib/events.ts';
import type { SubagentSummary } from '../../src/web/views/mate/lib/types.ts';
import { type FakeNode, installDomShim } from '../harness/dom.ts';

const alpha: SubagentSummary = {
  id: 'a/1',
  title: 'Check formatting',
  role: 'reviewer',
  mode: 'background',
  status: 'running',
  createdAt: '2026-06-08T01:00:00Z',
  updatedAt: '2026-06-08T01:02:00Z',
  run: 2,
  parentId: null,
  model: 'model',
  isolation: 'shared',
  toolCount: 1,
  turns: 2,
  costUsd: 0,
};
const beta = { ...alpha, id: 'b', title: 'Audit tests' };

function Chat({
  workers,
  drive,
  compact,
  stop,
  thread,
  drafts,
  inspected,
  messages,
  onRefresh,
}: {
  drafts: Drafts;
  inspected: (string | undefined)[];
  messages: Parameters<ComponentProps<typeof Composer>['onSend']>[0][];
  onRefresh: () => void;
  workers: SubagentSummary[];
  drive: boolean;
  compact: boolean;
  stop: boolean;
  thread: string;
}) {
  const controls = useChatControls({
    thread,
    assignments: workers,
    canDrive: drive,
    canStop: stop,
    running: false,
    inspect: (id) => inspected.push(id),
    context: () => inspected.push('context'),
    audio: drive ? () => inspected.push('audio') : undefined,
    showChat() {},
    refreshSubagents: onRefresh,
  });
  return (
    <>
      {!compact &&
        workers.map((worker) => (
          <AssignmentButtons
            key={worker.id}
            worker={worker}
            actions={controls}
          />
        ))}
      <Composer
        controls={controls}
        drafts={drafts}
        draftKey={thread}
        running={false}
        sending={false}
        disabled={!drive}
        onSend={async (payload) => {
          messages.push(payload);
          return true;
        }}
        onError={(message) => {
          throw new Error(message);
        }}
      />
    </>
  );
}

function mount(compact = false) {
  const dom = installDomShim({ matchMedia: () => ({ matches: false }) });
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const drafts = new Drafts('person');
  const calls: [string, unknown][] = [];
  const originalFetch = globalThis.fetch;
  let reply: () => Response | Promise<Response> = () =>
    Response.json({ sent: true, stopped: true });
  globalThis.fetch = Object.assign(
    async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push([
        String(url),
        init?.body ? JSON.parse(String(init.body)) : null,
      ]);
      return reply();
    },
    { preconnect() {} },
  );
  const inspected: (string | undefined)[] = [];
  const messages: Parameters<ComponentProps<typeof Composer>['onSend']>[0][] =
    [];
  let refreshed = 0;
  function nodes(node: FakeNode): FakeNode[] {
    return [node, ...node.childNodes.flatMap(nodes)];
  }
  function props(tag: string, text?: string) {
    const node = nodes(host).find(
      (n) => n.tagName === tag && (!text || n.textContent.startsWith(text)),
    );
    if (!node) throw new Error(`Missing ${tag} ${text}`);
    return Reflect.get(
      node,
      Object.keys(node).find((k) => k.startsWith('__reactProps$'))!,
    );
  }
  const input = () => props('TEXTAREA');
  const key = (key: string, isComposing = false) =>
    act(async () => {
      input().onKeyDown({
        key,
        nativeEvent: { isComposing },
        preventDefault() {},
      });
    });
  const type = (value: string, nativeEvent = {}) =>
    act(async () => {
      input().onChange({ currentTarget: { value }, nativeEvent });
    });
  return {
    host,
    calls,
    messages,
    inspected,
    drafts,
    input,
    props,
    type,
    key,
    setResponse: (fn: typeof reply) => {
      reply = fn;
    },
    refreshes: () => refreshed,
    click: (text: string) =>
      act(async () => {
        props('BUTTON', text).onClick();
      }),
    render: (
      workers: SubagentSummary[] = [alpha, beta],
      drive = true,
      thread = 't/1',
      stop = drive,
    ) =>
      act(async () =>
        root.render(
          <Chat
            compact={compact}
            workers={workers}
            drive={drive}
            stop={stop}
            thread={thread}
            drafts={drafts}
            inspected={inspected}
            messages={messages}
            onRefresh={() => refreshed++}
          />,
        ),
      ),
    command: async (name: string) => {
      await type('/');
      await type(name);
      await key('Enter');
    },
    async [Symbol.asyncDispose]() {
      globalThis.fetch = originalFetch;
      await act(async () => root.unmount());
      dom.restore();
    },
  };
}

test('inline steering after the foreground ends isolates text and restores the normal draft and attachments', async () => {
  await using chat = mount();
  await chat.render();
  expect(chat.host.textContent).not.toContain('Assignment progress');
  await chat.type('Ordinary draft');
  await act(async () =>
    chat.input().onPaste({
      clipboardData: {
        files: [new File(['data'], 'draft.txt', { type: 'text/plain' })],
      },
      preventDefault() {},
    }),
  );
  expect(chat.host.textContent).toContain('draft.txt');
  await chat.click('Steer');
  expect(chat.host.textContent).toContain('Steering Check formatting (a/1)');
  expect(chat.host.textContent).not.toContain('draft.txt');
  expect(chat.input().value).toBe('');
  await chat.type('Temporary');
  await chat.click('Cancel steering');
  expect(chat.calls).toEqual([]);
  expect(chat.input().value).toBe('Ordinary draft');
  await chat.click('Steer');
  await chat.type('  Read only  ');
  await chat.key('Enter');
  expect(chat.calls).toEqual([
    [
      '/api/mate/threads/t%2F1/subagents/a%2F1/message',
      {
        text: 'Read only',
        steer: true,
        steerRun: 2,
        steerCreatedAt: alpha.createdAt,
      },
    ],
  ]);
  expect(chat.refreshes()).toBe(1);
  expect(chat.messages).toEqual([]);
  expect(chat.drafts.read('t/1')).toBe('Ordinary draft');
  await chat.key('Enter');
  expect(chat.messages).toEqual([
    {
      text: 'Ordinary draft',
      attachments: [
        {
          name: 'draft.txt',
          type: expect.stringContaining('text/plain'),
          text: 'data',
        },
      ],
      images: [],
    },
  ]);
});

test('rejected steering and a finished run keep the text; only an explicit follow-up can start work', async () => {
  await using chat = mount();
  await chat.render();
  await chat.command('/steer');
  await chat.click('Audit tests reviewer');
  await chat.type('Please focus on races');
  chat.setResponse(() =>
    Response.json({ error: 'Run ended' }, { status: 409 }),
  );
  await chat.key('Enter');
  expect(chat.host.textContent).toContain('Run ended');
  expect(chat.input().value).toBe('Please focus on races');
  expect(chat.calls).toHaveLength(1);
  await chat.render([{ ...beta, status: 'idle' }]);
  expect(chat.host.textContent).toContain('Send as follow-up');
  await chat.key('Enter');
  expect(chat.calls).toHaveLength(1);
  expect(chat.messages).toEqual([]);
  chat.setResponse(() => Response.json({ sent: true }));
  await chat.click('Send as follow-up');
  expect(chat.calls[1]).toEqual([
    '/api/mate/threads/t%2F1/subagents/b/message',
    { text: 'Please focus on races', steer: false },
  ]);
  expect(chat.input().value).toBe('');
});

test('run changes, failure, stop, tool holds and replacement cannot silently retarget a draft', async () => {
  await using chat = mount();
  await chat.render([alpha]);
  await chat.click('Steer');
  await chat.type('One run only');
  for (const change of [
    { run: 3 },
    { status: 'failed' },
    { status: 'aborted' },
    { status: 'done' },
    { stopping: true },
    { toolGate: { held: true, run: 2, revision: 1 } },
    { status: 'idle', createdAt: beta.updatedAt },
  ] satisfies Partial<SubagentSummary>[]) {
    await chat.render([{ ...alpha, ...change }]);
    expect(chat.host.textContent).not.toContain('Send steering');
    expect(chat.host.textContent).not.toContain('Send as follow-up');
    await chat.key('Enter');
    expect(chat.input().value).toBe('One run only');
  }
  expect(chat.calls).toEqual([]);
  expect(chat.messages).toEqual([]);
  await chat.render([alpha], true, 'other');
  expect(chat.input().value).toBe('');
  expect(chat.host.textContent).not.toContain('Cancel steering');
});

test('slash stop requires an explicit target, and never retries on reconnect or stops siblings', async () => {
  await using chat = mount();
  await chat.render();
  await chat.command('/stop');
  expect(chat.host.textContent).toContain('Choose what to stop');
  expect(chat.host.textContent).toContain(
    'Includes background work and the pending wake',
  );
  await chat.key('Enter');
  expect(chat.calls).toEqual([]);
  chat.setResponse(() => {
    throw new Error('offline');
  });
  await chat.click('Audit tests reviewer');
  expect(chat.host.textContent).toContain('Stop unconfirmed');
  await chat.render([beta, alpha]);
  expect(chat.calls).toEqual([
    ['/api/mate/threads/t%2F1/subagents/b/stop', null],
  ]);
  chat.setResponse(() => Response.json({ stopped: true }));
  await chat.click('Stop');
  expect(chat.host.textContent).toContain('Stopping');
  expect(chat.host.textContent).not.toContain('Stopped');
  await chat.render([{ ...beta, status: 'aborted' }, alpha]);
  expect(chat.props('BUTTON', 'Steer').title).toContain(alpha.title);
  expect(chat.host.textContent).toContain('Steer');
  await chat.command('/stop');
  await chat.click('Stop entire Turn Includes');
  expect(chat.calls.slice(1)).toEqual([
    ['/api/mate/threads/t%2F1/subagents/b/stop', null],
    ['/api/mate/threads/t%2F1/stop', null],
  ]);
  expect(chat.host.textContent).not.toContain('Steer');
  expect(chat.messages).toEqual([]);
});

test('revoking stop disables buttons and slash targets without revoking steering', async () => {
  await using chat = mount();
  await chat.render([alpha]);
  await chat.command('/stop');
  const stop = chat.props('BUTTON', 'Check formatting reviewer').onClick;
  const stopTurn = chat.props('BUTTON', 'Stop entire Turn Includes').onClick;
  await chat.render([alpha], true, 't/1', false);
  expect(chat.host.textContent).toContain('No active targets');
  await act(async () => {
    stop();
    stopTurn();
  });
  expect(chat.calls).toEqual([]);
  expect(chat.host.textContent).not.toContain('Stop');
  await chat.type('/');
  expect(chat.props('BUTTON', '/stop').disabled).toBe(true);
  expect(chat.props('BUTTON', '/steer').disabled).toBe(false);
});

test('stop alone cannot steer or send through a previously open steering input', async () => {
  await using chat = mount();
  await chat.render([alpha]);
  await chat.click('Steer');
  await chat.type('Change course');
  const submit = chat.props('FORM').onSubmit;
  await chat.render([alpha], false, 't/1', true);
  await act(async () => submit({ preventDefault() {} }));
  expect(chat.host.textContent).not.toContain('Steer');
  expect(chat.props('BUTTON', 'Stop').disabled).not.toBe(true);
  await chat.click('Stop');
  expect(chat.calls).toEqual([
    ['/api/mate/threads/t%2F1/subagents/a%2F1/stop', null],
  ]);
  expect(chat.messages).toEqual([]);
});

test('viewer, held and foreground assignments cannot be steered through either adapter', async () => {
  await using chat = mount();
  await chat.render();
  const oldSteer = chat.props('BUTTON', 'Steer').onClick;
  const oldStop = chat.props('BUTTON', 'Stop').onClick;
  await chat.render([alpha], false);
  await act(async () => {
    oldSteer();
    oldStop();
  });
  expect(chat.host.textContent).not.toContain('Steer');
  expect(chat.host.textContent).not.toContain('Stop');
  expect(chat.host.textContent).not.toContain(alpha.title);
  await chat.render([
    { ...alpha, mode: 'foreground' },
    { ...beta, toolGate: { held: true, run: 2, revision: 1 } },
  ]);
  expect(chat.host.textContent).not.toContain('Steer');
  await chat.type('/');
  expect(chat.props('BUTTON', '/steer').disabled).toBe(true);
  expect(chat.props('BUTTON', '/stop').disabled).toBe(false);
  expect(chat.calls).toEqual([]);
});

test('only typed commands execute: Escape, pasted text, paths, /rex and IME are literal', async () => {
  await using chat = mount();
  await chat.render();
  await chat.type('/');
  expect(chat.host.textContent).toContain('/inspect');
  await chat.key('Escape');
  expect(chat.host.textContent).not.toContain('/inspect');
  await chat.type('/context');
  await chat.key('Enter');
  await chat.command('/rex status');
  await chat.command('/stop/scripts');
  await chat.command('/s');
  await act(async () => chat.input().onPaste({ clipboardData: { files: [] } }));
  await chat.type('/');
  await chat.type('/stop');
  await chat.key('Enter');
  await chat.type('/', { isComposing: true });
  await chat.type('/steer');
  await chat.key('Enter', true);
  expect(chat.input().value).toBe('/steer');
  await chat.key('Enter');
  expect(chat.messages.map((m) => m.text)).toEqual([
    '/context',
    '/rex status',
    '/stop/scripts',
    '/s',
    '/stop',
    '/steer',
  ]);
  expect(chat.calls).toEqual([]);
  expect(chat.inspected).toEqual([]);
  await chat.command('/context');
  await chat.command('/inspect');
  expect(chat.inspected).toEqual(['context', undefined]);
});

test('/audio opens the private panel locally only when available', async () => {
  await using chat = mount();
  await chat.render();
  await chat.command('/audio');
  expect(chat.inspected).toEqual(['audio']);
  expect(chat.messages).toEqual([]);
  expect(chat.input().value).toBe('');
  await chat.render([], false);
  await chat.type('/');
  expect(chat.host.textContent).toContain('/context');
  expect(chat.host.textContent).not.toContain('/audio');
});

test('assignment updates carry run identity, pending review, stop and intervention information', () => {
  expect(
    asSubagent({
      ...alpha,
      stopping: true,
      pendingReview: ['one', false, 'two'],
      lastIntervention: 'Changed plan',
    }),
  ).toMatchObject({
    run: 2,
    stopping: true,
    pendingReview: ['one', 'two'],
    lastIntervention: 'Changed plan',
  });
  const invalid = asSubagent({
    ...alpha,
    run: -1,
    stopping: 'false',
    pendingReview: {},
    lastIntervention: 1,
  });
  expect(invalid?.run).toBeUndefined();
  expect(invalid?.stopping).toBeUndefined();
  expect(invalid?.pendingReview).toBeUndefined();
  expect(invalid?.lastIntervention).toBeUndefined();
});

test('late stop and stale controls cannot act on a different thread, even for the same assignment ID', async () => {
  await using chat = mount();
  await chat.render([alpha]);
  const pending = Promise.withResolvers<Response>();
  chat.setResponse(() => pending.promise);
  const stop = chat.props('BUTTON', 'Stop').onClick;
  const steer = chat.props('BUTTON', 'Steer').onClick;
  await act(async () => {
    stop();
    stop();
  });
  expect(chat.calls).toHaveLength(1);
  expect(chat.host.textContent).toContain('Requesting stop');
  await chat.render([alpha], true, 'next');
  await act(async () => {
    stop();
    steer();
    pending.resolve(Response.json({ stopping: true }));
  });
  expect(chat.calls).toHaveLength(1);
  expect(chat.host.textContent).not.toContain('Stopping');
  expect(chat.host.textContent).not.toContain('Cancel steering');
  expect(chat.refreshes()).toBe(0);
});

test('the keyboard selection follows a specific run, never its position in the list', async () => {
  await using chat = mount();
  await chat.render();
  await chat.command('/stop');
  await chat.key('ArrowDown');
  await chat.render([beta, { ...alpha, run: 3 }]);
  await chat.key('Enter');
  expect(chat.calls).toEqual([]);
  await chat.key('ArrowDown');
  await chat.render([alpha, beta]);
  await chat.key('Enter');
  expect(chat.calls).toEqual([
    ['/api/mate/threads/t%2F1/subagents/b/stop', null],
  ]);
});

test('composer stays clear of progress and opens Inspector via slash command', async () => {
  await using chat = mount(true);
  await chat.render();
  expect(chat.host.textContent).not.toContain('Steer');
  expect(chat.host.textContent).not.toContain(alpha.title);
  expect(chat.host.textContent).not.toContain('2 assignments');
  await chat.command('/inspect');
  await chat.key('Enter');
  expect(chat.inspected).toEqual([undefined]);
  expect(chat.calls).toEqual([]);
  await chat.render([{ ...alpha, status: 'done' }]);
  expect(chat.host.textContent).not.toContain(alpha.title);
});

test('switching sessions restores each unsent draft independently', async () => {
  await using chat = mount();
  await chat.render([], true, 'first');
  await chat.type('Keep this');
  await chat.render([], true, 'second');
  expect(chat.input().value).toBe('');
  await chat.type('Second draft');
  await chat.render([], true, 'first');
  expect(chat.input().value).toBe('Keep this');
  await chat.render([], true, 'second');
  expect(chat.input().value).toBe('Second draft');
});

test('a send completing does not erase the next draft', async () => {
  await using chat = mount();
  await chat.render();
  await chat.type('First message');
  await act(async () => {
    chat.props('FORM').onSubmit({ preventDefault() {} });
    chat.input().onChange({
      currentTarget: { value: 'Second message' },
      nativeEvent: {},
    });
  });
  expect(chat.messages[0]?.text).toBe('First message');
  expect(chat.input().value).toBe('Second message');
  expect(chat.drafts.read('t/1')).toBe('Second message');
});
