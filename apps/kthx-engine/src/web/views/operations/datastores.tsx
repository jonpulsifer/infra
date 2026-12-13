import { ChevronRight, Database, Plus, Search, Server } from 'lucide-react';
import { useRef, useState } from 'react';
import type {
  AppListItem,
  AppRowsView,
  DatastoreListItem,
  DatastoreVesselOption,
} from '../../../commands/views.ts';
import { DATASTORE_VARIABLE } from '../../../domain/desired-state.ts';
import { command } from '../../client.ts';
import { AppIcon } from '../../components/identity.tsx';
import { useRead } from '../../poll.ts';
import { Button } from '../../ui/button.tsx';
import { type Column, DataTable } from '../../ui/data-table.tsx';
import { EmptyState } from '../../ui/empty-state.tsx';
import { Input } from '../../ui/field.tsx';
import { Page, PageHeader } from '../../ui/page.tsx';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '../../ui/sheet.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import { cn } from '../../ui/utils.ts';
import {
  appendAppRows,
  mergeAppRows,
  SitesFooter,
  useSitePaging,
} from '../apps/list.tsx';
import { LedgerSkeleton, ScreenFailure } from '../screen.tsx';
import { formatBytes, SiteDatabase } from '../sites/inspectors.tsx';
import {
  type Actions,
  type AttachLedgerDatastore,
  attachmentOptions,
  type CreateLedgerDatastore,
  type DatastoreAct,
  DatastoreInspector,
  NewDatastore,
} from './datastore-actions.tsx';
import { ENGINE, EngineIcon, Status, storage } from './datastore-info.tsx';

export type {
  AttachLedgerDatastore,
  CreateLedgerDatastore,
  DatastoreAct,
} from './datastore-actions.tsx';

function Identity({ store }: { store: DatastoreListItem }) {
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <EngineIcon engine={store.engine} />
      <span className="grid min-w-0 gap-0.5">
        <span className="truncate font-semibold">{store.name}</span>
        <span className="truncate text-xs text-muted-foreground">
          {ENGINE[store.engine]}
          {store.provenance === 'external' ? ' · External' : ''}
        </span>
      </span>
    </span>
  );
}

function AppLabel({
  store,
  canAttach,
  available,
}: {
  store: DatastoreListItem;
  canAttach: boolean;
  available?: readonly string[];
}) {
  if (store.appId !== null)
    return (
      <span className="flex min-w-0 items-center gap-2">
        <AppIcon name={store.attachedTo ?? store.appId} className="size-6" />
        <span className="truncate">{store.attachedTo ?? store.appId}</span>
      </span>
    );
  if (canAttach && available?.length === 0)
    return (
      <span className="text-xs text-muted-foreground">No eligible apps</span>
    );
  return canAttach ? (
    <span
      className="inline-flex items-center gap-1 text-brand"
      title={
        available?.length === 1
          ? `Eligible app: ${available[0]}`
          : `${available?.length} eligible apps`
      }
    >
      <Plus className="size-3.5" aria-hidden="true" />
      Attach app
    </span>
  ) : (
    <span className="text-muted-foreground">Unattached</span>
  );
}

export function SiteDatabaseInspector({
  name,
  onNavigate,
}: {
  name: string;
  onNavigate: (path: string) => void;
}) {
  const read = useRead([['getSite', { name }]], null, [name]);
  const result = read.type === 'success' ? read.value[0] : null;
  const site = result?.state === 'ok' ? result.site : null;
  return (
    <>
      <SheetHeader className="pr-12">
        <SheetTitle className="flex items-center gap-2 break-all text-base">
          <EngineIcon engine="postgres" />
          {name}
        </SheetTitle>
        <SheetDescription className="text-xs">
          Postgres · Quick site database
          {site &&
            ` · ${formatBytes(site.usage.dbBytes)} of ${formatBytes(site.quotas.dbBytes)}`}
        </SheetDescription>
        <Button
          className="self-start"
          size="sm"
          variant="outline"
          onClick={() => onNavigate(`/sites/${name}`)}
        >
          Open site details <ChevronRight aria-hidden="true" />
        </Button>
      </SheetHeader>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-4">
        {read.type === 'loading' ? (
          <p className="text-sm text-muted-foreground">Loading database…</p>
        ) : site?.provisioned ? (
          <SiteDatabase site={name} version={site.release} />
        ) : (
          <div role="alert" className="space-y-2 text-sm">
            <p>
              {read.type === 'error'
                ? read.failure.message
                : result?.state === 'unreadable'
                  ? result.reason
                  : 'This site has no provisioned database.'}
            </p>
            <Button size="sm" variant="outline" onClick={read.reload}>
              Retry
            </Button>
          </div>
        )}
      </div>
    </>
  );
}

