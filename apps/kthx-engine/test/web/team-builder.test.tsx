import { expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Screen } from '../../src/web/app.tsx';
import type {
  TeamDefinition,
  TeamRecord,
  TeamVersion,
} from '../../src/web/views/mate/lib/types.ts';
import { type FakeNode, installDomShim } from '../harness/dom.ts';

const definition: TeamDefinition = {
  id: 'releases',
  name: 'Release crew',
  description: 'Ship releases',
  coordinator: 'lead',
  members: ['reviewer'],
  delegationFlow: 'Ask for review.',
};
const by = { at: 1000, actor: 'owner' };
const published: TeamRecord = {
  id: definition.id,
  revision: 3,
  live: definition,
  history: [{ ...by, revision: 3, definition, kind: 'published' }],
};
const base = '/api/mate/admin/teams';
const agents = [
  'lead',
  'reviewer',
  'blocked',
  'outside',
  'scheduled',
  'personal',
].map((id) => ({
  id,
  mode: id === 'scheduled' ? 'automation' : 'interactive',
  personalChat: id === 'personal',
  tools: [],
  definition: {
    prompt: '',
    tools: null,
    skills: null,
    setup: '',
    repositories: [],
    teammates: id === 'lead' ? ['reviewer', 'blocked'] : undefined,
  },
  peerOptions: [
    { id: 'reviewer', roles: ['inspect'] },
    { id: 'outside', roles: ['inspect'] },
    { id: 'blocked', roles: [], reason: 'Workspace access denied.' },
  ],
}));

function nodes(node: FakeNode): FakeNode[] {
  return [node, ...node.childNodes.flatMap(nodes)];
}
function props(node: FakeNode) {
  const key = Object.keys(node).find((key) => key.startsWith('__reactProps$'))!;
  return Reflect.get(node, key) as {
    name?: string;
    disabled?: boolean;
    readOnly?: boolean;
    value: string;
    checked?: boolean;
    onClick(): void;
    onChange(event: { currentTarget: { value: string } }): void;
  };
}

