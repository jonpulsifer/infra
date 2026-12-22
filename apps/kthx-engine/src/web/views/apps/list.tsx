import { Activity, Ellipsis, LoaderCircle, Plus, Search } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';
import { useEffect, useRef, useState } from 'react';
import {
  type AppListItem,
  type AppRowsView,
  type AppRowView,
  appStatusWord,
  isInFlight,
  type SiteListItem,
  siteStatusWord,
  targetName,
} from '../../../commands/views.ts';
import { command } from '../../client.ts';
import {
  type AppDeletionControls,
  DeleteAppDialog,
  useAppDeletion,
} from '../../components/delete-app.tsx';
import { AppIcon } from '../../components/identity.tsx';
import {
  AppDot,
  type AppDotTone,
  appDotTone,
  SiteDot,
} from '../../components/status.tsx';
import { ViewMode } from '../../components/view-mode.tsx';
import { useRead } from '../../poll.ts';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../ui/dropdown-menu.tsx';
import { Kbd } from '../../ui/kbd.tsx';
import { TargetIcon } from '../../ui/logo.tsx';
import { Page } from '../../ui/page.tsx';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from '../../ui/sheet.tsx';
import { SkeletonRows } from '../../ui/skeleton.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import { notify } from '../../ui/toast.tsx';
import { cn } from '../../ui/utils.ts';
import { type ActivityEntry, activityEntries } from '../operations/activity.ts';
import { LedgerSkeleton, ScreenFailure } from '../screen.tsx';

export function appHref(url: string): string | null {
  const value = url.trim();
  if (value === '') return null;
  return /^https?:\/\//i.test(value) ? value : `https://${value}`;
}