const lanes = ['All', 'Attached', 'Available', 'Sites'] as const;
export function DatastoreLedger({
  isAdmin = true,
  datastores,
  vessels,
  inventory,
  apps = inventory?.rows.flatMap((row) =>
    row.kind === 'app' ? [row.app] : [],
  ) ?? [],
  paging,
  onNavigate,
  onCreate,
  onAttach,
  onDetach,
  onDestroy,
}: {
  isAdmin?: boolean;
  datastores: readonly DatastoreListItem[];
  vessels: readonly DatastoreVesselOption[];
  apps?: readonly AppListItem[];
  inventory?: AppRowsView;
  paging?: ReturnType<typeof useSitePaging>;
  onNavigate: (path: string) => void;
  onCreate: CreateLedgerDatastore;
} & Actions) {
  const [lane, setLane] = useState<(typeof lanes)[number]>('All');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string>();
  const [busy, setBusy] = useState(false);
  const trigger = useRef<HTMLElement | null>(null);
  const active = datastores.find((row) => row.id === selected);
  const canCreate = isAdmin && vessels.length > 0;
  const query = search.trim().toLowerCase();
  const attached = datastores.filter((row) => row.appId !== null).length;
  const sites =
    inventory?.rows.flatMap((row) =>
      row.kind === 'site' && row.site.provisioned ? [row.site] : [],
    ) ?? [];
  const activeSite = sites.find((site) => `site:${site.name}` === selected);
  const includeSites = lane === 'All' || lane === 'Sites';
  const databases = includeSites
    ? sites.filter((site) =>
        [site.name, site.url, site.owner, 'site postgres']
          .join(' ')
          .toLowerCase()
          .includes(query),
      )
    : [];
  const counts = {
    All: datastores.length + sites.length,
    Sites: sites.length,
    Attached: attached,
    Available: datastores.length - attached,
  };
  const rows = datastores.filter(
    (row) =>
      lane !== 'Sites' &&
      (lane === 'All' || (lane === 'Attached') === (row.appId !== null)) &&
      [
        row.name,
        row.engine,
        row.provenance,
        row.target,
        row.attachedTo ?? 'unattached',
        row.phase,
        row.id,
        row.appId,
        DATASTORE_VARIABLE[row.engine],
        storage(row),
      ]
        .join(' ')
        .toLowerCase()
        .includes(query),
  );
  function inspect(id: string) {
    trigger.current = document.activeElement as HTMLElement | null;
    setSelected(id);
  }
  function clear() {
    setLane('All');
    setSearch('');
  }
  const eligibleApps = new Map<string, string[]>();
  const appLabel = (store: DatastoreListItem) => {
    const key = `${store.engine}:${store.clusterLocal ? store.vesselId : 'global'}`;
    if (isAdmin && store.appId === null && !eligibleApps.has(key)) {
      eligibleApps.set(
        key,
        attachmentOptions(store, apps, datastores)
          .filter((option) => !option.disabled)
          .map((option) => option.title),
      );
    }
    return (
      <AppLabel
        store={store}
        canAttach={isAdmin}
        available={eligibleApps.get(key)}
      />
    );
  };
  const columns: Column<DatastoreListItem>[] = [
    {
      id: 'name',
      header: 'Datastore',
      sortable: true,
      sortValue: (row) => row.name,
      cell: (store) => <Identity store={store} />,
    },
    {
      id: 'phase',
      header: 'Status',
      sortable: true,
      sortValue: (row) => row.phase,
      cell: (store) => <Status store={store} />,
    },
    {
      id: 'target',
      header: 'Vessel',
      sortable: true,
      sortValue: (row) => row.target,
      cell: (row) => (
        <span className="flex items-center gap-1.5">
          <Server
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          {row.target}
        </span>
      ),
    },
    {
      id: 'storage',
      header: 'Storage requested',
      sortable: true,
      sortValue: (row) => row.requestedStorageGiB ?? -1,
      cell: (row) => (
        <span
          className={cn(
            'tabular-nums',
            row.requestedStorageGiB == null && 'text-muted-foreground',
          )}
        >
          {storage(row)}
        </span>
      ),
    },
    {
      id: 'app',
      header: 'Attached app',
      sortable: true,
      sortValue: (row) => row.attachedTo ?? '',
      cell: appLabel,
    },
    {
      id: 'created',
      header: 'Created',
      align: 'end',
      sortable: true,
      sortValue: (row) => row.at,
      cell: (row) => (
        <span className="flex items-center justify-end gap-2 text-xs text-muted-foreground">
          <Timestamp at={row.at} when={row.when} />
          <ChevronRight aria-hidden="true" className="size-4" />
        </span>
      ),
    },
  ];
  return (
    <Page className="@container">
      <PageHeader
        title="Datastores"
        actions={
          canCreate ? (
            <NewDatastore
              vessels={vessels}
              onCreate={onCreate}
              onCreated={(id) => {
                clear();
                trigger.current = null;
                setSelected(id);
              }}
            />
          ) : null
        }
      />
      {inventory?.sites.state === 'unreadable' && (
        <p role="alert" className="text-sm text-destructive">
          Site databases unavailable: {inventory.sites.reason}
        </p>
      )}
      {!counts.All && !inventory?.next ? (
        <EmptyState icon={<Database />} title="No datastores yet">
          {!isAdmin
            ? 'No datastores are available.'
            : canCreate
              ? 'Create a Postgres or Valkey datastore, then attach it to an app.'
              : 'No connected vessel serves Postgres or Valkey.'}
        </EmptyState>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              className="flex flex-wrap items-center gap-1"
              role="group"
              aria-label="Filter datastores by attachment or site"
            >
              {lanes.map((value) => (
                <button
                  type="button"
                  key={value}
                  aria-pressed={lane === value}
                  onClick={() => setLane(value)}
                  className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-[13px] font-medium text-muted-foreground hover:text-foreground aria-pressed:bg-brand/15 aria-pressed:text-brand"
                >
                  <span>{value}</span>
                  <span className="font-mono text-[11px] opacity-80">
                    {counts[value]}
                    {inventory?.next && (value === 'Sites' || value === 'All')
                      ? '+'
                      : null}
                  </span>
                </button>
              ))}
            </div>
            <div className="relative w-full @2xl:w-80">
              <Search
                aria-hidden="true"
                className="absolute top-2 left-2.5 size-4 text-muted-foreground"
              />
              <Input
                type="search"
                aria-label="Filter datastores"
                className="pl-8"
                placeholder="Name, engine, vessel, app or site…"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
          </div>
          {!rows.length && !databases.length ? (
            <EmptyState
              title="No matching datastores"
              action={
                <Button variant="outline" onClick={clear}>
                  Clear filters
                </Button>
              }
            >
              {includeSites && inventory?.next
                ? 'Load more sites or change the filters.'
                : 'Try another name or filter.'}
            </EmptyState>
          ) : rows.length ? (
            <>
              <div className="hidden @4xl:block [&_td]:align-middle [&_td]:[overflow-wrap:anywhere] [&_th]:whitespace-nowrap">
                <DataTable
                  key={`${lane}:${query}`}
                  columns={columns}
                  rows={rows}
                  rowKey={(row) => row.id}
                  onRowSelect={(row) => inspect(row.id)}
                  selectedKey={selected}
                  caption="Datastores, newest first"
                />
              </div>
              <div className="divide-y overflow-hidden rounded-xl border bg-card @4xl:hidden">
                {rows.map((store) => (
                  <button
                    type="button"
                    key={store.id}
                    onClick={() => inspect(store.id)}
                    className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-2 p-3 text-left text-[13px] hover:bg-muted/60"
                  >
                    <Identity store={store} />
                    <Status store={store} />
                    <span className="truncate text-xs text-muted-foreground">
                      {store.target} · {storage(store)}
                    </span>
                    <span className="max-w-36 justify-self-end text-xs">
                      {appLabel(store)}
                    </span>
                  </button>
                ))}
              </div>
            </>
          ) : null}
          {databases.length > 0 && (
            <section className="space-y-2" aria-label="Site databases">
              <h2 className="text-sm font-semibold">Site databases</h2>
              <div className="grid gap-2 @xl:grid-cols-2 @5xl:grid-cols-3">
                {databases.map((site) => (
                  <button
                    key={site.name}
                    type="button"
                    className="flex min-w-0 items-center gap-3 rounded-xl border bg-card p-3 text-left hover:border-brand/60 hover:bg-muted/60"
                    onClick={() => inspect(`site:${site.name}`)}
                  >
                    <AppIcon site name={site.name} />
                    <span className="grid min-w-0 gap-0.5">
                      <span className="truncate font-semibold">
                        {site.name}
                      </span>
                      <span className="truncate text-xs text-muted-foreground">
                        Postgres · {site.owner || site.url}
                      </span>
                    </span>
                    <ChevronRight
                      className="ml-auto size-4 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                  </button>
                ))}
              </div>
            </section>
          )}
          {includeSites && inventory?.next && paging && (
            <SitesFooter view={inventory} {...paging} />
          )}
        </>
      )}
      <Sheet
        open={!!active || !!activeSite}
        onOpenChange={(open) => {
          if (!open && !busy) setSelected(undefined);
        }}
      >
        <SheetContent
          className={activeSite ? 'max-w-2xl gap-0' : undefined}
          onCloseAutoFocus={(event) => {
            if (trigger.current?.isConnected) {
              event.preventDefault();
              trigger.current.focus();
            }
          }}
        >
          {activeSite && (
            <SiteDatabaseInspector
              key={activeSite.name}
              name={activeSite.name}
              onNavigate={onNavigate}
            />
          )}
          {active && (
            <DatastoreInspector
              key={`${active.id}:${active.appId}`}
              store={active}
              stores={datastores}
              apps={apps}
              actions={isAdmin ? { onAttach, onDetach, onDestroy } : undefined}
              onNavigate={onNavigate}
              busy={busy}
              setBusy={setBusy}
              onDone={() => setSelected(undefined)}
            />
          )}
        </SheetContent>
      </Sheet>
    </Page>
  );
}
export function DatastoresScreen({
  isAdmin = true,
  onNavigate,
}: {
  readonly isAdmin?: boolean;
  onNavigate: (path: string) => void;
}) {
  const read = useRead(
    [
      ['listDatastores', {}],
      ['listAppRows', { limit: 200 }],
    ],
    (value) =>
      value?.[0].datastores.some(
        (row) => row.phase !== 'LIVE' && row.phase !== 'FAILED',
      )
        ? 10_000
        : 60_000,
    [],
    ([stores, fresh], [, current]) => [stores, mergeAppRows(fresh, current)],
  );
  const paging = useSitePaging(
    read.type === 'success' ? read.value[1] : undefined,
    (page) =>
      read.update(([stores, current]) => [
        stores,
        appendAppRows(current, page),
      ]),
  );

  const handleCreate: CreateLedgerDatastore = async (create) => {
    try {
      const result = await command('createDatastore', {
        name: create.name,
        engine: create.engine,
        vesselId: create.vesselId,
        storageGiB: create.storageGiB,
      });
      if (!result.ok) return { ok: false, message: result.failure.message };
      read.reload();
      return { ok: true, id: result.value.id };
    } catch (cause: unknown) {
      return {
        ok: false,
        message:
          cause instanceof Error
            ? cause.message
            : 'Creating the Datastore failed',
      };
    }
  };

  const handleAttach: AttachLedgerDatastore = async (datastoreId, appId) => {
    try {
      const result = await command('attachDatastore', { datastoreId, appId });
      if (!result.ok) return { ok: false, message: result.failure.message };
      read.reload();
      return { ok: true };
    } catch (cause: unknown) {
      return {
        ok: false,
        message: cause instanceof Error ? cause.message : 'Attaching failed',
      };
    }
  };

  const handleDetach: DatastoreAct = async (datastoreId) => {
    try {
      const result = await command('detachDatastore', { datastoreId });
      if (!result.ok) return { ok: false, message: result.failure.message };
      read.reload();
      return { ok: true };
    } catch (cause: unknown) {
      return {
        ok: false,
        message: cause instanceof Error ? cause.message : 'Detaching failed',
      };
    }
  };

  const handleDestroy: DatastoreAct = async (datastoreId) => {
    try {
      const result = await command('destroyDatastore', { datastoreId });
      if (!result.ok) return { ok: false, message: result.failure.message };
      read.reload();
      return { ok: true };
    } catch (cause: unknown) {
      return {
        ok: false,
        message: cause instanceof Error ? cause.message : 'Destroying failed',
      };
    }
  };

  if (read.type === 'loading') return <LedgerSkeleton />;
  if (read.type === 'error') {
    return (
      <ScreenFailure
        title="Failed to load Datastores"
        message={read.failure.message}
        onRetry={read.reload}
      />
    );
  }
  const [listed, inventory] = read.value;
  return (
    <DatastoreLedger
      isAdmin={isAdmin}
      datastores={listed.datastores}
      vessels={listed.vessels}
      inventory={inventory}
      paging={paging}
      onNavigate={onNavigate}
      onCreate={handleCreate}
      onAttach={handleAttach}
      onDetach={handleDetach}
      onDestroy={handleDestroy}
    />
  );
}
