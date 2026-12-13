import {
  type DeployLedgerItem,
  type DeployPhase,
  deployPhaseWord,
  isInFlight,
} from '../../../commands/views.ts';
import { command } from '../../client.ts';
import type { ExplorerTone } from '../../components/object-explorer.tsx';
import { useRead } from '../../poll.ts';
import { DeployScreen } from '../apps/deploy-detail.tsx';
import { LedgerSkeleton, ScreenFailure } from '../screen.tsx';
import {
  DeliveryQueue,
  type DeliveryRow,
  useDeliveryHistory,
} from './delivery-queue.tsx';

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

function deployRow(deploy: DeployLedgerItem): DeliveryRow {
  const name = `${deploy.app}/${deploy.component}`;
  const { phase, faulty, current } = deploy;
  return {
    id: deploy.id,
    name,
    context: `${deploy.target} · Deploy #${deploy.id} · Build #${deploy.buildId}`,
    summary: deploy.commitMessage || deploy.commit.slice(0, 12),
    note: null,
    status: faulty
      ? 'Faulty'
      : deployPhaseWord(phase, phase === 'LIVE' && !current),
    tone: deployTone(phase, faulty, current),
    at: deploy.at,
    when: deploy.when,
    path: `/deploys/${deploy.id}`,
    action: faulty || phase === 'FAILED' ? 'Inspect failure' : 'Open deploy',
    search: `${deploy.commit} ${deploy.configVersion ?? ''}`,
  };
}

function deployGroups(recent: readonly DeployLedgerItem[]) {
  const seen = new Set<string>();
  const attention: DeliveryRow[] = [];
  const rollingOut: DeliveryRow[] = [];
  const live: DeliveryRow[] = [];
  for (const deploy of recent) {
    const key = `${deploy.componentId}/${deploy.targetId}`;
    const latest = !seen.has(key);
    seen.add(key);
    if (deploy.faulty || deploy.phase === 'FAILED') {
      if (deploy.current || latest) attention.push(deployRow(deploy));
    } else if (isInFlight(deploy.phase)) {
      rollingOut.push({ ...deployRow(deploy), action: 'Watch rollout' });
    } else if (deploy.current && deploy.phase === 'LIVE') {
      live.push({ ...deployRow(deploy), action: 'Open release' });
    }
  }
  return [
    { label: 'Needs attention', rows: attention },
    { label: 'Rolling out', rows: rollingOut },
    { label: 'Current releases', rows: live },
  ];
}

export function DeploysScreen({
  onNavigate,
  isAdmin = false,
}: {
  readonly onNavigate?: (path: string) => void;
  readonly isAdmin?: boolean;
}) {
  const read = useRead([['listAllDeploys', {}]], 15_000);
  const listed = read.type === 'success' ? read.value[0] : null;
  const recent = listed?.deploys ?? [];
  const history = useDeliveryHistory(
    recent,
    listed?.nextBefore ?? null,
    async (before) => {
      const result = await command('listAllDeploys', { before });
      if (!result.ok) throw new Error(result.failure.message);
      return {
        rows: result.value.deploys,
        nextBefore: result.value.nextBefore,
      };
    },
  );

  if (read.type === 'loading') return <LedgerSkeleton width="reading" />;
  if (read.type === 'error') {
    return (
      <ScreenFailure
        title="Failed to load Deploys"
        message={read.failure.message}
        onRetry={read.reload}
        width="reading"
      />
    );
  }
  return (
    <DeliveryQueue
      {...(onNavigate
        ? {
            inspect: (id: number) => (
              <DeployScreen
                key={id}
                deployId={String(id)}
                isAdmin={isAdmin}
                onNavigate={onNavigate}
              />
            ),
          }
        : {})}
      title="Deploys"
      description="Current releases and recent attempts by target."
      noun="deploys"
      groups={deployGroups(recent)}
      history={history.rows.map(deployRow)}
      historyControl={history.control}
    />
  );
}
