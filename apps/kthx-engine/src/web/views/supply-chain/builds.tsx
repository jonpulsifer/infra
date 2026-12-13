import type { BuildListItem } from '../../../commands/views.ts';
import { command } from '../../client.ts';
import type { ExplorerTone } from '../../components/object-explorer.tsx';
import { useRead } from '../../poll.ts';
import { BuildScreen } from '../apps/deploy-detail.tsx';
import {
  DeliveryQueue,
  type DeliveryRow,
  useDeliveryHistory,
} from '../operations/delivery-queue.tsx';
import { LedgerSkeleton, ScreenFailure } from '../screen.tsx';
import { SupplyChainTabs } from './tabs.tsx';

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
  const name = `${build.app}/${build.component}`;
  return {
    id: build.id,
    name,
    context: [`Build #${build.id}`, build.runner, build.targetShape]
      .filter(Boolean)
      .join(' · '),
    summary: build.commitMessage || build.commit.slice(0, 12),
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
    search: `${build.commit} ${build.artifactDigest ?? ''}`,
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
      description="Recent builds and artifacts awaiting deployment."
      noun="builds"
      navigation={<SupplyChainTabs current="builds" onNavigate={onNavigate} />}
      groups={buildGroups(recent)}
      history={history.rows.map(buildRow)}
      historyControl={history.control}
    />
  );
}
