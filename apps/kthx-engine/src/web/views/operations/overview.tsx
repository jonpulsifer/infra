import {
  ArrowUpRight,
  Bot,
  Database,
  ExternalLink,
  Globe,
  Plus,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import {
  type AppListItem,
  appStatusWord,
  type BuildListItem,
  type DeployLedgerItem,
  type TargetListItem,
  targetName,
} from '../../../commands/views.ts';
import {
  DefinitionGrid,
  ObjectExplorer,
} from '../../components/object-explorer.tsx';
import { useRead } from '../../poll.ts';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Eyebrow } from '../../ui/card.tsx';
import { Ref } from '../../ui/copy.tsx';
import { Page } from '../../ui/page.tsx';
import { Skeleton, SkeletonRows } from '../../ui/skeleton.tsx';
import { Tabs } from '../../ui/tabs.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import { appHref } from '../apps/list.tsx';
import type { Artifact, Thread } from '../mate/lib/types.ts';
import { ScreenFailure } from '../screen.tsx';
import { activityEntries } from './activity.ts';
import { Capacity } from './capacity.tsx';
import { ClusterUsage } from './cluster-usage.tsx';
import { deployTone, deployWord } from './deploys.tsx';
import { HomeOpsSection } from './home-ops.tsx';

type Lane = 'all' | 'attention' | 'inflight' | 'builds' | 'deploys';

function appFault(app: AppListItem) {
  return app.faulty || app.phase === 'FAILED';
}

function healthy(target: TargetListItem) {
  return (
    target.configured &&
    target.status === 'connected' &&
    target.health === 'healthy'
  );
}

function pageCount(loaded: number, hasMore: boolean): string {
  return hasMore ? `${loaded}+` : String(loaded);
}

export function verdict(counts: {
  apps: number;
  failedApps: number;
  inFlightApps: number;
  failedDeploys: number;
  failedBuilds: number;
  runningBuilds: number;
  attentionTargets: number;
  liveApps: number;
}): { headline: string; lede: string } {
  const { apps, liveApps, failedApps, attentionTargets, runningBuilds } =
    counts;
  if (!apps)
    return { headline: 'No apps yet.', lede: 'Create an App to get started.' };
  const live = `${liveApps} of ${apps} ${apps === 1 ? 'app' : 'apps'} live.`;
  if (failedApps)
    return {
      headline:
        failedApps === 1
          ? 'One app needs attention.'
          : `${failedApps} apps need attention.`,
      lede: `${live} Review the flagged apps below.`,
    };
  if (attentionTargets)
    return {
      headline: live,
      lede: `${attentionTargets} ${attentionTargets === 1 ? 'target needs' : 'targets need'} attention.`,
    };
  if (counts.inFlightApps || runningBuilds) {
    const changes = [];
    if (counts.inFlightApps)
      changes.push(
        `${counts.inFlightApps} ${counts.inFlightApps === 1 ? 'app' : 'apps'} pending`,
      );
    if (runningBuilds)
      changes.push(
        `${runningBuilds} ${runningBuilds === 1 ? 'build' : 'builds'} in progress`,
      );
    return { headline: live, lede: `${changes.join(' · ')}.` };
  }
  if (counts.failedDeploys || counts.failedBuilds)
    return { headline: live, lede: 'Recent activity includes failures.' };
  return { headline: live, lede: 'No recent build or deploy failures.' };
}

