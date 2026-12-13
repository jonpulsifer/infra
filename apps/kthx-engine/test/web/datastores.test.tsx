import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  AppListItem,
  DatastoreListItem,
} from '../../src/commands/views.ts';
import { attachmentOptions } from '../../src/web/views/operations/datastore-actions.tsx';
import { DatastoreDetail } from '../../src/web/views/operations/datastore-detail.tsx';
import { DatastoreLedger } from '../../src/web/views/operations/datastores.tsx';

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