function domainOf(url: string): string {
  const href = appHref(url);
  return href === null ? '—' : href.replace(/^https?:\/\//i, '');
}

function appDeployment(app: AppListItem): string {
  if (app.target === 'none') return '—';
  const target = targetName(app.vessel, app.target);
  return app.deployId === undefined
    ? target
    : `${target} · Deploy #${app.deployId}`;
}

function siteDeployment(site: SiteListItem): string {
  if (site.release === null) return '—';
  return `kthx · Site${site.held ? ' · held' : ''}`;
}

function haystack(row: AppRowView): string {
  if (row.kind === 'site') {
    const { site } = row;
    return `site ${site.name} ${site.url} ${site.owner === undefined ? '' : (site.owner ?? 'anonymous')} ${siteDeployment(site)}`.toLowerCase();
  }
  const { app } = row;
  return `app ${app.name} ${app.kind} ${app.target} ${app.vessel} ${app.source} ${app.url} ${app.artifact} ${app.commit ?? ''} ${app.commitMessage ?? ''} ${appDeployment(app)}`.toLowerCase();
}

export function appsEyebrow(view: AppRowsView): string {
  const built = view.rows.filter((row) => row.kind === 'app').length;
  switch (view.sites.state) {
    case 'ok': {
      const total = built + view.sites.total;
      return `${total} ${total === 1 ? 'app' : 'apps'} · ${built} app · ${view.sites.total} site`;
    }
    case 'unreadable':
      return `${built} ${built === 1 ? 'app' : 'apps'} · sites unreadable`;
    case 'off':
      return `${built} ${built === 1 ? 'app' : 'apps'}`;
  }
}

export function mergeAppRows(
  fresh: AppRowsView,
  current: AppRowsView,
): AppRowsView {
  if (fresh.sites.state !== 'ok' || fresh.next === null) return fresh;
  const sitesIn = (view: AppRowsView) =>
    view.rows.filter((row) => row.kind === 'site').length;
  if (sitesIn(current) <= sitesIn(fresh)) return fresh;
  const seen = new Set(fresh.rows.map((row) => row.key));
  const older = current.rows.filter(
    (row) => row.kind === 'site' && !seen.has(row.key),
  );
  return { ...fresh, rows: [...fresh.rows, ...older], next: current.next };
}

export function appendAppRows(
  current: AppRowsView,
  page: AppRowsView,
): AppRowsView {
  const seen = new Set(current.rows.map((row) => row.key));
  return {
    rows: [...current.rows, ...page.rows.filter((row) => !seen.has(row.key))],
    sites: page.sites.state === 'ok' ? page.sites : current.sites,
    next: page.next,
  };
}

const lanes = ['all', 'app', 'site', 'failed', 'building', 'idle'] as const;
type Lane = (typeof lanes)[number];
const labels = {
  all: 'All',
  app: 'Apps',
  site: 'Sites',
  building: 'In progress',
  failed: 'Needs attention',
  idle: 'Idle',
};
function rowTone(row: AppRowView): AppDotTone {
  return row.kind === 'app'
    ? appDotTone(row.app)
    : row.site.release === null
      ? 'idle'
      : 'live';
}
function matchesLane(row: AppRowView, lane: Lane): boolean {
  if (lane === 'all') return true;
  if (lane === 'app' || lane === 'site') return row.kind === lane;
  return rowTone(row) === lane;
}
function RowEnd({
  name,
  open,
  children,
}: {
  name: string;
  open: () => void;
  children?: ReactNode;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={`Actions for ${name}`}
          className="mr-1 shrink-0 text-muted-foreground"
        >
          <Ellipsis aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={open}>Open details</DropdownMenuItem>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
function RowCells({
  kind,
  name,
  grid,
  tone,
  deploymentIcon,
  dot,
  status,
  deployment,
  domain,
  at,
  when,
}: {
  kind: AppRowView['kind'];
  name: string;
  grid: boolean;
  tone: AppDotTone;
  deploymentIcon: ReactNode;
  dot: ReactNode;
  status: string;
  deployment: string;
  domain: string;
  at?: string;
  when?: string;
}) {
  return (
    <>
      <span className="flex min-w-0 items-center gap-2">
        <AppIcon
          name={name}
          site={kind === 'site'}
          className="size-6 rounded-md"
        />
        <strong className="truncate text-sm" title={name}>
          {name}
        </strong>
      </span>
      <span
        title={status}
        className="flex items-center gap-1 text-xs font-semibold text-destructive"
      >
        {tone === 'building' ? (
          <LoaderCircle
            aria-hidden="true"
            className="size-4 animate-spin text-status-warning motion-reduce:animate-none"
          />
        ) : (
          dot
        )}
        {tone === 'failed' && status}
      </span>
      <span
        className={cn(
          'truncate text-xs text-muted-foreground',
          grid ? 'col-span-2' : 'col-span-2 sm:col-span-1',
        )}
        title={domain}
      >
        {domain}
      </span>
      <span
        className="flex min-w-0 items-center gap-1.5 text-xs"
        title={deployment}
      >
        {deploymentIcon}
        <span className="truncate">{deployment}</span>
      </span>
      <span className="truncate text-right text-xs text-muted-foreground">
        {at ? <Timestamp at={at} when={when} /> : '—'}
      </span>
    </>
  );
}
const COLUMNS =
  'grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[minmax(0,1fr)_5rem_minmax(0,1.3fr)_minmax(0,0.7fr)_5rem]';
const TILE =
  'flex min-w-0 items-center rounded-xl border bg-card hover:bg-secondary/60';
const ROW =
  'flex items-center border-b border-border last:border-b-0 hover:bg-secondary/60';
const ROW_BUTTON =
  'grid min-w-0 flex-1 items-center gap-x-3 gap-y-1 px-3 py-2 text-left';
export function AppRow({
  grid = false,
  app,
  onNavigate,
  deletion,
}: {
  grid?: boolean;
  app: AppListItem;
  onNavigate: (path: string) => void;
  deletion: AppDeletionControls | null;
}) {
  const status = appStatusWord(app);
  return (
    <li className={grid ? TILE : ROW}>
      <button
        type="button"
        aria-label={`${app.name}, app, ${status}`}
        onClick={() => onNavigate(`/apps/${app.id}`)}
        className={cn(
          ROW_BUTTON,
          grid ? 'grid-cols-[minmax(0,1fr)_auto] gap-y-3 py-4' : COLUMNS,
        )}
      >
        <RowCells
          kind="app"
          grid={grid}
          tone={appDotTone(app)}
          deploymentIcon={<TargetIcon adapter={app.target} />}
          name={app.name}
          dot={<AppDot app={app} />}
          status={status}
          deployment={app.target === 'none' ? '—' : app.vessel || app.target}
          domain={domainOf(app.url)}
          at={app.at}
          when={app.when}
        />
      </button>
      <RowEnd name={app.name} open={() => onNavigate(`/apps/${app.id}`)}>
        {deletion && (
          <DropdownMenuItem
            variant="destructive"
            disabled={deletion.state.kind !== 'idle'}
            onSelect={() => deletion.review({ id: app.id, name: app.name })}
          >
            Delete {app.name}…
          </DropdownMenuItem>
        )}
      </RowEnd>
    </li>
  );
}

export function SiteRow({
  grid = false,
  site,
  onNavigate,
}: {
  grid?: boolean;
  site: SiteListItem;
  onNavigate: (path: string) => void;
}) {
  const status = siteStatusWord(site);
  return (
    <li className={grid ? TILE : ROW}>
      <button
        type="button"
        aria-label={`${site.name}, site, ${status}`}
        onClick={() => onNavigate(`/sites/${site.name}`)}
        className={cn(
          ROW_BUTTON,
          grid ? 'grid-cols-[minmax(0,1fr)_auto] gap-y-3 py-4' : COLUMNS,
        )}
      >
        <RowCells
          kind="site"
          grid={grid}
          tone={site.release === null ? 'idle' : 'live'}
          name={site.name}
          dot={<SiteDot release={site.release} />}
          status={status}
          deploymentIcon={
            site.release !== null && (
              <span
                aria-hidden="true"
                className="grid size-4 shrink-0 place-items-center rounded-sm bg-brand/10 font-mono text-xs font-bold leading-none text-brand"
              >
                k
              </span>
            )
          }
          deployment={
            site.release === null ? '—' : site.held ? 'kthx · held' : 'kthx'
          }
          domain={domainOf(site.url)}
          at={site.at}
          when={site.when}
        />
      </button>
      <RowEnd name={site.name} open={() => onNavigate(`/sites/${site.name}`)} />
    </li>
  );
}

export function SitesFooter({
  view,
  loadingMore,
  loadError,
  onLoadMore,
}: {
  readonly view: AppRowsView;
  readonly loadingMore: boolean;
  readonly loadError: string | null;
  readonly onLoadMore?: () => void;
}) {
  if (view.sites.state !== 'ok') return null;
  return (
    <>
      {loadError ? (
        <p className="text-sm text-destructive">{loadError}</p>
      ) : null}
      {view.next !== null ? (
        <div className="flex justify-center">
          <Button variant="outline" disabled={loadingMore} onClick={onLoadMore}>
            {loadingMore ? 'Loading more sites…' : 'Load more sites'}
          </Button>
        </div>
      ) : (
        <p className="text-center text-xs text-muted-foreground">
          Every site loaded.
        </p>
      )}
    </>
  );
}

export const ACTIVITY_ROWS = 6;

export function ActivityAside({
  entries,
  failure = null,
  onNavigate,
}: {
  readonly entries: readonly ActivityEntry[] | null;
  readonly failure?: string | null;
  readonly onNavigate: (path: string) => void;
}) {
  let body: ReactNode;
  if (failure !== null) {
    body = (
      <p className="px-4 py-3 text-xs text-muted-foreground">
        Activity could not be read: {failure}
      </p>
    );
  } else if (entries === null) {
    body = <SkeletonRows rows={3} />;
  } else if (entries.length === 0) {
    body = (
      <p className="px-4 py-3 text-xs text-muted-foreground">
        No Build or Deploy yet.
      </p>
    );
  } else {
    body = (
      <ol>
        {entries.slice(0, ACTIVITY_ROWS).map((entry) => (
          <li key={entry.id} className="border-b border-border last:border-b-0">
            <button
              type="button"
              onClick={() => onNavigate(entry.path)}
              className="flex w-full min-w-0 flex-col gap-1 px-4 py-2.5 text-left hover:bg-secondary/60"
            >
              <span className="flex min-w-0 items-center gap-2">
                <span className="truncate font-mono text-sm font-semibold tracking-tight">
                  {entry.title}
                </span>
                <Badge tone={entry.tone} className="ml-auto shrink-0">
                  {entry.status}
                </Badge>
              </span>
              <span className="flex min-w-0 items-baseline gap-2 text-xs text-muted-foreground">
                <span className="truncate" title={entry.detail}>
                  {entry.detail}
                </span>
                <Timestamp
                  at={entry.at}
                  when={entry.when}
                  className="ml-auto shrink-0 font-mono"
                />
              </span>
            </button>
          </li>
        ))}
      </ol>
    );
  }
  return (
    <aside
      aria-label="Activity"
      className="flex min-w-0 flex-col self-start overflow-hidden rounded-sm border border-border bg-card"
    >
      <div className="flex items-center gap-3 border-b border-border bg-secondary/60 px-4 py-2">
        <h2 className="text-xs font-medium text-muted-foreground">Activity</h2>
        <button
          type="button"
          onClick={() => onNavigate('/deploys')}
          className="ml-auto text-xs text-muted-foreground hover:text-foreground"
        >
          View all
        </button>
      </div>
      {body}
    </aside>
  );
}

function AppsActivity({
  onNavigate,
}: {
  readonly onNavigate: (path: string) => void;
}) {
  const read = useRead(
    [
      ['listBuilds', { limit: ACTIVITY_ROWS }],
      ['listAllDeploys', { limit: ACTIVITY_ROWS }],
    ],
    15_000,
  );
  const entries =
    read.type === 'success'
      ? activityEntries(read.value[0].builds, read.value[1].deploys).slice(
          0,
          ACTIVITY_ROWS,
        )
      : null;
  const failed = entries?.some(
    (entry) =>
      entry.tone === 'destructive' &&
      Date.now() - Date.parse(entry.at) < 86400000,
  );
  const active = entries?.some((entry) => entry.active);
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button variant="outline">
          <Activity aria-hidden="true" />
          Activity
          {(failed || active) && (
            <span
              className={cn(
                'size-2 rounded-full',
                failed ? 'bg-destructive' : 'bg-brand',
              )}
            >
              <span className="sr-only">
                {failed ? 'Failure in the last day' : 'Work in progress'}
              </span>
            </span>
          )}
          {read.type === 'error' && (
            <span className="sr-only">Activity could not be read</span>
          )}
        </Button>
      </SheetTrigger>
      <SheetContent className="overflow-y-auto px-4 pt-12">
        <SheetTitle className="sr-only">Activity</SheetTitle>
        <SheetDescription className="sr-only">
          Latest builds and deploys
        </SheetDescription>
        <ActivityAside
          entries={entries}
          failure={read.type === 'error' ? read.failure.message : null}
          onNavigate={onNavigate}
        />
      </SheetContent>
    </Sheet>
  );
}

function ownerOf(site: SiteListItem) {
  return site.owner === undefined ? '' : (site.owner ?? 'anonymous');
}
export function AppList({
  grid = false,
  onGrid,
  lane = 'all',
  onLane,
  view,
  onNavigate,
  deletion,
  filter = '',
  onFilter,
  filterRef,
  loadingMore = false,
  loadError = null,
  onLoadMore,
  aside,
  owner = '',
  onOwner,
  isAdmin = true,
}: {
  grid?: boolean;
  onGrid?: (grid: boolean) => void;
  lane?: Lane;
  onLane?: (lane: Lane) => void;
  view: AppRowsView;
  onNavigate: (path: string) => void;
  deletion: AppDeletionControls;
  filter?: string;
  onFilter?: (value: string) => void;
  filterRef?: RefObject<HTMLInputElement | null>;
  loadingMore?: boolean;
  loadError?: string | null;
  onLoadMore?: () => void;
  aside?: ReactNode;
  owner?: string;
  onOwner?: (owner: string) => void;
  isAdmin?: boolean;
}) {
  const { rows } = view;
  const needle = filter.trim().toLowerCase();
  const owners = [
    ...new Set(
      rows.flatMap((row) =>
        row.kind === 'site' && ownerOf(row.site) ? [ownerOf(row.site)] : [],
      ),
    ),
  ].sort();
  const matches = rows.filter(
    (row) =>
      (!needle || haystack(row).includes(needle)) &&
      (row.kind === 'app' || !owner || ownerOf(row.site) === owner),
  );
  const shown = matches
    .filter((row) => matchesLane(row, lane))
    .sort(
      (a, b) =>
        Number(rowTone(b) === 'failed') - Number(rowTone(a) === 'failed'),
    );
  return (
    <Page width="wide">
      <header className="flex flex-wrap items-center gap-2">
        <h1 className="mr-auto text-2xl font-semibold tracking-display">
          Apps
        </h1>
        {aside}
        {isAdmin && (
          <Button onClick={() => onNavigate('/apps/new')}>
            <Plus aria-hidden="true" className="size-4" />
            New App
          </Button>
        )}
      </header>
      <div className="flex min-w-0 flex-col gap-3">
        {view.sites.state === 'unreadable' ? (
          <p
            role="status"
            className="rounded-sm border border-border bg-card px-4 py-3 text-sm text-muted-foreground"
          >
            kthx sites are missing from this list: {view.sites.reason}
          </p>
        ) : null}

        {rows.length === 0 ? (
          <div className="rounded-sm border border-border bg-card px-6 py-12 text-center">
            <p className="text-sm text-muted-foreground">
              No Apps yet. Create one to establish its first deployment
              contract.
            </p>
            {isAdmin ? (
              <Button className="mt-4" onClick={() => onNavigate('/apps/new')}>
                <Plus aria-hidden="true" className="size-4" /> Create App
              </Button>
            ) : null}
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex max-w-full items-center gap-0.5 overflow-x-auto">
                {onLane &&
                  lanes.map((key) => {
                    const count = matches.filter((row) =>
                      matchesLane(row, key),
                    ).length;
                    if (
                      key !== 'all' &&
                      key !== 'app' &&
                      key !== 'site' &&
                      !count &&
                      lane !== key
                    )
                      return null;
                    return (
                      <Button
                        key={key}
                        size="sm"
                        variant={lane === key ? 'secondary' : 'ghost'}
                        aria-pressed={lane === key}
                        onClick={() => onLane(key)}
                      >
                        {labels[key]}{' '}
                        <span className="text-xs tabular-nums text-muted-foreground">
                          {count}
                        </span>
                      </Button>
                    );
                  })}
              </div>
              {onOwner &&
                (lane === 'all' || lane === 'site') &&
                (owners.length > 0 || owner) && (
                  <select
                    className="max-w-44 rounded-lg border bg-card p-2 text-sm"
                    aria-label="Site owner"
                    value={owner}
                    onChange={(event) => onOwner(event.target.value)}
                  >
                    <option value="">All owners</option>
                    {owners.map((value) => (
                      <option key={value}>{value}</option>
                    ))}
                  </select>
                )}
              <label className="flex min-w-40 flex-1 sm:ml-auto sm:max-w-64 focus-within:ring-2 focus-within:ring-ring items-center gap-2 rounded-lg border border-border bg-card px-3">
                <Search
                  aria-hidden="true"
                  className="size-4 shrink-0 text-muted-foreground"
                />
                <input
                  ref={filterRef}
                  value={filter}
                  onChange={(event) => onFilter?.(event.target.value)}
                  placeholder="Search…"
                  aria-label="Filter the loaded Apps"
                  className="min-w-0 w-full bg-transparent py-2 text-sm outline-none placeholder:text-muted-foreground"
                />
                {filter === '' ? <Kbd>/</Kbd> : null}
              </label>
              {onGrid && (
                <ViewMode alternative="Grid" active={grid} onChange={onGrid} />
              )}
            </div>
            {shown.length === 0 ? (
              <p className="px-4 py-10 text-center text-sm text-muted-foreground">
                No loaded App matches {filter ? `“${filter}”` : 'this filter'}.
              </p>
            ) : (
              (lane === 'all' ? ['app', 'site'] : [lane]).map((group) => {
                const subset =
                  lane === 'all'
                    ? shown.filter((row) => row.kind === group)
                    : shown;
                if (!subset.length) return null;
                const list = (
                  <ul
                    key={group}
                    className={
                      grid
                        ? 'grid grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-3'
                        : 'overflow-hidden rounded-xl border border-border bg-card'
                    }
                  >
                    {subset.map((row) =>
                      row.kind === 'app' ? (
                        <AppRow
                          key={row.key}
                          grid={grid}
                          app={row.app}
                          onNavigate={onNavigate}
                          deletion={isAdmin ? deletion : null}
                        />
                      ) : (
                        <SiteRow
                          key={row.key}
                          grid={grid}
                          site={row.site}
                          onNavigate={onNavigate}
                        />
                      ),
                    )}
                  </ul>
                );
                return lane === 'all' ? (
                  <details key={group} open>
                    <summary className="cursor-pointer py-2 text-sm font-semibold">
                      {group === 'app' ? 'Apps' : 'Sites'}{' '}
                      <span className="text-muted-foreground">
                        {subset.length}
                      </span>
                    </summary>
                    {list}
                  </details>
                ) : (
                  list
                );
              })
            )}
          </>
        )}

        <SitesFooter
          view={view}
          loadingMore={loadingMore}
          loadError={loadError}
          onLoadMore={onLoadMore}
        />
      </div>
    </Page>
  );
}

export function useSitePaging(
  listed: AppRowsView | undefined,
  append: (page: AppRowsView) => void,
) {
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadMore = async () => {
    if (!listed?.next) return;
    setLoadingMore(true);
    setLoadError(null);
    try {
      const result = await command('listAppRows', { after: listed.next });
      if (!result.ok) {
        setLoadError(result.failure.message);
        return;
      }
      const page = result.value;
      if (page.sites.state === 'unreadable') {
        setLoadError(`kthx sites could not be read: ${page.sites.reason}`);
        return;
      }
      append(page);
    } catch (cause) {
      setLoadError(
        cause instanceof Error ? cause.message : 'Loading more sites failed',
      );
    } finally {
      setLoadingMore(false);
    }
  };

  return { loadingMore, loadError, onLoadMore: () => void loadMore() };
}

export function AppsScreen({
  onNavigate,
  isAdmin = true,
}: {
  onNavigate: (path: string) => void;
  isAdmin?: boolean;
}) {
  const [grid, setGrid] = useState(false);
  const [lane, setLane] = useState<Lane>('all');
  const [filter, setFilter] = useState('');
  const [owner, setOwner] = useState('');
  const box = useRef<HTMLInputElement>(null);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      const active = document.activeElement;
      if (
        document.querySelector('[role=dialog], [role=menu]') ||
        active instanceof HTMLSelectElement ||
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        (active instanceof HTMLElement && active.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      box.current?.focus();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const read = useRead(
    [['listAppRows', {}]],
    (listed) =>
      listed?.[0].rows.some(
        (row) => row.kind === 'app' && isInFlight(row.app.phase),
      )
        ? 3_000
        : 20_000,
    [],
    ([fresh], [current]) => [mergeAppRows(fresh, current)],
  );

  const deletion = useAppDeletion(({ id, name }) => {
    read.update(([listed]) => [
      { ...listed, rows: listed.rows.filter((row) => row.key !== id) },
    ]);
    notify({ tone: 'success', title: `Deleted ${name}` });
  });

  const paging = useSitePaging(
    read.type === 'success' ? read.value[0] : undefined,
    (page) => read.update(([current]) => [appendAppRows(current, page)]),
  );

  if (read.type === 'loading') return <LedgerSkeleton width="wide" />;
  if (read.type === 'error') {
    return (
      <ScreenFailure
        title="Failed to load Apps"
        message={read.failure.message}
        onRetry={read.reload}
      />
    );
  }
  const [listed] = read.value;
  return (
    <>
      <AppList
        grid={grid}
        owner={owner}
        onOwner={setOwner}
        onGrid={setGrid}
        lane={lane}
        onLane={setLane}
        view={listed}
        onNavigate={onNavigate}
        deletion={deletion}
        filter={filter}
        onFilter={setFilter}
        filterRef={box}
        {...paging}
        aside={<AppsActivity onNavigate={onNavigate} />}
        isAdmin={isAdmin}
      />
      <DeleteAppDialog deletion={deletion} />
    </>
  );
}