export function Overview({
  apps,
  builds,
  deploys,
  targets,
  buildsHasMore = false,
  deploysHasMore = false,
  onNavigate,
  isAdmin = true,
  settingsOwner = isAdmin,
  siteCount,
  datastoreCount,
  pinnedArtifacts,
  opsThreads,
}: {
  readonly apps: readonly AppListItem[];
  readonly builds: readonly BuildListItem[];
  readonly deploys: readonly DeployLedgerItem[];
  readonly targets: readonly TargetListItem[];
  readonly buildsHasMore?: boolean;
  readonly deploysHasMore?: boolean;
  readonly onNavigate: (path: string) => void;
  readonly isAdmin?: boolean;
  readonly settingsOwner?: boolean;
  readonly siteCount?: number | null;
  readonly datastoreCount?: number;
  readonly pinnedArtifacts?: readonly Artifact[];
  readonly opsThreads?: readonly Thread[];
}) {
  const activity = useRef<HTMLElement>(null);
  function showActivity(filter: Lane) {
    setLane(filter);
    activity.current?.focus({ preventScroll: true });
    activity.current?.scrollIntoView({ block: 'start' });
  }
  const [lane, setLane] = useState<Lane>('all');

  const liveApps = apps.filter(
    (app) => !appFault(app) && app.phase === 'LIVE',
  ).length;
  const failedApps = apps.filter(appFault).length;
  const inFlightApps = apps.length - liveApps - failedApps;

  const failedDeploys = deploys.filter(
    (deploy) => deploy.faulty || deploy.phase === 'FAILED',
  ).length;

  const runningBuilds = builds.filter(
    (build) => build.status === 'RUNNING' || build.status === 'PENDING',
  ).length;
  const failedBuilds = builds.filter(
    (build) => build.status === 'FAILED',
  ).length;
  const attentionTargets = targets.filter((t) => !healthy(t)).length;
  const serving = deploys.filter((deploy) => deploy.current);

  const entries = useMemo(
    () => activityEntries(builds, deploys),
    [builds, deploys],
  );

  const attentionCount = entries.filter(
    (entry) => entry.tone === 'destructive' || entry.tone === 'warning',
  ).length;
  const inFlightCount = entries.filter((entry) => entry.active).length;

  const feed = entries.filter((entry) => {
    if (lane === 'attention') {
      return entry.tone === 'destructive' || entry.tone === 'warning';
    }
    if (lane === 'inflight') return entry.active;
    if (lane === 'builds') return entry.kind === 'build';
    if (lane === 'deploys') return entry.kind === 'deploy';
    return true;
  });

  const byId = new Map(entries.map((entry) => [entry.id, entry]));

  const { headline, lede } = verdict({
    apps: apps.length,
    failedApps,
    inFlightApps,
    failedDeploys,
    failedBuilds,
    runningBuilds,
    attentionTargets,
    liveApps,
  });

  const clusters = isAdmin
    ? targets.filter(
        (t) =>
          t.adapter === 'kubernetes' &&
          t.status === 'connected' &&
          t.configured,
      )
    : [];
  return (
    <Page className="gap-5 px-4 py-5 sm:px-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-display">
            {headline}
          </h1>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
            {!apps.length && !isAdmin ? 'No deployments to show.' : lede}
            {attentionCount > 0 && (
              <button
                type="button"
                className="font-medium text-status-building underline-offset-2 hover:underline"
                onClick={() => showActivity('attention')}
              >
                Review activity ({attentionCount})
              </button>
            )}
            {inFlightCount > 0 && (
              <button
                type="button"
                className="font-medium text-foreground underline-offset-2 hover:underline"
                onClick={() => showActivity('inflight')}
              >
                In flight ({inFlightCount})
              </button>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {siteCount !== undefined && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onNavigate('/apps')}
            >
              <Globe aria-hidden="true" />
              Sites · {siteCount ?? 'Unavailable'}
            </Button>
          )}
          {datastoreCount !== undefined && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onNavigate('/datastores')}
            >
              <Database aria-hidden="true" />
              Datastores · {datastoreCount}
            </Button>
          )}
          <Button variant="outline" onClick={() => onNavigate('/mate')}>
            <Bot aria-hidden="true" />
            Open Crew
          </Button>
          {isAdmin && (
            <Button onClick={() => onNavigate('/apps/new')}>
              <Plus aria-hidden="true" />
              Create App
            </Button>
          )}
        </div>
      </header>

      {clusters.length > 0 && (
        <section
          aria-label="Cluster usage"
          className="grid items-start gap-4 lg:grid-cols-2"
        >
          {clusters.map((target) => (
            <ClusterUsage
              key={target.id}
              targetId={target.id}
              name={target.vessel}
              onNavigate={onNavigate}
            />
          ))}
        </section>
      )}

      <StandingState
        settingsOwner={settingsOwner}
        apps={apps}
        targets={targets}
        onNavigate={onNavigate}
      />

      <HomeOpsSection
        onNavigate={onNavigate}
        isAdmin={isAdmin}
        pinnedArtifacts={pinnedArtifacts}
        opsThreads={opsThreads}
      />

      <section aria-label="Serving" className="min-w-0">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">Recent releases</h2>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onNavigate('/deploys')}
          >
            Deploy ledger <ArrowUpRight aria-hidden="true" />
          </Button>
        </div>
        {serving.length ? (
          <div className="divide-y rounded-xl border bg-card">
            {serving.map((deploy) => (
              <div
                key={deploy.id}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 py-2 text-sm lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto]"
              >
                <button
                  type="button"
                  className="min-w-0 text-left hover:underline"
                  onClick={() => onNavigate(`/deploys/${deploy.id}`)}
                >
                  <span className="block truncate font-medium">
                    {deploy.app} / {deploy.component}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {deploy.target} · Build #{deploy.buildId}
                  </span>
                </button>
                <Ref
                  className="col-span-2 row-start-2 lg:col-span-1 lg:row-start-auto"
                  value={deploy.commit}
                  kind="commit"
                  headline={deploy.commitMessage}
                />
                <div className="flex flex-col items-end gap-1 sm:flex-row sm:gap-3">
                  <Badge tone={deployTone(deploy.phase, deploy.faulty)}>
                    {deployWord(deploy.phase, deploy.faulty)}
                  </Badge>
                  <Timestamp
                    at={deploy.at}
                    when={deploy.when}
                    className="text-xs text-muted-foreground"
                  />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            No current releases in the latest deploys.
          </p>
        )}
      </section>

      <section
        ref={activity}
        tabIndex={-1}
        aria-label="Activity"
        className="flex min-w-0 scroll-mt-4 flex-col gap-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">Activity</h2>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Button
              variant="outline"
              size="sm"
              onClick={() => onNavigate('/builds')}
            >
              Builds · {pageCount(builds.length, buildsHasMore)}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => onNavigate('/deploys')}
            >
              Deploys · {pageCount(deploys.length, deploysHasMore)}
            </Button>
            {(buildsHasMore || deploysHasMore) && (
              <span>Latest page, not a fleet total</span>
            )}
          </div>
        </div>
        <Tabs
          variant="pill"
          label="Filter activity"
          current={lane}
          onSelect={(id) => setLane(id as Lane)}
          items={[
            { id: 'all', label: 'All', count: entries.length },
            { id: 'attention', label: 'Attention', count: attentionCount },
            { id: 'inflight', label: 'In flight', count: inFlightCount },
            { id: 'builds', label: 'Builds', count: builds.length },
            { id: 'deploys', label: 'Deploys', count: deploys.length },
          ]}
        />
        <ObjectExplorer
          items={feed}
          filterPlaceholder="Filter activity…"
          empty={
            <p className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">
              {entries.length
                ? 'No matching activity on this page.'
                : 'No builds or deploys yet.'}
            </p>
          }
          renderInspector={(item) => {
            const entry = byId.get(item.id);
            if (!entry) return null;
            const buildPath = entry.buildPath;
            return (
              <>
                <Eyebrow>{entry.eyebrow}</Eyebrow>
                <div className="mt-1 flex flex-wrap items-center gap-3">
                  <h3 className="text-lg font-semibold tracking-tight">
                    {entry.title}
                  </h3>
                  <Badge tone={entry.tone}>{entry.status}</Badge>
                  <Timestamp
                    at={entry.at}
                    when={entry.when}
                    className="text-xs font-mono text-muted-foreground"
                  />
                </div>
                <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
                  {entry.summary}
                </p>
                <DefinitionGrid entries={entry.facts} />
                <div className="mt-6 flex flex-wrap gap-2">
                  <Button onClick={() => onNavigate(entry.path)}>
                    Open {entry.kind === 'build' ? 'Build' : 'Deploy'}
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => onNavigate(entry.appPath)}
                  >
                    Open App
                  </Button>
                  {buildPath ? (
                    <Button
                      variant="outline"
                      onClick={() => onNavigate(buildPath)}
                    >
                      View Build
                    </Button>
                  ) : null}
                </div>
              </>
            );
          }}
        />
      </section>
    </Page>
  );
}

