import { expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { api } from '../../src/web/views/mate/lib/api.ts';
import { useChatControls } from '../../src/web/views/mate/lib/chat-controls.ts';
import { upsertSubagent } from '../../src/web/views/mate/lib/events.ts';
import { missionSummary } from '../../src/web/views/mate/lib/mission.ts';
import type { SubagentSummary } from '../../src/web/views/mate/lib/types.ts';
import { SubagentPanel } from '../../src/web/views/mate/subagent-panel.tsx';
import { type FakeNode, installDomShim } from '../harness/dom.ts';

function TestPanel({
  canDrive,
  ...props
}: Omit<React.ComponentProps<typeof SubagentPanel>, 'actions'> & {
  canDrive: boolean;
}) {
  const actions = useChatControls({
    thread: props.threadId,
    assignments: props.subagents,
    running: false,
    canDrive,
    canStop: canDrive,
    inspect() {},
    context() {},
    showChat() {},
    refreshSubagents: props.onRefresh,
  });
  return <SubagentPanel {...props} actions={actions} />;
}

const child: SubagentSummary = {
  id: 'a',
  parentId: null,
  role: 'reviewer',
  title: 'Review',
  model: 'model',
  isolation: 'shared',
  mode: 'foreground',
  status: 'done',
  toolCount: 0,
  turns: 1,
  costUsd: 0,
  createdAt: '2025-06-04T10:30:00Z',
  updatedAt: '2025-06-05T12:30:00Z',
};
const other = { ...child, id: 'b', agent: 'Ada', createdAt: child.updatedAt };
function panel(selectedId: string) {
  return (
    <TestPanel
      threadId="thread"
      subagents={[child, other]}
      selectedId={selectedId}
      onSelect={() => {}}
      canDrive={false}
      onRefresh={() => {}}
    />
  );
}

test('each child shows local start and distinguishes named agent from role', () => {
  const html = renderToStaticMarkup(panel('a'));
  for (const item of [child, other]) {
    const date = new Date(item.createdAt);
    expect(html).toContain(date.toISOString());
    expect(html).toContain(
      date.toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }),
    );
  }
  expect(html).toContain('Role: reviewer · Agent: Ada');
  expect(html.match(/Agent:/g)).toHaveLength(1);
});

test('only a leading user entry becomes the selected initial prompt', async () => {
  const dom = installDomShim();
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const original = api.subagentDetail;
  try {
    api.subagentDetail = async (_, id) => ({
      subagent: id === 'a' ? child : other,
      transcript:
        id === 'a'
          ? [{ id: '1', role: 'user', text: 'Check formatting' }]
          : [
              { id: '2', role: 'assistant', text: 'Ready' },
              { id: '3', role: 'user', text: 'Follow up' },
            ],
    });
    await act(async () => root.render(panel('a')));
    expect(host.textContent).toContain('Initial prompt');
    expect(host.textContent.match(/Check formatting/g)).toHaveLength(1);
    await act(async () => root.render(panel('b')));
    expect(host.textContent).not.toContain('Initial prompt');
    expect(host.textContent).not.toContain('Check formatting');
    expect(host.textContent).toContain('Follow up');
  } finally {
    api.subagentDetail = original;
    await act(async () => root.unmount());
    dom.restore();
  }
});

test('mission totals include all workers and distinguish unpriced tokens and estimated spend', () => {
  const blocked: SubagentSummary = {
    ...child,
    status: 'idle',
    costUsd: 0.25,
    costEstimated: true,
    toolCount: 3,
    totalTokens: 500,
    handoff: {
      summary: 'Wait',
      status: 'blocked',
      source: 'structured',
      artifacts: ['report.txt'],
    },
  };
  const running: SubagentSummary = {
    ...other,
    status: 'running',
    totalTokens: 120,
    toolCount: 2,
  };
  const { groups, usage } = missionSummary([
    blocked,
    running,
    { ...child, id: 'c', status: 'failed' },
    { ...child, id: 'd', status: 'aborted' },
  ]);
  expect(groups.Running).toEqual([running]);
  expect(groups['Needs you'].map((x) => x.id)).toEqual(['a', 'c']);
  expect(groups.History.map((x) => x.id)).toEqual(['d']);
  expect(usage).toEqual({
    costUsd: 0.25,
    costEstimated: true,
    totalTokens: 620,
    toolCount: 5,
  });
});

