import { expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { api } from '../../src/web/views/mate/lib/api.ts';
import { missionSummary } from '../../src/web/views/mate/lib/mission.ts';
import type { SubagentSummary } from '../../src/web/views/mate/lib/types.ts';
import { SubagentPanel } from '../../src/web/views/mate/subagent-panel.tsx';
import { type FakeNode, installDomShim } from '../harness/dom.ts';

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
    <SubagentPanel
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
  expect(groups.Attention.map((x) => x.id)).toEqual(['a', 'c']);
  expect(groups.Artifacts).toEqual([blocked]);
  expect(usage).toEqual({
    costUsd: 0.25,
    costEstimated: true,
    totalTokens: 620,
    toolCount: 5,
  });
});

test('Mission Control shows handoff evidence as text and keeps observers read-only', () => {
  const html = renderToStaticMarkup(
    <SubagentPanel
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
    'Needs attention',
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