function StandingState({
  settingsOwner,
  apps,
  targets,
  onNavigate,
}: {
  readonly settingsOwner: boolean;
  readonly apps: readonly AppListItem[];
  readonly targets: readonly TargetListItem[];
  readonly onNavigate: (path: string) => void;
}) {
  const rank = (app: AppListItem) =>
    appFault(app) ? 0 : app.phase === 'LIVE' ? 2 : 1;
  const ordered = [...apps].sort((a, b) => rank(a) - rank(b));
  const connections = [...targets].sort(
    (a, b) => Number(healthy(a)) - Number(healthy(b)),
  );
  return (
    <section
      aria-label="Standing state"
      className="grid items-start gap-4 lg:grid-cols-2"
    >
      <div className="min-w-0 rounded-xl border bg-card">
        <div className="flex items-center justify-between gap-2 border-b px-4 py-2.5">
          <h2 className="font-semibold">Apps</h2>
          <Button size="sm" variant="ghost" onClick={() => onNavigate('/apps')}>
            All Apps <ArrowUpRight aria-hidden="true" />
          </Button>
        </div>
        <ul className="max-h-96 divide-y overflow-y-auto">
          {ordered.map((app) => {
            const href =
              app.urlLive && !appFault(app) ? appHref(app.url) : null;
            return (
              <li
                key={app.id}
                className="flex items-center gap-3 px-4 hover:bg-muted/50"
              >
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center justify-between gap-3 py-2.5 text-left text-sm"
                  onClick={() => onNavigate(`/apps/${app.id}`)}
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium">
                      {app.name}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {targetName(app.vessel, app.target)}
                      {(app.componentCount ?? 0) > 1
                        ? ` · ${app.componentCount} components`
                        : ''}
                    </span>
                  </span>
                  <Badge
                    tone={
                      appFault(app)
                        ? 'destructive'
                        : app.phase === 'LIVE'
                          ? 'success'
                          : 'warning'
                    }
                  >
                    {appStatusWord(app)}
                  </Badge>
                </button>
                {href && (
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Visit ${app.name}`}
                    title={href}
                    className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <ExternalLink aria-hidden="true" className="size-4" />
                  </a>
                )}
              </li>
            );
          })}
          {!apps.length && (
            <li className="p-4 text-sm text-muted-foreground">No apps yet.</li>
          )}
        </ul>
      </div>
      <div className="min-w-0 rounded-xl border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5">
          <h2 className="font-semibold">
            Targets{' '}
            <span className="ml-1 text-xs font-normal text-muted-foreground">
              {targets.filter(healthy).length}/{targets.length} healthy
            </span>
          </h2>
          {settingsOwner && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => onNavigate('/settings/targets')}
            >
              {targets.length ? 'Target Settings' : 'Connect Target'}{' '}
              <ArrowUpRight aria-hidden="true" />
            </Button>
          )}
        </div>
        <ul className="max-h-96 divide-y overflow-y-auto">
          {connections.map((target) => {
            const status = !target.configured
              ? 'Setup needed'
              : target.status !== 'connected'
                ? 'Disconnected'
                : healthy(target)
                  ? 'Healthy'
                  : 'Needs attention';
            const content = (
              <>
                <span className="min-w-0">
                  <span className="block truncate font-medium">
                    {target.vessel || target.adapter}
                  </span>
                  <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">
                    {target.adapter}
                    {!healthy(target) && target.prerequisiteFailures?.[0]
                      ? ` · ${target.prerequisiteFailures[0]}`
                      : ''}
                  </span>
                </span>
                <Badge tone={healthy(target) ? 'success' : 'warning'}>
                  {status}
                </Badge>
              </>
            );
            const row =
              'flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left text-sm';
            return (
              <li key={target.id}>
                {settingsOwner ? (
                  <button
                    type="button"
                    className={`${row} hover:bg-muted/50`}
                    onClick={() =>
                      onNavigate(
                        `/settings/targets/${encodeURIComponent(target.id)}`,
                      )
                    }
                  >
                    {content}
                  </button>
                ) : (
                  <div className={row}>{content}</div>
                )}
              </li>
            );
          })}
          {!targets.length && (
            <li className="p-4 text-sm text-muted-foreground">
              No targets connected.
            </li>
          )}
        </ul>
      </div>
    </section>
  );
}

function OverviewSkeleton() {
  return (
    <Page>
      <div className="flex flex-col gap-2.5">
        <Skeleton className="h-3 w-24" />
        <Skeleton className="h-7 w-56" />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Skeleton className="h-52" />
        <Skeleton className="h-52" />
      </div>
      <SkeletonRows rows={8} />
    </Page>
  );
}

export function OverviewScreen(props: Parameters<typeof OperationsScreen>[0]) {
  const [operations, setOperations] = useState(false);
  if (props.isAdmin === false) return <OperationsScreen {...props} />;
  return (
    <div className="flex w-full min-w-0 flex-col">
      <div className="flex justify-center gap-2 p-2">
        {[false, true].map((op) => (
          <Button
            key={String(op)}
            size="sm"
            variant={operations === op ? 'default' : 'outline'}
            aria-pressed={operations === op}
            onClick={() => setOperations(op)}
          >
            {op ? 'Operations' : 'Crew capacity'}
          </Button>
        ))}
      </div>
      {operations ? <OperationsScreen {...props} /> : <Capacity />}
    </div>
  );
}

function OperationsScreen({
  onNavigate,
  isAdmin = true,
  settingsOwner = isAdmin,
}: {
  onNavigate: (path: string) => void;
  isAdmin?: boolean;
  settingsOwner?: boolean;
}) {
  const read = useRead(
    [
      ['listAppRows', { limit: 1 }],
      ['listDatastores', {}],
      ['listBuilds', { limit: 12 }],
      ['listAllDeploys', { limit: 12 }],
      ['listTargets', {}],
    ],
    15_000,
  );

  if (read.type === 'loading') return <OverviewSkeleton />;
  if (read.type === 'error') {
    return (
      <ScreenFailure
        title="Failed to load Overview"
        message={read.failure.message}
        onRetry={read.reload}
      />
    );
  }
  const [inventory, datastores, builds, deploys, targets] = read.value;
  return (
    <Overview
      apps={inventory.rows.flatMap((r) => (r.kind === 'app' ? [r.app] : []))}
      datastoreCount={datastores.datastores.length}
      siteCount={inventory.sites.state === 'ok' ? inventory.sites.total : null}
      builds={builds.builds}
      deploys={deploys.deploys}
      targets={targets.targets}
      buildsHasMore={builds.nextBefore !== null}
      deploysHasMore={deploys.nextBefore !== null}
      onNavigate={onNavigate}
      isAdmin={isAdmin}
      settingsOwner={settingsOwner}
    />
  );
}