test('Inspector shows handoff evidence as text and keeps observers read-only', () => {
  const html = renderToStaticMarkup(
    <TestPanel
      threadId="thread"
      subagents={[
        {
          ...child,
          mode: 'background',
          costUsd: 0.5,
          costEstimated: true,
          handoff: {
            summary: 'Review',
            source: 'structured',
            status: 'partial',
            artifacts: ['https://example.org/item'],
            findings: ['Missing file'],
            nextSteps: ['Ask for input'],
          },
        },
        { ...other, status: 'running', currentTool: 'read' },
      ]}
      selectedId="a"
      onSelect={() => {}}
      canDrive={false}
      onRefresh={() => {}}
    />,
  );
  for (const text of [
    'Filter workers',
    'est. $0.5000',
    'Missing file',
    'Ask for input',
    'https://example.org/item',
    'Running: read',
    'Handoff: partial',
  ])
    expect(html).toContain(text);
  expect(html).not.toContain('href=');
  expect(html).not.toContain('<textarea');
  expect(html).not.toContain('>Stop');
});

test('filtering never retargets the selected transcript', async () => {
  const dom = installDomShim();
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const original = api.subagentDetail;
  function nodes(node: FakeNode): FakeNode[] {
    return [node, ...node.childNodes.flatMap(nodes)];
  }
  try {
    api.subagentDetail = async () => ({
      subagent: child,
      transcript: [{ id: 'one', role: 'user', text: 'Original assignment' }],
    });
    await act(async () => root.render(panel('a')));
    const button = nodes(host).find(
      (n) => n.tagName === 'BUTTON' && n.textContent.startsWith('Running'),
    )!;
    const key = Object.keys(button).find((k) => k.startsWith('__reactProps$'))!;
    act(() => {
      Reflect.get(button, key).onClick();
    });
    expect(host.textContent).toContain('No matching workers');
    expect(host.textContent).toContain('Original assignment');
    expect(host.textContent).not.toContain('Agent: Ada');
  } finally {
    api.subagentDetail = original;
    await act(async () => root.unmount());
    dom.restore();
  }
});

const failed: SubagentSummary = {
  ...child,
  mode: 'background',
  status: 'failed',
  retryRun: 3,
};

function retryPanel(
  worker: SubagentSummary,
  canDrive = true,
  thread = 'thread',
) {
  return (
    <TestPanel
      threadId={thread}
      subagents={[worker]}
      selectedId={worker.id}
      onSelect={() => {}}
      canDrive={canDrive}
      onRefresh={() => {}}
    />
  );
}

test('only an eligible failed background worker gets a retry form', () => {
  expect(renderToStaticMarkup(retryPanel(failed))).toContain('Preview retry');
  for (const html of [
    renderToStaticMarkup(retryPanel(failed, false)),
    renderToStaticMarkup(retryPanel({ ...failed, status: 'aborted' })),
    renderToStaticMarkup(retryPanel({ ...failed, mode: 'foreground' })),
    renderToStaticMarkup(retryPanel({ ...failed, retryRun: 0 })),
    renderToStaticMarkup(
      retryPanel({ ...child, mode: 'background', status: 'failed' }),
    ),
  ]) {
    expect(html).not.toContain('<form');
  }
  const ordinary = renderToStaticMarkup(
    retryPanel({ ...failed, status: 'running' }),
  );
  expect(ordinary).toContain('Queue follow-up');
  expect(ordinary).toContain('>Steer</button>');
  expect(ordinary).not.toContain('Preview retry');
});

