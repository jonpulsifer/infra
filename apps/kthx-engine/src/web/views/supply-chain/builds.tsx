import { Activity, AlertTriangle, Clock, Hammer } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { BuildListItem } from '../../../commands/views.ts';
import { command, type OutputOf } from '../../client.ts';
import {
  DefinitionGrid,
  ExplorerPageHeader,
  type ExplorerTone,
  type FilterLane,
  LedgerExplorer,
} from '../../components/object-explorer.tsx';
import {
  buildPipelineStages,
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
import { LedgerSkeleton, mergeLedger, ScreenFailure } from '../screen.tsx';
import { SupplyChainFlow, SupplyChainTabs } from './tabs.tsx';

export function buildTone(
  build: Pick<BuildListItem, 'status' | 'dispatchWaitingOn'>,
): ExplorerTone {
  if (build.status === 'FAILED') return 'destructive';
  if (build.status === 'SUCCEEDED') return 'success';
  if (build.dispatchWaitingOn !== null) return 'warning';
  return 'accent';
}

function buildWord(
  build: Pick<BuildListItem, 'status' | 'dispatchWaitingOn'>,
): string {
  if (build.dispatchWaitingOn !== null && build.status === 'PENDING') {
    return 'waiting';
  }
  return build.status.toLowerCase();
}

const COLUMNS: readonly Column<BuildListItem>[] = [
  {
    id: 'id',
    header: '#',
    mono: true,
    sortable: true,
    sortValue: (build) => build.id,
    cell: (build) => `#${build.id}`,
  },
  {
    id: 'app',
    header: 'App',
    sortable: true,
    sortValue: (build) => `${build.app}/${build.component}`,
    cell: (build) => (
      <div className="min-w-0">
        <div className="truncate font-semibold text-foreground">
          {build.app}
        </div>
        <div className="truncate font-mono text-caption text-muted-foreground">
          {build.component}
        </div>
      </div>
    ),
  },
  {
    id: 'status',
    header: 'Status',
    sortable: true,
    sortValue: (build) => buildWord(build),
    cell: (build) => (
      <Badge tone={buildTone(build)}>
        {build.status === 'RUNNING' || build.status === 'PENDING' ? (
          <Dot pulse />
        ) : (
          <Dot />
        )}
        {buildWord(build)}
      </Badge>
    ),
  },
  {
    id: 'runner',
    header: 'Runner',
    sortable: true,
    sortValue: (build) => build.runner ?? 'supplied',
    cell: (build) =>
      build.runner ?? <span className="text-muted-foreground">supplied</span>,
  },
  {
    id: 'shape',
    header: 'Shape',
    mono: true,
    sortable: true,
    sortValue: (build) => build.targetShape,
    cell: (build) => build.targetShape,
  },
  {
    id: 'artifact',
    header: 'Artifact',
    cell: (build) =>
      build.artifactDigest ? (
        <Ref value={build.artifactDigest} kind="digest" />
      ) : (
        <span className="text-muted-foreground">—</span>
      ),
  },
  {
    id: 'commit',
    header: 'Commit',
    cell: (build) => (
      <div className="min-w-0 max-w-xs">
        {build.commitMessage ? (
          <p className="truncate text-body font-medium text-foreground">
            {build.commitMessage}
          </p>
        ) : null}
        <Ref value={build.commit} kind="commit" />
      </div>
    ),
  },
  {
    id: 'at',
    header: 'At',
    align: 'end',
    sortable: true,
    sortValue: (build) => build.at,
    cell: (build) => <Timestamp at={build.at} when={build.when} />,
  },
];

const LANES: readonly FilterLane<BuildListItem>[] = [
  { id: 'all', label: 'All', matches: () => true },
  {
    id: 'active',
    label: 'Active',
    matches: (build) =>
      build.status === 'PENDING' || build.status === 'RUNNING',
  },
  {
    id: 'failed',
    label: 'Failed',
    matches: (build) => build.status === 'FAILED',
  },
  {
    id: 'succeeded',
    label: 'Succeeded',
    matches: (build) => build.status === 'SUCCEEDED',
  },
];

export function BuildLedger({
  builds,
  onNavigate,
  hasMore = false,
  loadingMore = false,
  loadError = null,
  onLoadMore,
}: {
  readonly builds: readonly BuildListItem[];
  readonly onNavigate: (path: string) => void;
  readonly hasMore?: boolean;
  readonly loadingMore?: boolean;
  readonly loadError?: string | null;
  readonly onLoadMore?: () => void;
}) {
  const active = builds.filter(
    (build) => build.status === 'PENDING' || build.status === 'RUNNING',
  ).length;
  const failed = builds.filter((build) => build.status === 'FAILED').length;
  const succeeded = builds.filter(
    (build) => build.status === 'SUCCEEDED',
  ).length;
  const placed = builds.filter((build) => build.deployId !== null).length;

  return (
    <Page width="wide" className="gap-5">
      <ExplorerPageHeader
        eyebrow="Supply chain / Builds"
        title="Builds"
        description="Build attempts turn Source into a verifiable Artifact. Pick a row to read its pipeline progress, builder, and recorded step log."
      />
      <SupplyChainTabs
        current="builds"
        counts={{ builds: builds.length }}
        onNavigate={onNavigate}
      />

      {builds.length > 0 ? (
        <section
          aria-label="Build posture"
          className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-3.5 py-2 text-xs shadow-xs"
        >
          <span className="font-medium text-muted-foreground">Posture</span>
          <Badge tone={active > 0 ? 'warning' : 'idle'}>{active} active</Badge>
          <Badge tone={succeeded > 0 ? 'success' : 'idle'}>
            {succeeded} succeeded
          </Badge>
          <Badge tone={failed > 0 ? 'destructive' : 'idle'}>
            {failed} failed
          </Badge>
          <Badge tone="idle">{placed} placed</Badge>
        </section>
      ) : null}

      <LedgerExplorer
        columns={COLUMNS}
        rows={builds}
        rowKey={(build) => `build:${build.id}`}
        rowSearch={(build) =>
          `${build.id} ${build.app} ${build.component} ${build.commit} ${build.status} ${build.runner ?? ''} ${build.targetShape} ${build.artifactDigest ?? ''} ${build.commitMessage ?? ''}`
        }
        filterPlaceholder="Filter Builds by app, commit, runner or digest…"
        caption="Build ledger"
        lanes={LANES}
        empty={
          <EmptyState
            icon={<Hammer />}
            title="No Builds yet."
            action={
              <Button variant="outline" onClick={() => onNavigate('/apps')}>
                Open Apps
              </Button>
            }
          >
            Deploy an App to start the first Build.
          </EmptyState>
        }
        inspectorLabel={(build) => `Build ${build.id}`}
        renderInspector={(build) => (
          <div>
            <div className="flex flex-wrap items-start gap-3">
              <div className="min-w-0 flex-1">
                <Eyebrow>Build / #{build.id}</Eyebrow>
                <h2 className="mt-1 text-title font-semibold tracking-tight">
                  {build.app} / {build.component}
                </h2>
                {build.commitMessage ? (
                  <p className="mt-1 text-body text-muted-foreground">
                    {build.commitMessage}
                  </p>
                ) : null}
              </div>
              <div className="ml-auto flex flex-wrap items-center gap-2">
                <Badge tone={buildTone(build)}>{buildWord(build)}</Badge>
                <Timestamp
                  at={build.at}
                  when={build.when}
                  className="text-caption text-muted-foreground"
                />
              </div>
            </div>

            <PipelineStrip
              stages={buildPipelineStages(build)}
              className="mt-4"
            />

            {build.dispatchWaitingOn ? (
              <Alert variant="warning" className="mt-4">
                <Clock aria-hidden="true" />
                <AlertTitle>Waiting on dispatch</AlertTitle>
                <AlertDescription>{build.dispatchWaitingOn}</AlertDescription>
              </Alert>
            ) : build.status === 'FAILED' ? (
              <Alert variant="destructive" className="mt-4">
                <AlertTriangle aria-hidden="true" />
                <AlertTitle>
                  Build failed before producing an artifact
                </AlertTitle>
                <AlertDescription>
                  Check observed steps below or open the Build detail page for
                  full logs.
                </AlertDescription>
              </Alert>
            ) : null}

            <p className="mt-4 text-body leading-6 text-subtle">
              {build.runner
                ? `Running on ${build.runner} (${build.targetShape}).`
                : 'Supplied artifact — no builder ran.'}{' '}
              {build.artifactDigest
                ? 'Recorded output digest below.'
                : 'Did not produce a recorded artifact digest.'}
            </p>

            <DefinitionGrid
              entries={[
                { label: 'App', value: build.app },
                { label: 'Component', value: build.component, mono: true },
                { label: 'Runner', value: build.runner ?? 'supplied' },
                { label: 'Shape', value: build.targetShape, mono: true },
                { label: 'Output kind', value: build.artifactType },
                {
                  label: 'Commit',
                  value: <Ref value={build.commit} kind="commit" />,
                  title: build.commit,
                },
                {
                  label: 'Artifact',
                  value: build.artifactDigest ? (
                    <Ref value={build.artifactDigest} kind="digest" />
                  ) : (
                    'none'
                  ),
                  title: build.artifactDigest ?? undefined,
                },
                {
                  label: 'Deploy',
                  value: build.deployId ? `#${build.deployId}` : 'none yet',
                  mono: build.deployId !== null,
                },
              ]}
            />

            <BuildEvidence buildId={build.id} />

            <div className="mt-6 flex flex-wrap gap-2">
              <Button onClick={() => onNavigate(`/builds/${build.id}`)}>
                Open Build
              </Button>
              {build.deployId !== null ? (
                <Button
                  variant="outline"
                  onClick={() => onNavigate(`/deploys/${build.deployId}`)}
                >
                  Open Deploy #{build.deployId}
                </Button>
              ) : null}
              <Button
                variant="outline"
                onClick={() => onNavigate(`/apps/${build.appId}`)}
              >
                Open App
              </Button>
              <Button variant="ghost" onClick={() => onNavigate('/artifacts')}>
                Artifacts
              </Button>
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
              `Showing the newest ${builds.length} Builds.`
            )}
          </span>
          <Button variant="outline" disabled={loadingMore} onClick={onLoadMore}>
            {loadingMore ? (
              <>
                <Clock className="size-3.5 animate-spin" aria-hidden="true" />
                Loading older Builds…
              </>
            ) : (
              'Load older Builds'
            )}
          </Button>
        </div>
      ) : null}

      <SupplyChainFlow />
    </Page>
  );
}

