import { expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { AgentsTab } from '../../src/web/views/mate/agents.tsx';
import { AutomationEditor } from '../../src/web/views/mate/automation-editor.tsx';
import type { ScheduledAutomation } from '../../src/web/views/mate/lib/types.ts';
import { type FakeNode, installDomShim } from '../harness/dom.ts';
import { chooseMenuOption } from '../harness/picker.ts';

function nodes(node: FakeNode): FakeNode[] {
  return [node, ...node.childNodes.flatMap(nodes)];
}
function props(node: FakeNode) {
  const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'))!;
  return Reflect.get(node, key) as {
    value: string;
    onChange(event: unknown): void;
    onSubmit(event: unknown): void;
  };
}

async function edit(
  editor: ReactNode,
  change: (root: FakeNode, body: FakeNode) => void | Promise<void>,
) {
  const dom = installDomShim();
  const container = dom.document.createElement('div');
  const root = createRoot(container as unknown as Element);
  const original = globalThis.fetch;
  const catalogue = {
    agents: [
      {
        id: 'helper',
        mode: 'interactive',
        builtIn: false,
        tools: [],
        definition: {
          prompt: '',
          setup: '',
          tools: null,
          skills: null,
          repositories: [],
          enginePolicy: { role: 'viewer', allowedCommands: ['listApps'] },
          siteAccess: { maxRole: 'viewer' },
        },
      },
    ],
    repositories: [],
    skills: [],
    customTools: [],
  };
  const writes: unknown[] = [];
  try {
    globalThis.fetch = (async (input, init) => {
      if (String(input).endsWith('/listAppRows'))
        return Response.json({
          ok: true,
          value: {
            rows: [
              { kind: 'app', app: { name: 'one' } },
              { kind: 'app', app: { name: 'two' } },
              { kind: 'site', site: { name: 'notes' } },
            ],
            sites: { state: 'ok' },
            next: null,
          },
        });
      if (init?.method === 'PUT') writes.push(JSON.parse(String(init.body)));
      return Response.json(catalogue);
    }) as typeof fetch;
    await act(async () => root.render(editor));
    await change(container, dom.document.body);
    await act(async () => {
      props(nodes(container).find((n) => n.tagName === 'FORM')!).onSubmit({
        preventDefault() {},
      });
    });
    expect(writes).toHaveLength(1);
    return writes[0];
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = original;
    dom.restore();
  }
}

test('editing a schedule preserves custom presets, all repositories, site limits and command scope', async () => {
  const saved: ScheduledAutomation = {
    id: 'nightly',
    title: 'Nightly',
    prompt: 'Check',
    profile: 'helper',
    enabled: true,
    schedule: { time: '02:00', timezone: 'UTC', weekday: null },
    githubPolicy: {
      mode: 'selected',
      repos: [
        {
          repo: 'team/one',
          preset: 'custom',
          permissions: { contents: 'read' },
        },
        { repo: 'team/two', preset: 'read' },
      ],
    },
    enginePolicy: {
      role: 'viewer',
      allowedApps: ['one'],
      allowedCommands: ['listApps'],
    },
    siteAccess: { maxRole: 'viewer', allowedSites: ['notes'] },
  };
  const result = await edit(
    <AutomationEditor
      id={saved.id}
      catalogue={{ profiles: ['helper'], automations: [saved] }}
      onNavigate={() => {}}
    />,
    (root) => {
      const title = nodes(root).find(
        (n) => n.getAttribute('id') === 'automation-name',
      )!;
      act(() => props(title).onChange({ target: { value: 'New title' } }));
    },
  );
  expect(result).toMatchObject({
    title: 'New title',
    githubPolicy: saved.githubPolicy,
    enginePolicy: saved.enginePolicy,
    siteAccess: saved.siteAccess,
  });
});

test('live app and site picks save names without changing the command scope', async () => {
  const result = await edit(<AgentsTab />, async (root, body) => {
    const picker = (label: string) =>
      nodes(root).find((n) => n.getAttribute('aria-label') === label)!;
    await chooseMenuOption(picker('Add apps'), body, 'one');
    await chooseMenuOption(picker('Add apps'), body, 'two');
    await chooseMenuOption(picker('Add sites'), body, 'notes');
  });
  expect(result).toMatchObject({
    enginePolicy: {
      role: 'viewer',
      allowedCommands: ['listApps'],
      allowedApps: ['one', 'two'],
    },
    siteAccess: { maxRole: 'viewer', allowedSites: ['notes'] },
  });
});