test('retry confirms new instructions for the current worker and run and sends once', async () => {
  const dom = installDomShim();
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const originalDetail = api.subagentDetail;
  const originalMessage = api.messageSubagent;
  const calls: Parameters<typeof api.messageSubagent>[] = [];
  const response = Promise.withResolvers<{ sent: boolean }>();
  let detailWorker = failed;
  function nodes(node: FakeNode): FakeNode[] {
    return [node, ...node.childNodes.flatMap(nodes)];
  }
  function props(tag: string, text?: string) {
    const node = nodes(host).find(
      (n) =>
        n.tagName === tag && (text === undefined || n.textContent === text),
    )!;
    return Reflect.get(
      node,
      Object.keys(node).find((key) => key.startsWith('__reactProps$'))!,
    );
  }
  const type = (value: string) =>
    act(() => props('INPUT').onChange({ target: { value } }));
  const review = () =>
    act(() => props('FORM').onSubmit({ preventDefault() {} }));
  try {
    api.subagentDetail = async (_, id) => ({
      subagent: { ...detailWorker, id },
      transcript: [{ id: 'one', role: 'user', text: 'Original assignment' }],
    });
    api.messageSubagent = (...args) => {
      calls.push(args);
      return response.promise;
    };
    await act(async () => root.render(retryPanel(failed)));
    expect(props('INPUT').value).toBe('');
    type('   ');
    review();
    expect(host.textContent).not.toContain('Confirm retry');
    type('old instructions');
    review();
    expect(host.textContent).toContain('Review (a), original run #3');
    expect(host.textContent).toContain(
      'side effects and incur additional costs',
    );
    expect(calls).toEqual([]);
    act(() => props('BUTTON', 'Cancel').onClick());
    expect(host.textContent).not.toContain('Confirm retry');
    review();
    await act(async () => root.render(retryPanel({ ...failed, retryRun: 4 })));
    expect(props('INPUT').value).toBe('');
    expect(host.textContent).not.toContain('Confirm retry');
    type('for a only');
    review();
    const replacement = { ...failed, id: 'b', retryRun: 4 };
    await act(async () => root.render(retryPanel(replacement)));
    expect(props('INPUT').value).toBe('');
    expect(host.textContent).not.toContain('Confirm retry');
    type('for the previous b');
    review();
    const newIdentity = { ...replacement, createdAt: '2025-06-05T10:30:00Z' };
    await act(async () => root.render(retryPanel(newIdentity)));
    expect(props('INPUT').value).toBe('');
    expect(host.textContent).not.toContain('Confirm retry');
    type('before detail changes');
    review();
    detailWorker = {
      ...newIdentity,
      createdAt: failed.createdAt,
      updatedAt: '2025-06-06T12:30:00Z',
    };
    await act(async () =>
      root.render(retryPanel({ ...newIdentity, turns: 2 })),
    );
    expect(host.textContent).not.toContain('Preview retry');
    expect(host.textContent).not.toContain('Confirm retry');
    detailWorker = {
      ...newIdentity,
      retryRun: 5,
      updatedAt: detailWorker.updatedAt,
    };
    await act(async () =>
      root.render(retryPanel({ ...newIdentity, turns: 3 })),
    );
    expect(host.textContent).not.toContain('Preview retry');
    detailWorker = newIdentity;
    await act(async () =>
      root.render(retryPanel({ ...newIdentity, turns: 4 })),
    );
    expect(props('INPUT').value).toBe('');
    type('before permission changes');
    review();
    const staleConfirm = props('BUTTON', 'Confirm retry').onClick;
    await act(async () => root.render(retryPanel(newIdentity, false)));
    await act(async () => staleConfirm());
    expect(calls).toEqual([]);
    await act(async () => root.render(retryPanel(newIdentity)));
    type('before worker stops');
    review();
    await act(async () =>
      root.render(retryPanel({ ...newIdentity, status: 'aborted' })),
    );
    expect(host.textContent).not.toContain('Confirm retry');
    await act(async () => root.render(retryPanel(newIdentity)));
    expect(props('INPUT').value).toBe('');
    type('  Use a different input  ');
    review();
    expect(host.textContent).toContain('Review (b), original run #4');
    expect(calls).toEqual([]);
    act(() => {
      const { onClick } = props('BUTTON', 'Confirm retry');
      onClick();
      onClick();
    });
    expect(calls).toEqual([
      [
        'thread',
        'b',
        {
          text: 'Use a different input',
          retryRun: 4,
          retryCreatedAt: newIdentity.createdAt,
        },
      ],
    ]);
    await act(async () => response.resolve({ sent: true }));
    expect(host.textContent).toContain('Retry requested');
  } finally {
    api.subagentDetail = originalDetail;
    api.messageSubagent = originalMessage;
    await act(async () => root.unmount());
    dom.restore();
  }
});

