import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Rocket,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { DeployLedgerItem, DeployPhase } from '../../../commands/views.ts';
import deployFlow from '../../client/diagrams/deploy.svg';
import { command, type OutputOf } from '../../client.ts';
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
  EvidenceResults,
  PipelineStrip,
} from '../../components/pipeline-strip.tsx';
import { useRead } from '../../poll.ts';
import {
  Checkpoint,
  CheckpointIcon,
} from '../../ui/ai-elements/checkpoint.tsx';
import { Alert, AlertDescription, AlertTitle } from '../../ui/alert.tsx';
import { Badge, Dot } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Eyebrow } from '../../ui/card.tsx';
import { Ref } from '../../ui/copy.tsx';
import type { Column } from '../../ui/data-table.tsx';
import { EmptyState } from '../../ui/empty-state.tsx';
import { Page } from '../../ui/page.tsx';
import { SkeletonRows } from '../../ui/skeleton.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import { notify } from '../../ui/toast.tsx';
import { LedgerSkeleton, mergeLedger, ScreenFailure } from '../screen.tsx';

export function deployTone(
  phase: DeployPhase,
  faulty = false,
  current = true,
): ExplorerTone {
  if (faulty || phase === 'FAILED') return 'destructive';
  if (phase === 'LIVE') return current ? 'success' : 'idle';
  return 'accent';
}

export function deployWord(
  phase: DeployPhase,
  faulty = false,
  current = true,
): string {
  if (faulty) return 'faulty';
  if (phase === 'LIVE' && !current) return 'superseded';
  return phase.toLowerCase();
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
        <div className="truncate font-mono text-xs text-muted-foreground">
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
      <span className="inline-flex items-center rounded-md border border-border bg-secondary/45 px-2 py-0.5 text-xs text-foreground">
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
          <p className="truncate text-sm font-medium text-foreground">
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
    sortValue: (deploy) =>
      deployWord(deploy.phase, deploy.faulty, deploy.current),
    cell: (deploy) => (
      <Badge tone={deployTone(deploy.phase, deploy.faulty, deploy.current)}>
        {isDeployInFlight(deploy) ? <Dot pulse /> : <Dot />}
        {deployWord(deploy.phase, deploy.faulty, deploy.current)}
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
          className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-3.5 py-2 text-xs shadow-xs"
        >
          <span className="font-medium text-muted-foreground">Posture</span>
          <Badge tone={serving.length > 0 ? 'success' : 'idle'}>
            {serving.length} now serving
          </Badge>
          <Badge tone={inFlight > 0 ? 'warning' : 'idle'}>
            {inFlight} in flight
          </Badge>
          <Badge tone={faulty > 0 ? 'destructive' : 'idle'}>
            {faulty} faulty
          </Badge>
          <Badge tone="idle">
            {liveCount} live / {deploys.length} loaded
          </Badge>
        </section>
      ) : null}

      {serving.length > 0 ? (
        <section
          aria-label="Serving placements"
          className="flex flex-wrap items-center gap-2"
        >
          <span className="text-xs font-medium text-muted-foreground">
            Now serving
          </span>
          {serving.slice(0, 6).map((deploy) => (
            <button
              key={`serving:${deploy.id}`}
              type="button"
              onClick={() => onNavigate(`/deploys/${deploy.id}`)}
              className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1 text-xs shadow-xs transition-colors hover:bg-accent/70"
            >
              <CheckCircle2
                aria-hidden="true"
                className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
              />
              <span className="font-medium text-foreground">
                {deploy.app}/{deploy.component}
              </span>
              <span className="font-mono text-muted-foreground">
                {deploy.target}
              </span>
              <span className="font-mono text-muted-foreground">
                #{deploy.buildId}
              </span>
            </button>
          ))}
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
                <h2 className="mt-1 text-lg font-semibold tracking-tight">
                  {deploy.app} / {deploy.component} on {deploy.target}
                </h2>
                {deploy.commitMessage ? (
                  <p className="mt-1 text-sm text-muted-foreground">
                    {deploy.commitMessage}
                  </p>
                ) : null}
              </div>
              <div className="ml-auto flex flex-wrap items-center gap-2">
                {deploy.current ? <Badge tone="success">serving</Badge> : null}
                <Badge
                  tone={deployTone(deploy.phase, deploy.faulty, deploy.current)}
                >
                  {deployWord(deploy.phase, deploy.faulty, deploy.current)}
                </Badge>
                <Timestamp
                  at={deploy.at}
                  when={deploy.when}
                  className="text-xs text-muted-foreground"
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

            <p className="mt-4 text-sm leading-6 text-muted-foreground">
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
                  value: deployWord(
                    deploy.phase,
                    deploy.faulty,
                    deploy.current,
                  ),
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
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 text-sm text-muted-foreground shadow-xs">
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
    <section className="mt-5">
      <Checkpoint className="mb-3">
        <CheckpointIcon>
          <Activity aria-hidden="true" className="size-3.5" />
        </CheckpointIcon>
        <span className="font-medium text-foreground">Observed evidence</span>
      </Checkpoint>
      {state.type === 'loading' ? (
        <div className="mt-2">
          <p className="sr-only">Loading Deploy evidence…</p>
          <SkeletonRows rows={4} />
        </div>
      ) : state.type === 'error' ? (
        <p className="mt-2 text-sm text-destructive">{state.message}</p>
      ) : (
        <EvidenceResults
          title="Observed evidence"
          suites={[
            {
              name: 'Placement',
              items: state.detail.deploy.resources,
            },
            state.detail.deploy.build === null
              ? {
                  name: 'Artifact production',
                  empty: 'Supplied artifact; no builder ran.',
                }
              : {
                  name: 'Artifact production',
                  items: state.detail.deploy.build.steps,
                },
          ]}
        />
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
