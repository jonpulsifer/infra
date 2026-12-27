import { expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  AppListItem,
  DatastoreListItem,
} from '../../src/commands/views.ts';
import { Sheet } from '../../src/web/ui/sheet.tsx';
import {
  attachmentOptions,
  DatastoreInspector,
} from '../../src/web/views/operations/datastore-actions.tsx';
import { DatastoreDetail } from '../../src/web/views/operations/datastore-detail.tsx';
import {
  DatastoreLedger,
  DatastoresScreen,
  SiteDatabaseInspector,
} from '../../src/web/views/operations/datastores.tsx';
import { SiteDatabase } from '../../src/web/views/sites/inspectors.tsx';
import { APP_ROWS, SITE_VIEW } from '../fixtures/scenarios.ts';
import { type FakeNode, installDomShim } from '../harness/dom.ts';

const store: DatastoreListItem = {
  id: 'store',
  name: 'primary',
  engine: 'postgres',
  phase: 'LIVE',
  provenance: 'managed',
  vesselId: 'one',
  target: 'First cluster',
  clusterLocal: true,
  requestedStorageGiB: 20,
  provisioned: true,
  appId: null,
  attachedTo: null,
  at: '2026-04-01T12:00:00Z',
  when: '1m ago',
};
function app(id: string, placedVesselIds: string[]): AppListItem {
  return {
    id,
    name: 'beacon',
    placedVesselIds,
    kind: 'service',
    phase: 'LIVE',
    target: 'kubernetes',
    vessel: 'one',
    url: '',
    urlLive: false,
    source: 'archive',
    artifact: 'image',
  };
}
const apps = [
  app('local', ['one']),
  app('mixed', ['one', 'two']),
  app('unplaced', []),
  app('remote', ['two']),
];
const attached = {
  ...store,
  id: 'second',
  name: 'orders',
  appId: 'local',
  attachedTo: 'beacon',
};

test('uses every placement, distinguishes same-name apps and explains blocked choices', () => {
  const options = attachmentOptions(store, apps, [store, attached]);
  expect(
    options.filter((item) => !item.disabled).map((item) => item.value),
  ).toEqual(['unplaced']);
  expect(options.find((item) => item.value === 'mixed')?.note).toContain(
    'another vessel',
  );
  expect(options.find((item) => item.value === 'local')?.note).toContain(
    'DATABASE_URL',
  );
  expect(new Set(options.map((item) => item.title)).size).toBe(4);
  const other = attachmentOptions(
    { ...store, engine: 'valkey', clusterLocal: false },
    apps,
    [attached],
  );
  expect(other.every((item) => !item.disabled)).toBe(true);
});

test('read-only rows retain facts and app identity but never offer a mutation', () => {
  const ok = async () => ({ ok: true }) as const;
  const html = renderToStaticMarkup(
    <DatastoreLedger
      datastores={[store, attached]}
      vessels={[
        { vesselId: 'one', label: 'First cluster', engines: ['postgres'] },
      ]}
      apps={apps}
      isAdmin={false}
      onNavigate={() => {}}
      onAttach={ok}
      onCreate={ok}
      onDestroy={ok}
      onDetach={ok}
    />,
  );
  expect(html).toContain('20 GiB');
  expect(html).toContain('beacon');
  expect(html).toContain('Unattached');
  expect(html).not.toContain('New datastore');
  expect(html).not.toContain('Attach app');
});

test('detail distinguishes legacy and external storage and never guesses a capacity', () => {
  const display = (row: DatastoreListItem) =>
    renderToStaticMarkup(
      <DatastoreDetail
        datastore={{ ...row, object: null }}
        onNavigate={() => {}}
      />,
    );
  const legacy = display({ ...attached, requestedStorageGiB: null });
  expect(legacy).toContain('Not recorded');
  expect(legacy).not.toContain('10 GiB');
  expect(legacy).toContain('Copy connection key');
  expect(legacy).toContain('DATABASE_URL');
  expect(legacy).toContain('Open app');
  const external = display({
    ...store,
    engine: 'valkey',
    provenance: 'external',
    requestedStorageGiB: null,
  });
  expect(external).toContain('External');
  expect(external).toContain('REDIS_URL');
  expect(external).not.toContain('DATABASE_URL');
});

