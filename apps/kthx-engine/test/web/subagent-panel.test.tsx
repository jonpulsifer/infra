import { expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { api } from '../../src/web/views/mate/lib/api.ts';
import type { SubagentSummary } from '../../src/web/views/mate/lib/types.ts';
import { SubagentPanel } from '../../src/web/views/mate/subagent-panel.tsx';
import { installDomShim } from '../harness/dom.ts';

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