function BuildEvidence({ buildId }: { readonly buildId: number }) {
  const [state, setState] = useState<
    | { type: 'loading' }
    | { type: 'error'; message: string }
    | { type: 'success'; detail: OutputOf<'getBuildDetail'> }
  >({ type: 'loading' });

  useEffect(() => {
    let live = true;
    setState({ type: 'loading' });
    command('getBuildDetail', { id: buildId })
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
  }, [buildId]);

  return (
    <section className="mt-5">
      <Checkpoint className="mb-3">
        <CheckpointIcon>
          <Activity aria-hidden="true" className="size-3.5" />
        </CheckpointIcon>
        <span className="font-medium text-foreground">Observed steps</span>
      </Checkpoint>
      {state.type === 'loading' ? (
        <div className="mt-2">
          <p className="sr-only">Loading Build evidence…</p>
          <SkeletonRows rows={3} />
        </div>
      ) : state.type === 'error' ? (
        <p className="mt-2 text-body text-destructive">{state.message}</p>
      ) : state.detail.attempt.build === null ? (
        <p className="mt-2 text-body text-muted-foreground">
          This was a supplied artifact; no builder ran.
        </p>
      ) : (
        <EvidenceResults
          title="Observed steps"
          suites={[
            {
              name: state.detail.attempt.build.runner ?? 'Builder steps',
              items: state.detail.attempt.build.steps,
            },
          ]}
        />
      )}
    </section>
  );
}