function nodes(node: FakeNode): FakeNode[] {
  return [node, ...node.childNodes.flatMap(nodes)];
}
function props(node: FakeNode) {
  const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'))!;
  return Reflect.get(node, key) as {
    onClick(): void;
    onChange(event: unknown): void;
    disabled: boolean;
  };
}
async function mounted(
  view: ReactNode,
  check: (node: FakeNode) => Promise<void>,
) {
  const dom = installDomShim();
  const container = dom.document.createElement('div');
  const root = createRoot(container as unknown as Element);
  try {
    await act(async () => root.render(view));
    await check(container);
  } finally {
    await act(async () => root.unmount());
    dom.restore();
  }
}
function button(node: FakeNode, text: string) {
  return nodes(node).find(
    (n) => n.tagName === 'BUTTON' && n.textContent.includes(text),
  )!;
}
function change(node: FakeNode, value: string) {
  act(() =>
    props(nodes(node).find((n) => n.tagName === 'INPUT')!).onChange({
      target: { value },
    }),
  );
}

test('combines attachment and search filters and clears both from an empty result', async () => {
  const ok = async () => ({ ok: true }) as const;
  await mounted(
    <DatastoreLedger
      datastores={[store, attached]}
      vessels={[]}
      apps={apps}
      onNavigate={() => {}}
      onCreate={ok}
      onAttach={ok}
      onDetach={ok}
      onDestroy={ok}
    />,
    async (node) => {
      act(() => props(button(node, 'Available')).onClick());
      expect(node.textContent).toContain('primary');
      expect(node.textContent).not.toContain('orders');
      change(node, 'BEACON');
      expect(node.textContent).toContain('No matching datastores');
      act(() => props(button(node, 'Clear filters')).onClick());
      expect(node.textContent).toContain('primary');
      expect(node.textContent).toContain('orders');
      change(node, 'beacon');
      expect(node.textContent).not.toContain('primary');
      expect(node.textContent).toContain('orders');
    },
  );
});

function inspect(row: DatastoreListItem, calls: string[]) {
  const reject = async (id: string) => {
    calls.push(id);
    return { ok: false, message: 'Request refused' } as const;
  };
  return (
    <Sheet>
      <DatastoreInspector
        store={row}
        stores={[row]}
        apps={[]}
        actions={{ onAttach: reject, onDestroy: reject, onDetach: reject }}
        onNavigate={(path) => calls.push(path)}
        busy={false}
        setBusy={() => {}}
        onDone={() => calls.push('closed')}
      />
    </Sheet>
  );
}
test('detach requires confirmation, opens the exact app and keeps a refusal visible', async () => {
  const calls: string[] = [];
  await mounted(inspect(attached, calls), async (node) => {
    act(() => props(button(node, 'Open app')).onClick());
    expect(calls).toEqual(['/apps/local']);
    expect(button(node, 'Destroy datastore')).toBeUndefined();
    act(() => props(button(node, 'Detach app')).onClick());
    expect(calls).toHaveLength(1);
    await act(async () => props(button(node, 'Confirm detach')).onClick());
    expect(calls).toEqual(['/apps/local', 'second']);
    expect(node.textContent).toContain('Request refused');
  });
});
test('destruction requires an exact name and cancelling clears the confirmation', async () => {
  const calls: string[] = [];
  await mounted(inspect(store, calls), async (node) => {
    expect(node.textContent).toContain('No eligible apps');
    act(() => props(button(node, 'Destroy datastore')).onClick());
    const confirm = () => props(button(node, 'Confirm destruction'));
    change(node, 'other');
    expect(confirm().disabled).toBeTrue();
    change(node, store.name);
    expect(confirm().disabled).toBeFalse();
    act(() => props(button(node, 'Cancel')).onClick());
    act(() => props(button(node, 'Destroy datastore')).onClick());
    expect(confirm().disabled).toBeTrue();
    expect(calls).toHaveLength(0);
    change(node, store.name);
    await act(async () => confirm().onClick());
    expect(calls).toEqual([store.id]);
    expect(node.textContent).toContain('Request refused');
  });
});

test('site databases have their own searchable lane and never count as attachable or attached', async () => {
  const ok = async () => ({ ok: true }) as const;
  await mounted(
    <DatastoreLedger
      inventory={{ ...APP_ROWS, next: null }}
      datastores={[store, attached]}
      vessels={[]}
      onNavigate={() => {}}
      onCreate={ok}
      onAttach={ok}
      onDetach={ok}
      onDestroy={ok}
    />,
    async (node) => {
      expect(button(node, 'All').textContent).toBe('All4');
      expect(button(node, 'Sites').textContent).toBe('Sites2');
      expect(node.textContent).toContain('Site databases');
      expect(node.textContent).toContain('acme');
      expect(node.textContent).not.toContain('blank');
      for (const lane of ['Available', 'Attached']) {
        expect(button(node, lane).textContent).toBe(`${lane}1`);
        act(() => props(button(node, lane)).onClick());
        expect(node.textContent).not.toContain('acme');
      }
      act(() => props(button(node, 'Sites')).onClick());
      expect(node.textContent).not.toContain('primary');
      expect(node.textContent).not.toContain('Attach app');
      expect(node.textContent).toContain('pinned-demo');
      change(node, 'ADA@');
      expect(node.textContent).toContain('acme');
      expect(node.textContent).not.toContain('pinned-demo');
    },
  );
});