test('worker totals can exceed the limit for a single run', () => {
  const html = renderToStaticMarkup(
    retryPanel({ ...failed, turns: 12, maxTurns: 7 }),
  );
  expect(html).toContain('total turns 12');
  expect(html).toContain('limit 7 per run');
  expect(renderToStaticMarkup(retryPanel(failed))).toContain(
    'per-run limit unknown',
  );
});

const running: SubagentSummary = {
  ...child,
  mode: 'background',
  status: 'running',
  toolGate: { run: 2, revision: 0, held: false },
};

test('viewers see held status and consequences without worker controls', () => {
  const html = renderToStaticMarkup(
    retryPanel(
      {
        ...running,
        toolGate: { run: 2, revision: 1, held: true },
      },
      false,
    ),
  );
  expect(html).toContain('Tools held');
  expect(html).toContain('Holding blocks future tools only');
  expect(html).toContain('In-flight work, model charges');
  expect(html).not.toContain('>Resume tools</button>');
  expect(html).not.toContain('>Stop</button>');
  expect(html).not.toContain('<form');
});

test('gate actions require matching fresh detail and wait for authoritative updates', async () => {
  const dom = installDomShim();
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const originalFetch = globalThis.fetch;
  const originalDetail = api.subagentDetail;
  const response = Promise.withResolvers<Response>();
  const calls: unknown[] = [];
  let detailWorker = running;
  function nodes(node: FakeNode): FakeNode[] {
    return [node, ...node.childNodes.flatMap(nodes)];
  }
  function props(tag: string, text?: string) {
    const node = nodes(host).find(
      (n) =>
        n.tagName === tag && (text === undefined || n.textContent === text),
    )!;
    return Reflect.get(
      node,
      Object.keys(node).find((key) => key.startsWith('__reactProps$'))!,
    );
  }
  const render = (worker: SubagentSummary, drive = true) =>
    act(async () => root.render(retryPanel(worker, drive, 'thread/1')));
  const body = (revision: number, held: boolean) => ({
    createdAt: running.createdAt,
    run: 2,
    revision,
    held,
  });
  try {
    api.subagentDetail = async () => ({
      subagent: detailWorker,
      transcript: [],
    });
    globalThis.fetch = Object.assign(
      async (url: RequestInfo | URL, init?: RequestInit) => {
        calls.push([url, init?.method, JSON.parse(String(init?.body))]);
        return response.promise.then((res) => res.clone());
      },
      { preconnect: () => {} },
    );
    await render(running);
    const hold = props('BUTTON', 'Hold tools').onClick;
    await render(running, false);
    act(() => hold());
    expect(calls).toEqual([]);
    await render(running);
    act(() => {
      props('BUTTON', 'Hold tools').onClick();
      hold();
    });
    const path = '/api/mate/threads/thread%2F1/subagents/a/tool-gate';
    expect(calls).toEqual([[path, 'POST', body(0, true)]]);
    expect(host.textContent).toContain('Tools not held');
    expect(props('BUTTON', 'Stop').disabled).toBe(false);
    await act(async () => response.resolve(Response.json({ updated: true })));
    expect(host.textContent).toContain('Tools not held');
    expect(props('BUTTON', 'Hold tools').disabled).toBe(true);
    act(() => hold());
    const held: SubagentSummary = {
      ...running,
      toolGate: { run: 2, revision: 1, held: true },
    };
    await render(held);
    expect(props('BUTTON', 'Resume tools').disabled).toBe(true);
    expect(props('INPUT').disabled).toBe(true);
    expect(props('BUTTON', 'Queue follow-up').disabled).toBe(true);
    expect(props('BUTTON', 'Stop').disabled).toBe(false);
    detailWorker = held;
    await render({ ...held, turns: 2 });
    expect(props('BUTTON', 'Resume tools').disabled).toBe(false);
    act(() => hold());
    expect(calls).toHaveLength(1);
    await act(async () => props('BUTTON', 'Resume tools').onClick());
    expect(calls).toEqual([
      [path, 'POST', body(0, true)],
      [path, 'POST', body(1, false)],
    ]);
    expect(host.textContent).toContain('Tools held');
    detailWorker = {
      ...running,
      toolGate: { run: 2, revision: 2, held: false },
    };
    await render(detailWorker);
    expect(props('INPUT').disabled).toBe(false);
    expect(props('BUTTON', 'Hold tools').disabled).toBe(false);
    const previousRunClick = props('BUTTON', 'Hold tools').onClick;
    await render({
      ...detailWorker,
      toolGate: { run: 3, revision: 0, held: false },
    });
    expect(props('BUTTON', 'Hold tools').disabled).toBe(true);
    await render({ ...detailWorker, createdAt: '2025-06-05T10:30:00Z' });
    expect(props('BUTTON', 'Hold tools').disabled).toBe(true);
    act(() => previousRunClick());
    expect(calls).toHaveLength(2);
    await render({ ...detailWorker, status: 'idle' });
    expect(host.textContent).not.toContain('Hold tools');
  } finally {
    globalThis.fetch = originalFetch;
    api.subagentDetail = originalDetail;
    await act(async () => root.unmount());
    dom.restore();
  }
});

