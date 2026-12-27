import { expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { PeopleAccess } from '../../src/web/views/mate/people-access.tsx';
import { type FakeNode, installDomShim } from '../harness/dom.ts';

async function directory(
  run: (ui: {
    host: FakeNode;
    click: (label: string) => Promise<void>;
    change: (key: string | number, value: string | boolean) => Promise<void>;
    writes: unknown[];
    dirty: () => boolean;
    confirm: (allowed: boolean) => void;
  }) => Promise<void>,
  status = 200,
  canEdit = true,
) {
  const dom = installDomShim();
  const original = globalThis.fetch;
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const writes: unknown[] = [];
  const base = {
    profile: 'helper',
    revision: 4,
    superAdminSource: 'default',
    registryAdmin: false,
    admin: false,
    canManageAgents: false,
    registryAgentManager: false,
    agentGrants: ['writer'],
    superAdmin: false,
    owner: false,
    turnsToday: 5,
    lastChatAt: null,
    history: [],
  };
  const user = {
    ...base,
    id: 'casey',
    name: 'Casey',
    logins: ['c@example.com'],
  };
  const data = {
    people: [
      {
        ...base,
        owner: true,
        id: 'riley',
        name: 'Riley',
        logins: ['r@example.com'],
        admin: true,
        superAdmin: true,
        superAdminSource: 'owner',
      },
      user,
    ],
    targets: [
      { key: 'writer', name: 'Writer' },
      { key: 'team_studio@designer', name: 'Studio', coordinator: 'Designer' },
    ],
    canEdit,
  };
  let dirty = false;
  globalThis.fetch = (async (input, init) => {
    if (init?.method === 'PUT') {
      const body = JSON.parse(String(init.body));
      writes.push([String(input), body]);
      if (status !== 200) return Response.json({ error: 'Stale' }, { status });
      const before = {
        superAdmin: user.superAdmin,
        agentGrants: user.agentGrants,
      };
      Object.assign(user, {
        ...body,
        revision: user.revision + 1,
        history: [{ revision: 5, actor: 'riley', at: 1, before, after: body }],
      });
    }
    return Response.json(data);
  }) as typeof fetch;
  function nodes(n: FakeNode): FakeNode[] {
    return [n, ...n.childNodes.flatMap(nodes)];
  }
  const props = (n: FakeNode) =>
    Reflect.get(
      n,
      Object.keys(n).find((key) => key.startsWith('__reactProps'))!,
    );
  const click = async (label: string) =>
    act(async () => {
      const b = nodes(host).find(
        (n) =>
          n.tagName === 'BUTTON' &&
          (n.textContent === label || n.getAttribute('aria-label') === label),
      );
      if (!b) throw Error(`Missing ${label}`);
      props(b).onClick();
      await Bun.sleep(0);
    });
  const change = async (key: string | number, value: string | boolean) =>
    act(async () => {
      const inputs = nodes(host).filter((n) => n.tagName === 'INPUT');
      const field =
        typeof key === 'number'
          ? inputs[key]
          : inputs.find((n) => n.getAttribute('aria-label') === key);
      if (!field) throw Error(`Missing input ${key}`);
      props(field).onChange({ target: { value, checked: value } });
    });
  const previous = window.confirm;
  try {
    await act(async () => {
      root.render(
        <PeopleAccess
          onSaved={() => {}}
          onDirtyChange={(value) => {
            dirty = value;
          }}
        />,
      );
      await Bun.sleep(0);
    });
    await run({
      host,
      click,
      change,
      writes,
      dirty: () => dirty,
      confirm: (allowed) => {
        window.confirm = () => allowed;
      },
    });
  } finally {
    await act(async () => root.unmount());
    window.confirm = previous;
    globalThis.fetch = original;
    dom.restore();
  }
}

test('search, owner lock and a revisioned team assignment for just one member', async () =>
  directory(async ({ host, click, change, writes, dirty }) => {
    await click('Review Riley (@riley)');
    expect(host.textContent).toContain('Owner access is fixed');
    expect(host.textContent).not.toContain('Save access');
    await click('All people');
    await change('Find a person', 'c@example.com');
    expect(host.textContent).not.toContain('Riley');
    await click('Review Casey (@casey)');
    expect(host.textContent).toContain('Team · Designer');
    await change(2, true);
    expect(dirty()).toBe(true);
    await click('Save access');
    expect(writes).toEqual([
      [
        '/api/mate/admin/people/casey',
        {
          expectedRevision: 4,
          superAdmin: false,
          agentGrants: ['writer', 'team_studio@designer'],
        },
      ],
    ]);
    expect(dirty()).toBe(false);
    expect(host.textContent).toContain('Access history (1)');
    expect(host.textContent).toContain('@riley · Revision 5');
    expect(host.textContent).toContain('Add Studio');
  }));

test('promotion needs confirmation and preserves individual assignments', async () =>
  directory(async ({ host, click, change, writes, dirty, confirm }) => {
    await click('Review Casey (@casey)');
    await change(0, true);
    expect(host.textContent).toContain('Grant superadmin');
    expect(host.textContent).not.toContain('Team · Designer');
    confirm(false);
    await click('All people');
    await click('Save access');
    expect(writes).toEqual([]);
    expect(dirty()).toBe(true);
    confirm(true);
    await click('Save access');
    expect(writes).toEqual([
      [
        '/api/mate/admin/people/casey',
        { expectedRevision: 4, superAdmin: true, agentGrants: ['writer'] },
      ],
    ]);
    expect(dirty()).toBe(false);
  }));

test('stale revisions keep the draft until an explicit reload', async () =>
  directory(async ({ host, click, change, writes, dirty, confirm }) => {
    await click('Review Casey (@casey)');
    await change(1, false);
    await click('Save access');
    expect(host.textContent).toContain('Access changed elsewhere');
    expect(host.textContent).not.toContain('Save access');
    expect(dirty()).toBe(true);
    confirm(false);
    await click('Reload latest');
    expect(dirty()).toBe(true);
    confirm(true);
    await click('Reload latest');
    expect(dirty()).toBe(false);
    expect(writes).toHaveLength(1);
  }, 409));

test('administrators without direct owner access can inspect but never save', async () =>
  directory(
    async ({ host, click }) => {
      await click('Review Casey (@casey)');
      expect(host.textContent).toContain('Read only');
      expect(host.textContent).not.toContain('Save access');
    },
    200,
    false,
  ));
