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
import { DatastoreLedger } from '../../src/web/views/operations/datastores.tsx';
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