test('Inspector reports usage without spend warnings', () => {
  for (const subagents of [[], [{ ...child, costUsd: 100 }]]) {
    const html = renderToStaticMarkup(
      <TestPanel
        threadId="t"
        subagents={subagents}
        selectedId="a"
        onSelect={() => {}}
        canDrive={false}
        onRefresh={() => {}}
      />,
    );
    expect(html).not.toMatch(/spend warning/i);
    expect(html).toContain(
      subagents.length ? 'Reported worker usage' : 'No assignments yet.',
    );
  }
});

test('pending messages stay separate from new retry instructions and the Inspector shows the latest intervention', () => {
  const worker = {
    ...failed,
    pendingReview: ['Check the old branch'],
    lastIntervention: 'Changed scope',
  };
  const html = renderToStaticMarkup(retryPanel(worker));
  expect(html).toContain('Unsent messages');
  const viewer = renderToStaticMarkup(retryPanel(worker, false));
  expect(viewer).not.toContain('Check the old branch');
  expect(viewer).not.toContain('Preview retry');
  expect(html).toContain('Retry is optional');
  expect(html).toContain('They won’t send on retry. No approval is required.');
  expect(html.match(/Check the old branch/g)).toHaveLength(1);
  expect(html).toContain('Last intervention: Changed scope');
  expect(html).toContain('Preview retry');
  expect(
    renderToStaticMarkup(retryPanel({ ...worker, stopping: true })),
  ).not.toContain('Preview retry');
  const stopping = renderToStaticMarkup(
    retryPanel({ ...running, stopping: true }),
  );
  expect(stopping).toContain('Stopping');
  expect(stopping).not.toContain('>Stop</button>');
  expect(stopping).not.toContain('Hold tools');
  expect(stopping).not.toContain('<form');
});

