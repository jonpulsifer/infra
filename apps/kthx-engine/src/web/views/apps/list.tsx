import { ChevronRight, Plus, Search } from 'lucide-react';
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
  DeleteAppButton,
  DeleteAppDialog,
  useAppDeletion,
} from '../../components/delete-app.tsx';
import { AppIcon } from '../../components/identity.tsx';
import { ExplorerPageHeader } from '../../components/object-explorer.tsx';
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
import { Kbd } from '../../ui/kbd.tsx';
import { TargetIcon } from '../../ui/logo.tsx';
import { Page } from '../../ui/page.tsx';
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
  return `kthx · Quick site${site.held ? ' · held' : ''}`;
}

function haystack(row: AppRowView): string {
  if (row.kind === 'site') {
    const { site } = row;
    return `site ${site.name} ${site.url} ${site.owner ?? ''} ${siteDeployment(site)}`.toLowerCase();
  }
  const { app } = row;
  return `app ${app.name} ${app.kind} ${app.target} ${app.vessel} ${app.source} ${app.url} ${app.artifact} ${app.commit ?? ''} ${app.commitMessage ?? ''}`.toLowerCase();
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

const COLUMNS =
  'grid-cols-[minmax(0,1fr)_auto] lg:grid-cols-[minmax(0,1.2fr)_120px_minmax(0,1.4fr)_minmax(0,1fr)_84px]';
const lanes = [
  'all',
  'app',
  'site',
  'live',
  'building',
  'failed',
  'idle',
] as const;
type Lane = (typeof lanes)[number];
const labels = {
  all: 'All',
  app: 'Apps',
  site: 'Sites',
  live: 'Live',
  building: 'In progress',
  failed: 'Failed',
  idle: 'Idle',
};
const tones = {
  live: 'success',
  building: 'warning',
  failed: 'destructive',
  idle: 'idle',
} as const;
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
function RowEnd({ children }: { readonly children?: ReactNode }) {
  return (
    <span className="flex items-center gap-1 pr-3">
      {children ?? <span aria-hidden="true" className="size-9" />}
      <ChevronRight
        aria-hidden="true"
        className="size-4 shrink-0 text-muted-foreground"
      />
    </span>
  );
}

function RowCells({
  kind,
  name,
  subtitle,
  grid,
  tone,
  deploymentIcon,
  revision,
  dot,
  status,
  deployment,
  domain,
  at,
  when,
}: {
  readonly kind: AppRowView['kind'];
  readonly name: string;
  readonly grid: boolean;
  readonly tone: AppDotTone;
  readonly deploymentIcon?: ReactNode;
  readonly revision?: string | undefined;
  readonly subtitle: string | null;
  readonly dot: ReactNode;
  readonly status: string;
  readonly deployment: string;
  readonly domain: string;
  readonly at?: string;
  readonly when?: string;
}) {
  return (
    <>
      <span className="flex min-w-0 items-center gap-2.5">
        <AppIcon name={name} site={kind === 'site'} />
        <span className="min-w-0">
          <span className="block truncate text-sm font-semibold" title={name}>
            {name}
          </span>
          <span
            className="block truncate text-xs text-muted-foreground"
            title={subtitle ?? kind}
          >
            {kind}
            {subtitle === null ? '' : ` · ${subtitle}`}
          </span>
        </span>
      </span>
      <Badge
        className="max-w-full gap-1.5 justify-self-end lg:justify-self-start"
        tone={tones[tone]}
      >
        {dot}
        {status}
      </Badge>
      <span
        className={cn(
          'flex min-w-0 items-center gap-2 text-xs',
          grid ? 'col-span-2' : 'col-span-2 lg:col-span-1',
        )}
      >
        {deploymentIcon}
        <span className="min-w-0">
          <span className="block truncate" title={deployment}>
            {deployment}
          </span>
          {revision && (
            <span
              className="block truncate text-muted-foreground"
              title={revision}
            >
              {revision}
            </span>
          )}
        </span>
      </span>
      <span className="truncate text-xs text-muted-foreground" title={domain}>
        {domain}
      </span>
      <span className="truncate text-right text-xs text-muted-foreground">
        {at ? <Timestamp at={at} when={when} /> : '—'}
      </span>
    </>
  );
}

const TILE =
  'flex min-w-0 items-start rounded-xl border bg-card transition-colors hover:bg-secondary/60 [&>span]:pt-2';
const ROW =
  'flex items-stretch border-b border-border last:border-b-0 hover:bg-secondary/60';
const ROW_BUTTON =
  'grid min-w-0 flex-1 items-center gap-x-3 gap-y-1.5 px-3 py-2.5 text-left';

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
          revision={[app.commit?.slice(0, 7), app.commitMessage]
            .filter(Boolean)
            .join(' · ')}
          name={app.name}
          subtitle={app.source}
          dot={<AppDot app={app} />}
          status={status}
          deployment={appDeployment(app)}
          domain={domainOf(app.url)}
          at={app.at}
          when={app.when}
        />
      </button>
      <RowEnd>
        {deletion && (
          <DeleteAppButton appId={app.id} name={app.name} deletion={deletion} />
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
          subtitle={
            site.owner === undefined ? null : (site.owner ?? 'anonymous')
          }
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
          deployment={siteDeployment(site)}
          domain={domainOf(site.url)}
          at={site.at}
          when={site.when}
        />
      </button>
      <RowEnd />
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
  if (read.type === 'error') {
    return (
      <ActivityAside
        entries={null}
        failure={read.failure.message}
        onNavigate={onNavigate}
      />
    );
  }
  return (
    <ActivityAside
      entries={
        read.type === 'success'
          ? activityEntries(read.value[0].builds, read.value[1].deploys)
          : null
      }
      onNavigate={onNavigate}
    />
  );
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
  isAdmin?: boolean;
}) {
  const { rows } = view;
  const needle = filter.trim().toLowerCase();
  const matches =
    needle === '' ? rows : rows.filter((row) => haystack(row).includes(needle));

  const shown = matches.filter((row) => matchesLane(row, lane));
  return (
    <Page width="wide">
      <ExplorerPageHeader
        eyebrow={appsEyebrow(view)}
        title="Apps"
        description="Apps show their least healthy component."
        actions={
          isAdmin ? (
            <Button onClick={() => onNavigate('/apps/new')}>
              <Plus aria-hidden="true" className="size-4" /> New App
            </Button>
          ) : undefined
        }
      />

      <div
        className={cn(
          'grid items-start gap-4',
          aside !== undefined && '2xl:grid-cols-[minmax(0,1fr)_20rem]',
        )}
      >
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
                <Button
                  className="mt-4"
                  onClick={() => onNavigate('/apps/new')}
                >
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
                <label className="flex min-w-40 flex-1 sm:ml-auto sm:max-w-64 focus-within:ring-2 focus-within:ring-ring items-center gap-2 rounded-lg border border-border bg-card px-3">
                  <Search
                    aria-hidden="true"
                    className="size-4 shrink-0 text-muted-foreground"
                  />
                  <input
                    ref={filterRef}
                    value={filter}
                    onChange={(event) => onFilter?.(event.target.value)}
                    placeholder={`Filter the ${rows.length} loaded Apps`}
                    aria-label="Filter the loaded Apps"
                    className="min-w-0 w-full bg-transparent py-2 text-sm outline-none placeholder:text-muted-foreground"
                  />
                  {filter === '' ? <Kbd>/</Kbd> : null}
                </label>
                {onGrid && (
                  <ViewMode
                    alternative="Grid"
                    active={grid}
                    onChange={onGrid}
                  />
                )}
              </div>
              <div
                className={
                  grid
                    ? undefined
                    : 'overflow-hidden rounded-xl border border-border bg-card'
                }
              >
                <div
                  aria-hidden="true"
                  className={cn(
                    'hidden border-b border-border bg-secondary/60',
                    !grid && 'lg:flex',
                  )}
                >
                  <div
                    className={cn(
                      'grid flex-1 gap-x-3 px-3 py-2',
                      'text-xs font-medium text-muted-foreground',
                      COLUMNS,
                    )}
                  >
                    <span>App</span>
                    <span>Status</span>
                    <span>Deployment</span>
                    <span>Domain</span>
                    <span className="text-right">Deployed</span>
                  </div>
                  <span className="invisible flex">
                    <RowEnd />
                  </span>
                </div>

                {shown.length === 0 ? (
                  <p className="px-4 py-10 text-center text-sm text-muted-foreground">
                    No loaded App matches{' '}
                    {filter ? `“${filter}”` : 'this filter'}.
                  </p>
                ) : (
                  <ul
                    className={
                      grid
                        ? 'grid grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-3'
                        : undefined
                    }
                  >
                    {shown.map((row) =>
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
                )}
              </div>
            </>
          )}

          <SitesFooter
            view={view}
            loadingMore={loadingMore}
            loadError={loadError}
            onLoadMore={onLoadMore}
          />
        </div>
        {aside}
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
  const box = useRef<HTMLInputElement>(null);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      const active = document.activeElement;
      if (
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