export function BuildsScreen({
  onNavigate,
}: {
  onNavigate: (path: string) => void;
}) {
  const read = useRead(
    [['listBuilds', {}]],
    15_000,
    [],
    ([fresh], [current]) => [
      {
        ...fresh,
        builds: mergeLedger(fresh.builds, current.builds),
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
      const result = await command('listBuilds', { before: listed.nextBefore });
      if (!result.ok) {
        setOlderError(result.failure.message);
        return;
      }
      read.update(([current]) => [
        {
          ...current,
          builds: mergeLedger(current.builds, result.value.builds),
          nextBefore: result.value.nextBefore,
        },
      ]);
    } catch (cause) {
      setOlderError(
        cause instanceof Error ? cause.message : 'Loading older Builds failed',
      );
    } finally {
      setLoadingOlder(false);
    }
  };

  if (read.type === 'loading') return <LedgerSkeleton />;
  if (read.type === 'error') {
    return (
      <ScreenFailure
        title="Failed to load Builds"
        message={read.failure.message}
        onRetry={read.reload}
      />
    );
  }
  const [listed] = read.value;
  return (
    <BuildLedger
      builds={listed.builds}
      onNavigate={onNavigate}
      hasMore={listed.nextBefore !== null}
      loadingMore={loadingOlder}
      loadError={olderError}
      onLoadMore={() => void loadOlder()}
    />
  );
}