test('Inspector puts live work before closed history without opening an old transcript', () => {
  const html = renderToStaticMarkup(
    <TestPanel
      threadId="thread"
      selectedId={null}
      subagents={[child, { ...other, status: 'running', title: 'Active work' }]}
      onSelect={() => {}}
      canDrive={false}
      onRefresh={() => {}}
    />,
  );
  expect(html.indexOf('Active work')).toBeGreaterThan(0);
  expect(html.indexOf('History · 1')).toBeGreaterThan(
    html.indexOf('Active work'),
  );
  expect(html).toMatch(/<details><summary[^>]*>History/);
  expect(html).not.toContain('Needs attention');
  expect(
    renderToStaticMarkup(
      <TestPanel
        threadId="thread"
        selectedId={null}
        subagents={[child]}
        onSelect={() => {}}
        canDrive={false}
        onRefresh={() => {}}
      />,
    ),
  ).not.toContain('Transcript');
});

test('failure recovery follows warnings and precedes handoff details', () => {
  const worker = {
    ...failed,
    error: 'Preview timed out.',
    handoff: {
      source: 'structured' as const,
      status: 'failed' as const,
      summary: 'Preview timed out.',
    },
  };
  const html = renderToStaticMarkup(retryPanel(worker));
  expect(html.match(/Preview timed out\./g)).toHaveLength(1);
  expect(html).toMatch(
    /Preview timed out.*Check for partial work.*Preview retry.*Handoff.*Transcript/s,
  );
  expect(renderToStaticMarkup(retryPanel(worker, false))).toContain(
    'No retry is available',
  );
});

test('only current outcomes need intervention; unsent instructions remain private history', () => {
  const old = {
    pendingReview: ['Private draft'],
    error: 'aborted',
    handoff: {
      summary: 'Interrupted',
      status: 'failed',
      source: 'text-fallback',
    },
  } as const;
  const recovered: SubagentSummary = {
    ...child,
    mode: 'background',
    run: 2,
    status: 'idle',
    pendingReview: old.pendingReview,
  };
  const groups = missionSummary([
    { ...child, ...old, id: 'live', status: 'running' },
    recovered,
    { ...child, ...old, id: 'cancel', status: 'aborted' },
    {
      ...child,
      ...old,
      id: 'timeout',
      status: 'aborted',
      error: 'subagent timed out',
    },
    ...(['partial', 'blocked', 'failed'] as const).map((status) => ({
      ...child,
      id: status,
      handoff: { ...old.handoff, status },
    })),
  ]).groups;
  expect(groups.Running.map((x) => x.id)).toEqual(['live']);
  expect(groups.History.map((x) => x.id)).toEqual(['a', 'cancel']);
  expect(groups['Needs you'].map((x) => x.id)).toEqual([
    'timeout',
    'partial',
    'blocked',
    'failed',
  ]);
  const html = renderToStaticMarkup(retryPanel(recovered));
  expect(html).toContain('History · 1');
  expect(html).toContain('Private draft');
  expect(html).not.toContain('Preview retry');
  expect(renderToStaticMarkup(retryPanel(recovered, false))).not.toContain(
    'Private draft',
  );
});

test('late failure, duplicate completion and running events cannot roll back a retry or stop', () => {
  const original = { ...failed, run: 3, updatedAt: '2026-01-01T00:00:00Z' };
  const retry: SubagentSummary = {
    ...child,
    mode: 'background',
    run: 4,
    status: 'running',
  };
  const complete: SubagentSummary = { ...retry, status: 'idle' };
  let rows = upsertSubagent([original], retry);
  expect(upsertSubagent(rows, original)).toEqual([retry]);
  rows = upsertSubagent(rows, complete);
  for (const event of [original, complete, retry])
    rows = upsertSubagent(rows, event);
  expect(rows).toEqual([complete]);
  const stopped: SubagentSummary = { ...retry, status: 'aborted' };
  rows = upsertSubagent(rows, { ...retry, stopping: true });
  expect(upsertSubagent(rows, complete)[0]?.stopping).toBe(true);
  expect(upsertSubagent(upsertSubagent(rows, stopped), retry)).toEqual([
    stopped,
  ]);
});
