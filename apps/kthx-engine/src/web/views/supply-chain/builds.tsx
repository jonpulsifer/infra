import type { BuildListItem } from '../../../commands/views.ts';
import { runnerLabel } from '../../client/build-adapters.ts';
import { command } from '../../client.ts';
import { AppIcon } from '../../components/identity.tsx';
import type { ExplorerTone } from '../../components/object-explorer.tsx';
import {
  BuilderIcon,
  BuildProof,
  ReleaseFlow,
} from '../../components/release-flow.tsx';
import { useRead } from '../../poll.ts';
import { Badge } from '../../ui/badge.tsx';
import { BuildScreen } from '../apps/deploy-detail.tsx';
import {
  DeliveryQueue,
  type DeliveryRow,
  useDeliveryHistory,
} from '../operations/delivery-queue.tsx';
import { LedgerSkeleton, ScreenFailure } from '../screen.tsx';
import { shortDigest } from './sources.tsx';
import { SupplyChainHeader, SupplyChainTabs } from './tabs.tsx';

export function buildTone(
  build: Pick<BuildListItem, 'status' | 'dispatchWaitingOn'>,
): ExplorerTone {
  if (build.status === 'FAILED') return 'destructive';
  if (build.status === 'SUCCEEDED') return 'success';
  if (build.dispatchWaitingOn !== null) return 'warning';
  return 'accent';
}

function needsDispatch(build: BuildListItem): boolean {
  return build.status === 'PENDING' && build.dispatchWaitingOn !== null;
}

function buildRow(build: BuildListItem): DeliveryRow {
  const waiting = needsDispatch(build);
  const provider = runnerLabel(build.runner, build.runnerAdapter);
  const name = `${build.app}/${build.component}`;
  return {
    id: build.id,
    name,
    provider: (
      <span className="flex min-w-0 items-center gap-2 text-xs">
        <BuilderIcon runner={build.runnerAdapter ?? build.runner} />
        <span className="truncate">
          {provider ?? (build.evidence?.supplied ? 'Imported' : 'No runner')}
        </span>
      </span>
    ),
    context: [`Build #${build.id}`, provider, build.targetShape]
      .filter(Boolean)
      .join(' · '),
    summary: build.commitMessage || build.commit.slice(0, 12),
    revision: build.commit.slice(0, 7),
    note: waiting
      ? build.dispatchWaitingOn
      : build.deployId === null
        ? null
        : `Used by Deploy #${build.deployId}`,
    status: waiting ? 'Waiting on dispatch' : build.status.toLowerCase(),
    tone: buildTone(build),
    at: build.at,
    when: build.when,
    path: `/builds/${build.id}`,
    action: build.status === 'FAILED' ? 'Inspect failure' : 'Open build',
    search: `${build.evidence?.sourceDigest ?? ''} ${build.commit} ${build.artifactDigest ?? ''}`,
  };
}

function buildGroups(recent: readonly BuildListItem[]) {
  const seen = new Set<string>();
  const attention: DeliveryRow[] = [];
  const running: DeliveryRow[] = [];
  const ready: DeliveryRow[] = [];
  for (const build of recent) {
    const key = `${build.componentId}/${build.targetShape}`;
    const latest = !seen.has(key);
    seen.add(key);
    if (needsDispatch(build)) {
      attention.push({ ...buildRow(build), action: 'Inspect blocker' });
    } else if (build.status === 'FAILED') {
      if (latest) attention.push(buildRow(build));
    } else if (build.status === 'PENDING' || build.status === 'RUNNING') {
      running.push({ ...buildRow(build), action: 'Watch build' });
    } else if (
      latest &&
      build.artifactDigest !== null &&
      build.deployId === null
    ) {
      ready.push({ ...buildRow(build), action: 'Review artifact' });
    }
  }
  return [
    { label: 'Needs attention', rows: attention },
    { label: 'In progress', rows: running },
    { label: 'Artifacts not yet deployed', rows: ready },
  ];
}

function BuildTrace({ build }: { readonly build: BuildListItem }) {
  const {
    id,
    app,
    appId,
    component,
    evidence,
    commit,
    artifactDigest,
    deployId,
  } = build;

  const runner = runnerLabel(build.runner, build.runnerAdapter);
  return (
    <ReleaseFlow
      heading={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <a
            className="flex min-w-0 items-center gap-2 font-semibold hover:text-brand [overflow-wrap:anywhere]"
            href={`#/apps/${appId}`}
          >
            <AppIcon name={app} className="size-6" />
            {app} / {component}
          </a>
          {evidence ? (
            <BuildProof
              id={id}
              runner={runner}
              commit={commit}
              artifactDigest={artifactDigest}
              evidence={evidence}
            />
          ) : (
            <Badge tone={buildTone(build)}>{build.status.toLowerCase()}</Badge>
          )}
        </div>
      }
      steps={[
        {
          label: 'Source',
          value: evidence?.supplied
            ? 'Uploaded output'
            : commit.slice(0, 12) || 'No revision',
          copy: evidence?.supplied
            ? (evidence.sourceDigest ?? undefined)
            : commit,
        },
        {
          label: 'Build',
          icon: <BuilderIcon runner={build.runnerAdapter ?? runner} />,
          value: `#${id} · ${runner ?? (evidence?.supplied ? 'Imported' : build.status.toLowerCase())}`,
          href: `#/builds/${id}`,
        },
        {
          label: 'Artifact',
          value: artifactDigest ? shortDigest(artifactDigest) : 'Not produced',
          copy: artifactDigest ?? undefined,
        },
        {
          label: 'Deploy',
          value: deployId === null ? 'Not deployed' : `Deploy #${deployId}`,
          href: deployId === null ? undefined : `#/deploys/${deployId}`,
        },
      ]}
    />
  );
}

export function BuildsScreen({
  onNavigate,
  isAdmin = false,
}: {
  readonly isAdmin?: boolean;
  readonly onNavigate: (path: string) => void;
}) {
  const read = useRead([['listBuilds', {}]], 15_000);
  const listed = read.type === 'success' ? read.value[0] : null;
  const recent = listed?.builds ?? [];
  const history = useDeliveryHistory(
    recent,
    listed?.nextBefore ?? null,
    async (before) => {
      const result = await command('listBuilds', { before });
      if (!result.ok) throw new Error(result.failure.message);
      return { rows: result.value.builds, nextBefore: result.value.nextBefore };
    },
  );

  if (read.type === 'loading') return <LedgerSkeleton width="reading" />;
  if (read.type === 'error') {
    return (
      <ScreenFailure
        title="Failed to load Builds"
        message={read.failure.message}
        onRetry={read.reload}
        width="reading"
      />
    );
  }
  return (
    <DeliveryQueue
      inspect={(id) => (
        <BuildScreen
          key={id}
          buildId={String(id)}
          isAdmin={isAdmin}
          onNavigate={onNavigate}
        />
      )}
      title="Builds"
      header={<SupplyChainHeader onNavigate={onNavigate} />}
      trace={(id) => {
        const build = history.rows.find((row) => row.id === id);
        return build ? <BuildTrace key={build.id} build={build} /> : null;
      }}
      noun="builds"
      navigation={<SupplyChainTabs current="builds" onNavigate={onNavigate} />}
      groups={buildGroups(recent)}
      history={history.rows.map(buildRow)}
      historyControl={history.control}
    />
  );
}
