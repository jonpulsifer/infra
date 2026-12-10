import { AlertTriangle, CheckCircle2, Clock, Rocket } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { DeployLedgerItem, DeployPhase } from '../../../commands/views.ts';
import deployFlow from '../../client/diagrams/deploy.svg';
import { command, type OutputOf } from '../../client.ts';
import { Checklist } from '../../components/checklist.tsx';
import { Flow } from '../../components/flow.tsx';
import {
  DefinitionGrid,
  ExplorerPageHeader,
  type ExplorerTone,
  type FilterLane,
  LedgerExplorer,
} from '../../components/object-explorer.tsx';
import {
  deployPipelineStages,
  PipelineStrip,
} from '../../components/pipeline-strip.tsx';
import { useRead } from '../../poll.ts';
import { Alert, AlertDescription, AlertTitle } from '../../ui/alert.tsx';
import { Badge, Dot } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Card, CardContent, Eyebrow } from '../../ui/card.tsx';
import { Ref } from '../../ui/copy.tsx';
import type { Column } from '../../ui/data-table.tsx';
import { EmptyState } from '../../ui/empty-state.tsx';
import { Metric } from '../../ui/metric.tsx';
import { Page } from '../../ui/page.tsx';
import { SkeletonRows } from '../../ui/skeleton.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import { notify } from '../../ui/toast.tsx';
import { LedgerSkeleton, mergeLedger, ScreenFailure } from '../screen.tsx';

export function deployTone(phase: DeployPhase, faulty = false): ExplorerTone {
  if (faulty || phase === 'FAILED') return 'destructive';
  if (phase === 'LIVE') return 'success';
  return 'accent';
}

export function deployWord(phase: DeployPhase, faulty = false): string {
  return faulty ? 'faulty' : phase.toLowerCase();
}

function isDeployInFlight(deploy: DeployLedgerItem): boolean {
  return !deploy.faulty && deploy.phase !== 'LIVE' && deploy.phase !== 'FAILED';
}

const COLUMNS: readonly Column<DeployLedgerItem>[] = [
  {
    id: 'id',
    header: '#',
    mono: true,
    sortable: true,
    sortValue: (deploy) => deploy.id,
    cell: (deploy) => `#${deploy.id}`,
  },
  {
    id: 'app',
    header: 'App',
    sortable: true,
    sortValue: (deploy) => `${deploy.app}/${deploy.component}`,
    cell: (deploy) => (
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="truncate font-semibold text-foreground">
            {deploy.app}
          </span>
          {deploy.current ? (
            <Badge tone="success">
              <Dot />
              now serving
            </Badge>
          ) : null}
        </div>
        <div className="truncate font-mono text-caption text-muted-foreground">
          {deploy.component}
        </div>
      </div>
    ),
  },
  {
    id: 'target',
    header: 'Target',
    sortable: true,
    sortValue: (deploy) => deploy.target,
    cell: (deploy) => (
      <span className="inline-flex items-center rounded-md border border-border-soft bg-secondary/45 px-2 py-0.5 text-caption text-foreground">
        {deploy.target}
      </span>
    ),
  },
  {
    id: 'build',
    header: 'Build',
    mono: true,
    sortable: true,
    sortValue: (deploy) => deploy.buildId,
    cell: (deploy) => `#${deploy.buildId}`,
  },
  {
    id: 'commit',
    header: 'Commit',
    cell: (deploy) => (
      <div className="min-w-0 max-w-xs">
        {deploy.commitMessage ? (
          <p className="truncate text-body font-medium text-foreground">
            {deploy.commitMessage}
          </p>
        ) : null}
        <Ref value={deploy.commit} kind="commit" />
      </div>
    ),
  },
  {
    id: 'phase',
    header: 'Phase',
    sortable: true,
    sortValue: (deploy) => deployWord(deploy.phase, deploy.faulty),
    cell: (deploy) => (
      <Badge tone={deployTone(deploy.phase, deploy.faulty)}>
        {isDeployInFlight(deploy) ? <Dot pulse /> : <Dot />}
        {deployWord(deploy.phase, deploy.faulty)}
      </Badge>
    ),
  },
  {
    id: 'at',
    header: 'At',
    align: 'end',
    sortable: true,
    sortValue: (deploy) => deploy.at,
    cell: (deploy) => <Timestamp at={deploy.at} when={deploy.when} />,
  },
];

const LANES: readonly FilterLane<DeployLedgerItem>[] = [
  { id: 'all', label: 'All', matches: () => true },
  {
    id: 'live',
    label: 'Now serving',
    matches: (deploy) => deploy.current || deploy.phase === 'LIVE',
  },
  {
    id: 'active',
    label: 'In flight',
    matches: isDeployInFlight,
  },
  {
    id: 'faulty',
    label: 'Faulty',
    matches: (deploy) => Boolean(deploy.faulty) || deploy.phase === 'FAILED',
  },
];