function mount({
  teams = [published],
  canReviewMemory = false,
  canManageAgents = true,
}: {
  teams?: TeamRecord[];
  canReviewMemory?: boolean;
  canManageAgents?: boolean;
} = {}) {
  const calls: { path: string; method: string; body?: unknown }[] = [];
  const responses: Response[] = [];
  const dom = installDomShim({
    confirm: () => true,
    fetch: async (path: string, init: RequestInit) => {
      calls.push({
        path,
        method: init.method ?? 'GET',
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (path === '/api/mate/me')
        return Response.json({
          person: { id: 'human', admin: false, superAdmin: canReviewMemory },
          canManageAgents,
        });
      if (path === '/api/mate/admin/agents')
        return Response.json({
          agents,
          repositories: [],
          skills: [],
          customTools: [],
        });
      if (path === base) return Response.json({ teams, canReviewMemory });
      return (
        responses.shift() ??
        Response.json({ error: 'Unexpected request' }, { status: 500 })
      );
    },
  });
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const render = (path: string) =>
    root.render(<Screen path={path} onNavigate={render} />);
  const button = (label: string) =>
    props(
      nodes(host).find(
        (n) =>
          n.tagName === 'BUTTON' &&
          (n.textContent === label || n.getAttribute('aria-label') === label),
      )!,
    );
  const field = (name: string, member?: string) =>
    props(
      nodes(host).find(
        (n) =>
          ['INPUT', 'TEXTAREA', 'SELECT'].includes(n.tagName) &&
          props(n).name === name &&
          (!member || props(n).value === member),
      )!,
    );
  return {
    calls,
    host,
    button,
    field,
    reply: (body: unknown, status = 200) =>
      responses.push(Response.json(body, { status })),
    open: (path = '/agents?section=teams') => act(async () => render(path)),
    click: (label: string) => act(async () => button(label).onClick()),
    change: (name: string, value: string) =>
      act(async () =>
        field(name, name === 'members' ? value : undefined).onChange({
          currentTarget: { value },
        }),
      ),
    async close() {
      await act(async () => root.unmount());
      dom.restore();
    },
  };
}

test('Agent managers without scheduling can open Team Builder and save only explicit eligible named members', async () => {
  const ui = mount({ teams: [] });
  try {
    await ui.open('/agents');
    expect(ui.calls.some(({ path }) => path === base)).toBe(false);
    expect(ui.host.textContent).not.toContain('Automations');
    await ui.click('Team Builder');
    await ui.change('id', '1invalid');
    await ui.change('name', definition.name);
    await ui.change('coordinator', 'lead');
    expect(ui.host.textContent).not.toContain('scheduled');
    expect(ui.host.textContent).not.toContain('personal');
    expect(ui.host.textContent).toContain('Workspace access denied.');
    expect(ui.host.textContent).toContain(
      'Outside the coordinator’s peer allowlist.',
    );
    expect(ui.field('members', 'blocked').disabled).toBe(true);
    expect(ui.field('members', 'outside').disabled).toBe(true);
    expect(ui.field('members', 'reviewer').checked).toBe(false);
    expect(
      nodes(ui.host)
        .filter(
          (node) => node.tagName === 'INPUT' && props(node).name === 'members',
        )
        .map((node) => props(node).value),
    ).toEqual(['reviewer', 'blocked', 'outside']);
    await ui.change('members', 'reviewer');
    await ui.change('description', definition.description);
    await ui.change('delegationFlow', definition.delegationFlow);
    expect(ui.button('Save draft').disabled).toBe(true);
    await ui.change('id', definition.id);
    const version: TeamVersion = {
      ...by,
      revision: 1,
      kind: 'draft',
      definition,
    };
    ui.reply({
      team: { id: definition.id, revision: 1, live: null, history: [version] },
    });
    await ui.click('Save draft');
    expect(ui.calls.at(-1)).toEqual({
      path: `${base}/releases`,
      method: 'PUT',
      body: { definition, expectedRevision: 0, kind: 'draft' },
    });
    expect(ui.field('id').readOnly).toBe(true);
    expect(ui.host.textContent).toContain('Not published');
    expect(ui.host.textContent).not.toContain('+team:');
    expect(ui.host.textContent).not.toContain('Publish team');
    await ui.click('Agent Builder');
    expect(ui.host.textContent).toContain('Save agent');
  } finally {
    await ui.close();
  }
});

test('preview compares a saved draft with live, editing invalidates preview and restore never publishes', async () => {
  const draft = {
    ...definition,
    name: 'Next release',
    coordinator: 'outside',
    members: ['blocked'],
  };
  const saved: TeamVersion = {
    ...by,
    revision: 4,
    kind: 'draft',
    definition: draft,
  };
  const ui = mount({
    teams: [
      { ...published, revision: 4, history: [saved, ...published.history] },
    ],
  });
  try {
    await ui.open();
    expect(ui.field('name').value).toBe(draft.name);
    expect(ui.host.textContent).toContain(
      `Published version · ${definition.name}`,
    );
    expect(ui.host.textContent).not.toContain('Memory review');
    expect(ui.calls.some(({ path }) => path.endsWith('/memory'))).toBe(false);
    ui.reply({ warnings: ['No eligible roles.'] });
    await ui.click('Preview changes');
    expect(ui.calls.at(-1)).toEqual({
      path: `${base}/releases/preview`,
      method: 'POST',
      body: { definition: draft },
    });
    expect(ui.host.textContent).toContain('No eligible roles.');
    expect(ui.host.textContent).toContain('starts on the next turn');
    expect(ui.host.textContent).toContain('Removing reviewer');
    await ui.change('members', 'blocked');
    expect(ui.host.textContent).not.toContain('Publish team');
    await ui.change('members', 'reviewer');
    const revised = { ...draft, members: ['reviewer'] };
    ui.reply({ warnings: [] });
    await ui.click('Preview changes');
    ui.reply({
      team: {
        ...published,
        revision: 5,
        live: revised,
        history: [
          { ...by, revision: 5, definition: revised, kind: 'published' },
          saved,
          ...published.history,
        ],
      },
    });
    await ui.click('Publish team');
    expect(ui.calls.at(-1)).toEqual({
      path: `${base}/releases`,
      method: 'PUT',
      body: { definition: revised, expectedRevision: 4, kind: 'published' },
    });
    expect(ui.host.textContent).toContain('+team:releases');
    await ui.click('History3');
    await ui.click('Restore revision 3 to draft');
    expect(ui.field('name').value).toBe(definition.name);
    expect(ui.host.textContent).toContain('unsaved draft');
    expect(ui.calls.filter(({ method }) => method === 'PUT')).toHaveLength(1);
    ui.reply({ error: 'Stale revision' }, 409);
    await ui.click('Save draft');
    expect(ui.calls.at(-1)?.body).toEqual({
      definition,
      expectedRevision: 5,
      kind: 'draft',
    });
    expect(ui.field('name').value).toBe(definition.name);
    expect(ui.host.textContent).toContain('Reload teams');
    expect(ui.button('Save draft').disabled).toBe(true);
  } finally {
    await ui.close();
  }
});

test('memory review diffs plain text, uses the memory revision and blocks stale decisions until refresh', async () => {
  const ui = mount({ canReviewMemory: true });
  const proposal = {
    ...by,
    id: 'p1',
    revision: 7,
    text: 'Keep\n<script>new</script>\nTail',
  };
  const memory = {
    text: 'Keep\nOld\nTail',
    revision: 7,
    proposals: [proposal],
    history: [],
  };
  try {
    await ui.open();
    ui.reply(memory);
    await ui.click('Memory review');
    const path = `${base}/releases/memory`;
    expect(ui.calls.at(-1)).toMatchObject({ path, method: 'GET' });
    expect(nodes(ui.host).find((n) => n.tagName === 'DEL')?.textContent).toBe(
      'Old\n',
    );
    expect(nodes(ui.host).find((n) => n.tagName === 'INS')?.textContent).toBe(
      '<script>new</script>\n',
    );
    expect(nodes(ui.host).some((n) => n.tagName === 'SCRIPT')).toBe(false);
    ui.reply({ error: 'Stale note' }, 409);
    await ui.click('Approve');
    expect(ui.calls.at(-1)).toEqual({
      path,
      method: 'POST',
      body: { id: 'p1', decision: 'approve', expectedRevision: 7 },
    });
    expect(ui.button('Reject').disabled).toBe(true);
    ui.reply({
      ...memory,
      revision: 8,
      proposals: [{ ...proposal, id: 'p2', revision: 8, text: '' }],
    });
    await ui.click('Refresh memory');
    expect(ui.host.textContent).toContain('Remove all Team memory.');
    ui.reply({ ...memory, revision: 8, proposals: [] });
    await ui.click('Reject');
    expect(ui.calls.at(-1)).toEqual({
      path,
      method: 'POST',
      body: { id: 'p2', decision: 'reject', expectedRevision: 8 },
    });
    expect(ui.host.textContent).toContain('No proposals awaiting review.');
    expect(ui.calls.some(({ method }) => method === 'PUT')).toBe(false);
  } finally {
    await ui.close();
  }
});

test('Team Builder deep links retain the agent management gate', async () => {
  const ui = mount({ canManageAgents: false });
  try {
    await ui.open();
    expect(ui.host.textContent).toContain('Agent management access required');
    expect(ui.calls.map(({ path }) => path)).toEqual(['/api/mate/me']);
  } finally {
    await ui.close();
  }
});

test('missing members stay visible until removed and a rejected preview cannot publish', async () => {
  const missing = { ...definition, members: ['retired', 'reviewer'] };
  const ui = mount({
    teams: [
      {
        ...published,
        live: missing,
        history: [
          { ...by, kind: 'published', revision: 3, definition: missing },
        ],
      },
    ],
  });
  try {
    await ui.open();
    expect(ui.field('members', 'retired').checked).toBe(true);
    expect(ui.host.textContent).toContain(
      'No longer a named interactive agent.',
    );
    expect(ui.button('Preview changes').disabled).toBe(true);
    await ui.change('members', 'retired');
    expect(ui.button('Preview changes').disabled).toBe(false);
    ui.reply({ error: 'Coordinator no longer available.' });
    await ui.click('Preview changes');
    expect(ui.calls.at(-1)?.body).toEqual({ definition });
    expect(ui.host.textContent).toContain('Coordinator no longer available.');
    expect(ui.host.textContent).not.toContain('Publish team');
    await ui.click('New team');
    expect(ui.field('id').value).toBe('');
    await ui.change('id', definition.id);
    expect(ui.host.textContent).toContain('That Team ID already exists.');
    expect(ui.calls.filter(({ method }) => method === 'PUT')).toHaveLength(0);
  } finally {
    await ui.close();
  }
});

test('approving a note advances memory history without replacing the unsaved configuration', async () => {
  const ui = mount({ canReviewMemory: true });
  const text = 'Review the runbook first.';
  try {
    await ui.open();
    await ui.change('name', 'Unsaved name');
    ui.reply({
      text: '',
      revision: 0,
      history: [],
      proposals: [{ ...by, id: 'first', revision: 0, text }],
    });
    await ui.click('Memory review');
    ui.reply({
      text,
      revision: 1,
      history: [{ ...by, text, revision: 1 }],
      proposals: [],
    });
    await ui.click('Approve');
    expect(ui.calls.at(-1)?.body).toEqual({
      id: 'first',
      decision: 'approve',
      expectedRevision: 0,
    });
    expect(ui.host.textContent).toContain('Memory history (1)');
    expect(ui.host.textContent).toContain(text);
    await ui.click('Configuration');
    expect(ui.field('name').value).toBe('Unsaved name');
    expect(ui.host.textContent).not.toContain(text);
    expect(ui.host.textContent).toContain('Published · r3');
    expect(ui.button('Save draft').disabled).toBe(false);
    await ui.click('Discard changes');
    expect(ui.field('name').value).toBe(definition.name);
    expect(ui.button('Save draft').disabled).toBe(true);
  } finally {
    await ui.close();
  }
});