test('a sites-only inventory pages past unprovisioned sites without opening any databases', async () => {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const method = url.split('/').at(-1)!;
    const { after } = JSON.parse(String(init.body));
    calls.push(after ?? method);
    const value =
      method === 'listDatastores'
        ? { datastores: [], vessels: [] }
        : {
            ...APP_ROWS,
            rows: APP_ROWS.rows.filter(
              (r) =>
                r.kind === 'site' &&
                (after ? r.site.provisioned : !r.site.provisioned),
            ),
            next: after ? null : 'blank',
          };
    return Response.json({ ok: true, value });
  }) as typeof fetch;
  try {
    await mounted(<DatastoresScreen onNavigate={() => {}} />, async (node) => {
      expect(node.textContent).not.toContain('No datastores yet');
      expect(node.textContent).not.toContain('acme');
      await act(async () => props(button(node, 'Load more sites')).onClick());
      expect(node.textContent).toContain('acme');
      expect(node.textContent).not.toContain('blank');
      expect(node.textContent).not.toContain('Load more sites');
      expect(calls).toEqual(['listDatastores', 'listAppRows', 'blank']);
    });
  } finally {
    globalThis.fetch = original;
  }
});

test('Crew directs collection browsing to the console without querying the blocked route', async () => {
  const location = Object.getOwnPropertyDescriptor(globalThis, 'location');
  const original = globalThis.fetch;
  let calls = 0;
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: new URL('https://crew.kthx.dev/datastores'),
  });
  globalThis.fetch = (async (_url: string) => {
    calls++;
    return new Response(null, { status: 404 });
  }) as typeof fetch;
  try {
    await mounted(<SiteDatabase site="acme" version={1} />, async (node) => {
      expect(node.textContent).toContain('Tailscale and select acme');
      expect(calls).toBe(0);
    });
  } finally {
    globalThis.fetch = original;
    if (location) Object.defineProperty(globalThis, 'location', location);
    else Reflect.deleteProperty(globalThis, 'location');
  }
});

test('site inspection checks provisioning before reading collections and never shows lifecycle controls', async () => {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push(url.split('/').at(-1)!);
    const body = JSON.parse(String(init.body));
    if (url.endsWith('/getSite'))
      return Response.json({
        ok: true,
        value: {
          state: 'ok',
          site: { ...SITE_VIEW, provisioned: body.name === 'acme' },
        },
      });
    return Response.json(
      body.collection
        ? { items: [{ title: 'Dishes' }] }
        : { collections: [{ name: 'tasks' }] },
    );
  }) as typeof fetch;
  try {
    for (const name of ['gone', 'acme'])
      await mounted(
        <Sheet>
          <SiteDatabaseInspector
            name={name}
            onNavigate={(path) => calls.push(path)}
          />
        </Sheet>,
        async (node) => {
          if (name === 'gone') {
            expect(node.textContent).toContain('no provisioned database');
            expect(calls).toEqual(['getSite']);
            return;
          }
          expect(node.textContent).toContain('1.2 MiB of 100 MiB');
          expect(node.textContent).toContain('tasks');
          expect(node.textContent).toContain('Dishes');
          expect(node.textContent).not.toMatch(
            /Attach app|Detach app|Destroy datastore|DATABASE_URL/,
          );
          act(() => props(button(node, 'Open site details')).onClick());
          expect(calls).toEqual([
            'getSite',
            'getSite',
            'query',
            'query',
            '/sites/acme',
          ]);
        },
      );
  } finally {
    globalThis.fetch = original;
  }
});

test('a site outage leaves app datastores and their attachment choices intact', () => {
  const ok = async () => ({ ok: true }) as const;
  const html = renderToStaticMarkup(
    <DatastoreLedger
      datastores={[store]}
      vessels={[]}
      inventory={{
        rows: [{ kind: 'app', app: apps[0]!, key: apps[0]!.id }],
        sites: { state: 'unreadable', reason: 'site service offline' },
        next: null,
      }}
      onNavigate={() => {}}
      onCreate={ok}
      onAttach={ok}
      onDetach={ok}
      onDestroy={ok}
    />,
  );
  expect(html).toContain('site service offline');
  expect(html).toContain('primary');
  expect(html).toContain('Attach app');
  expect(html).not.toContain('No eligible apps');
});