export function DeployLedger({
  isAdmin = true,
  deploys,
  onNavigate,
  hasMore = false,
  loadingMore = false,
  loadError = null,
  onLoadMore,
}: {
  readonly isAdmin?: boolean;
  readonly deploys: readonly DeployLedgerItem[];
  readonly onNavigate: (path: string) => void;
  readonly hasMore?: boolean;
  readonly loadingMore?: boolean;
  readonly loadError?: string | null;
  readonly onLoadMore?: () => void;
}) {
  const serving = deploys.filter((deploy) => deploy.current);
  const inFlight = deploys.filter(isDeployInFlight).length;
  const faulty = deploys.filter(
    (deploy) => Boolean(deploy.faulty) || deploy.phase === 'FAILED',
  ).length;
  const liveCount = deploys.filter((deploy) => deploy.phase === 'LIVE').length;

  return (
    <Page width="wide" className="gap-5">
      <ExplorerPageHeader
        eyebrow="Operations / Deploys"
        title="Deploys"
        description="Verified artifacts are placed and observed here. Build failures stay in Builds; runtime and rollout evidence stays with the Deploy."
      />

      {deploys.length > 0 ? (
        <section
          aria-label="Deploy posture"
          className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
        >
          <Metric
            label="Now serving"
            value={serving.length}
            tone={serving.length > 0 ? 'success' : 'idle'}
            footnote="Active placements across targets"
          />
          <Metric
            label="In flight"
            value={inFlight}
            tone={inFlight > 0 ? 'warning' : 'idle'}
            footnote="Applying or reconciling now"
          />
          <Metric
            label="Faulty / failed"
            value={faulty}
            tone={faulty > 0 ? 'destructive' : 'idle'}
            footnote={
              faulty > 0 ? 'Needs operator inspection' : 'No broken placements'
            }
          />
          <Metric
            label="Live total"
            value={liveCount}
            tone="idle"
            footnote={`Across ${deploys.length} loaded Deploys`}
          />
        </section>
      ) : null}

      {serving.length > 0 ? (
        <section
          aria-label="Serving placements"
          className="flex flex-col gap-2"
        >
          <Eyebrow>Now serving</Eyebrow>
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {serving.slice(0, 6).map((deploy) => (
              <Card
                key={`serving:${deploy.id}`}
                className="transition-colors hover:border-accent-line"
              >
                <CardContent className="flex items-start justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <CheckCircle2
                        aria-hidden="true"
                        className="size-3.5 shrink-0 text-success"
                      />
                      <span className="truncate font-semibold text-foreground">
                        {deploy.app}
                      </span>
                      <span className="truncate font-mono text-caption text-muted-foreground">
                        / {deploy.component}
                      </span>
                    </div>
                    {deploy.commitMessage ? (
                      <p className="mt-1 truncate text-caption text-muted-foreground">
                        {deploy.commitMessage}
                      </p>
                    ) : null}
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 font-mono text-micro text-muted-foreground">
                      <span>{deploy.target}</span>
                      <span>·</span>
                      <span>Build #{deploy.buildId}</span>
                      <span>·</span>
                      <Timestamp at={deploy.at} when={deploy.when} />
                    </div>
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => onNavigate(`/deploys/${deploy.id}`)}
                  >
                    Inspect
                  </Button>
                </CardContent>
              </Card>
            ))}
          </div>
        </section>
      ) : null}

      <LedgerExplorer
        detail="inline"
        columns={COLUMNS}
        rows={deploys}
        rowKey={(deploy) => `deploy:${deploy.id}`}
        rowSearch={(deploy) =>
          `${deploy.id} ${deploy.app} ${deploy.component} ${deploy.target} ${deploy.buildId} ${deploy.commit} ${deploy.phase} ${deploy.configVersion ?? ''} ${deploy.requestedBy ?? ''} ${deploy.commitMessage ?? ''}`
        }
        filterPlaceholder="Filter Deploys by app, target, Build, commit or config…"
        caption="Placement ledger"
        lanes={LANES}
        empty={
          <EmptyState
            icon={<Rocket />}
            title="No Deploys yet."
            action={
              <Button variant="outline" onClick={() => onNavigate('/apps')}>
                Open Apps
              </Button>
            }
          >
            An App has not placed an Artifact on a Target yet.
          </EmptyState>
        }
        inspectorLabel={(deploy) => `Deploy ${deploy.id}`}
        renderInspector={(deploy) => (
          <div>
            <div className="flex flex-wrap items-start gap-3">
              <div className="min-w-0 flex-1">
                <Eyebrow>Deploy / #{deploy.id}</Eyebrow>
                <h2 className="mt-1 text-title font-semibold tracking-tight">
                  {deploy.app} / {deploy.component} on {deploy.target}
                </h2>
                {deploy.commitMessage ? (
                  <p className="mt-1 text-body text-muted-foreground">
                    {deploy.commitMessage}
                  </p>
                ) : null}
              </div>
              <div className="ml-auto flex flex-wrap items-center gap-2">
                {deploy.current ? <Badge tone="success">serving</Badge> : null}
                <Badge tone={deployTone(deploy.phase, deploy.faulty)}>
                  {deployWord(deploy.phase, deploy.faulty)}
                </Badge>
                <Timestamp
                  at={deploy.at}
                  when={deploy.when}
                  className="text-caption text-muted-foreground"
                />
              </div>
            </div>

            <PipelineStrip
              stages={deployPipelineStages(deploy)}
              className="mt-4"
            />

            {deploy.faulty || deploy.phase === 'FAILED' ? (
              <Alert variant="destructive" className="mt-4">
                <AlertTriangle aria-hidden="true" />
                <AlertTitle>
                  {deploy.faulty
                    ? 'Runtime placement is faulty'
                    : 'Deployment attempt failed'}
                </AlertTitle>
                <AlertDescription>
                  Open the Deploy detail view for diagnostics and logs, or roll
                  back to the previous healthy release.
                </AlertDescription>
              </Alert>
            ) : null}

            <p className="mt-4 text-body leading-6 text-subtle">
              Placing Build {deploy.buildId} on {deploy.target}. This attempt
              was requested by {deploy.requestedBy ?? 'an automatic sync'} at
              commit <Ref value={deploy.commit} kind="commit" />.
            </p>

            <DefinitionGrid
              entries={[
                { label: 'App', value: deploy.app },
                { label: 'Component', value: deploy.component, mono: true },
                { label: 'Target', value: deploy.target },
                {
                  label: 'Phase',
                  value: deployWord(deploy.phase, deploy.faulty),
                },
                { label: 'Build', value: `#${deploy.buildId}`, mono: true },
                {
                  label: 'Commit',
                  value: <Ref value={deploy.commit} kind="commit" />,
                  title: deploy.commit,
                },
                {
                  label: 'Requested by',
                  value: deploy.requestedBy ?? 'automatic',
                },
                {
                  label: 'Config digest',
                  value: deploy.configVersion ? (
                    <Ref value={deploy.configVersion} kind="digest" />
                  ) : (
                    'none'
                  ),
                  title: deploy.configVersion ?? undefined,
                },
              ]}
            />

            <DeployEvidence deployId={deploy.id} />

            <div className="mt-6 flex flex-wrap gap-2">
              <Button onClick={() => onNavigate(`/deploys/${deploy.id}`)}>
                Open Deploy
              </Button>
              <Button
                variant="outline"
                onClick={() => onNavigate(`/apps/${deploy.appId}`)}
              >
                Open App
              </Button>
              {isAdmin ? (
                <RollbackControl deploy={deploy} onNavigate={onNavigate} />
              ) : null}
            </div>
          </div>
        )}
      />

      {hasMore && onLoadMore ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 text-body text-muted-foreground shadow-xs">
          <span>
            {loadError ? (
              <span className="text-destructive">{loadError}</span>
            ) : (
              `Showing the newest ${deploys.length} Deploys.`
            )}
          </span>
          <Button variant="outline" disabled={loadingMore} onClick={onLoadMore}>
            {loadingMore ? (
              <>
                <Clock className="size-3.5 animate-spin" aria-hidden="true" />
                Loading older Deploys…
              </>
            ) : (
              'Load older Deploys'
            )}
          </Button>
        </div>
      ) : null}

      <Flow
        src={deployFlow}
        label="How a Deploy moves from pending to live"
        alt="An Artifact plus pinned config becomes a Deploy; admitting verifies the signature, then applying renders manifests and watches health to live or faulty, leaving rollback to the last live Build."
      />
    </Page>
  );
}

function RollbackControl({
  deploy,
  onNavigate,
}: {
  readonly deploy: DeployLedgerItem;
  readonly onNavigate: (path: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  if (!deploy.rollbackable) return null;

  const rollback = () => {
    setBusy(true);
    command('rollbackDeploy', {
      componentId: deploy.componentId,
      targetId: deploy.targetId,
      buildId: deploy.buildId,
    })
      .then((result) => {
        setBusy(false);
        if (!result.ok) {
          notify({
            tone: 'destructive',
            title: 'Rollback refused',
            detail: result.failure.message,
          });
          return;
        }
        notify({
          tone: 'success',
          title: `Rolled back to Build ${deploy.buildId}`,
          detail: `${deploy.app} / ${deploy.component} on ${deploy.target}`,
          action: {
            label: 'Open Deploy',
            onSelect: () => onNavigate(`/deploys/${result.value.deployId}`),
          },
        });
      })
      .catch((cause: unknown) => {
        setBusy(false);
        notify({
          tone: 'destructive',
          title: 'Rollback failed',
          detail: cause instanceof Error ? cause.message : 'Server failure',
        });
      });
  };

  return (
    <Button variant="outline" disabled={busy} onClick={rollback}>
      {busy ? 'Rolling back…' : `Roll back to Build ${deploy.buildId}`}
    </Button>
  );
}

function DeployEvidence({ deployId }: { readonly deployId: number }) {
  const [state, setState] = useState<
    | { type: 'loading' }
    | { type: 'error'; message: string }
    | { type: 'success'; detail: OutputOf<'getDeployDetail'> }
  >({ type: 'loading' });

  useEffect(() => {
    let live = true;
    setState({ type: 'loading' });
    command('getDeployDetail', { id: deployId })
      .then((result) => {
        if (!live) return;
        setState(
          result.ok
            ? { type: 'success', detail: result.value }
            : { type: 'error', message: result.failure.message },
        );
      })
      .catch((cause: unknown) => {
        if (live) {
          setState({
            type: 'error',
            message: cause instanceof Error ? cause.message : 'Evidence failed',
          });
        }
      });
    return () => {
      live = false;
    };
  }, [deployId]);

  return (
    <section className="mt-6 border-t border-border pt-5">
      <Eyebrow>Observed evidence</Eyebrow>
      {state.type === 'loading' ? (
        <div className="mt-2">
          <p className="sr-only">Loading Deploy evidence…</p>
          <SkeletonRows rows={4} />
        </div>
      ) : state.type === 'error' ? (
        <p className="mt-2 text-body text-destructive">{state.message}</p>
      ) : (
        <div className="mt-3 grid gap-5 lg:grid-cols-2">
          <div className="rounded-lg border border-border-soft bg-card p-3.5">
            <p className="mb-2 text-caption font-semibold text-muted-foreground">
              Placement
            </p>
            <Checklist items={state.detail.deploy.resources} />
          </div>
          <div className="rounded-lg border border-border-soft bg-card p-3.5">
            <p className="mb-2 text-caption font-semibold text-muted-foreground">
              Artifact production
            </p>
            {state.detail.deploy.build === null ? (
              <p className="py-2 text-body text-muted-foreground">
                Supplied artifact; no builder ran.
              </p>
            ) : (
              <Checklist items={state.detail.deploy.build.steps} />
            )}
          </div>
        </div>
      )}
    </section>
  );
}

export function DeploysScreen({
  isAdmin = true,
  onNavigate,
}: {
  readonly isAdmin?: boolean;
  readonly onNavigate: (path: string) => void;
}) {
  const read = useRead(
    [['listAllDeploys', {}]],
    15_000,
    [],
    ([fresh], [current]) => [
      {
        ...fresh,
        deploys: mergeLedger(fresh.deploys, current.deploys),
        nextBefore: current.nextBefore,
      },
    ],
  );
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);

  const loadOlder = async () => {
    if (read.type !== 'success') return;
    const [listed] = read.value;
    if (listed.nextBefore === null) return;
    setLoadingOlder(true);
    setOlderError(null);
    try {
      const result = await command('listAllDeploys', {
        before: listed.nextBefore,
      });
      if (!result.ok) {
        setOlderError(result.failure.message);
        return;
      }
      read.update(([current]) => [
        {
          ...current,
          deploys: mergeLedger(current.deploys, result.value.deploys),
          nextBefore: result.value.nextBefore,
        },
      ]);
    } catch (cause) {
      setOlderError(
        cause instanceof Error ? cause.message : 'Loading older Deploys failed',
      );
    } finally {
      setLoadingOlder(false);
    }
  };

  if (read.type === 'loading') return <LedgerSkeleton />;
  if (read.type === 'error') {
    return (
      <ScreenFailure
        title="Failed to load Deploys"
        message={read.failure.message}
        onRetry={read.reload}
      />
    );
  }
  const [listed] = read.value;
  return (
    <DeployLedger
      isAdmin={isAdmin}
      deploys={listed.deploys}
      onNavigate={onNavigate}
      hasMore={listed.nextBefore !== null}
      loadingMore={loadingOlder}
      loadError={olderError}
      onLoadMore={() => void loadOlder()}
    />
  );
}
