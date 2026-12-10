import { CheckCircle2, Circle, Clock, Minus, XCircle } from 'lucide-react';
import type { BuildListItem, DeployLedgerItem } from '../../commands/views.ts';
import { cn } from '../ui/utils.ts';

export type StageState = 'done' | 'active' | 'failed' | 'pending' | 'skipped';

export interface PipelineStage {
  readonly id: 'source' | 'build' | 'verify' | 'place';
  readonly label: string;
  readonly state: StageState;
  readonly detail?: string;
}

function shortRef(value: string | null | undefined, length = 8): string {
  if (!value) return '—';
  return value.length > length ? value.slice(0, length) : value;
}

function StageGlyph({ state }: { readonly state: StageState }) {
  switch (state) {
    case 'done':
      return (
        <CheckCircle2 className="size-4 text-success" aria-hidden="true" />
      );
    case 'active':
      return (
        <Clock
          className="size-4 text-warning motion-safe:animate-pulse"
          aria-hidden="true"
        />
      );
    case 'failed':
      return <XCircle className="size-4 text-destructive" aria-hidden="true" />;
    case 'skipped':
      return (
        <Minus className="size-4 text-muted-foreground" aria-hidden="true" />
      );
    case 'pending':
      return (
        <Circle className="size-4 text-muted-foreground" aria-hidden="true" />
      );
  }
}

export function PipelineStrip({
  stages,
  className,
}: {
  readonly stages: readonly PipelineStage[];
  readonly className?: string;
}) {
  return (
    <ol
      aria-label="Delivery pipeline"
      className={cn(
        'grid grid-cols-2 gap-2 rounded-lg border border-border-soft bg-card p-3 sm:grid-cols-4',
        className,
      )}
    >
      {stages.map((stage, index) => (
        <li
          key={stage.id}
          className={cn(
            'relative flex items-start gap-2.5 rounded-md px-2 py-1.5',
            stage.state === 'active' && 'bg-warning-soft/35',
            stage.state === 'failed' && 'bg-destructive-soft/35',
          )}
        >
          <div className="mt-0.5 shrink-0">
            <StageGlyph state={stage.state} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="text-micro font-mono text-muted-foreground tabular-nums">
                {index + 1}.
              </span>
              <span className="text-caption font-semibold text-foreground">
                {stage.label}
              </span>
            </div>
            {stage.detail ? (
              <p className="truncate font-mono text-[11px] text-muted-foreground">
                {stage.detail}
              </p>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  );
}

export function buildPipelineStages(build: BuildListItem): PipelineStage[] {
  const buildState: StageState =
    build.status === 'SUCCEEDED'
      ? 'done'
      : build.status === 'FAILED'
        ? 'failed'
        : 'active';
  const verifyState: StageState =
    build.artifactDigest !== null
      ? 'done'
      : build.status === 'FAILED'
        ? 'skipped'
        : build.status === 'SUCCEEDED'
          ? 'active'
          : 'pending';
  const placeState: StageState =
    build.deployId !== null
      ? 'done'
      : build.status === 'FAILED'
        ? 'skipped'
        : 'pending';

  return [
    {
      id: 'source',
      label: 'Source',
      state: 'done',
      detail: shortRef(build.commit),
    },
    {
      id: 'build',
      label: 'Build',
      state: buildState,
      detail: build.runner ?? build.status.toLowerCase(),
    },
    {
      id: 'verify',
      label: 'Verify',
      state: verifyState,
      detail: build.artifactDigest ? 'Attested' : 'Awaiting artifact',
    },
    {
      id: 'place',
      label: 'Place',
      state: placeState,
      detail:
        build.deployId !== null
          ? `Deploy #${build.deployId}`
          : build.dispatchWaitingOn
            ? 'Blocked'
            : 'Ready',
    },
  ];
}

export function artifactPipelineStages(artifact: {
  readonly commit: string;
  readonly supplied: boolean;
  readonly signed: boolean;
  readonly provenanceLevel: string | number | null;
  readonly deploys: number;
}): PipelineStage[] {
  const provenance =
    artifact.provenanceLevel !== null
      ? `SLSA L${artifact.provenanceLevel}`
      : artifact.signed
        ? 'Signed'
        : 'Unsigned';
  return [
    {
      id: 'source',
      label: 'Source',
      state: 'done',
      detail: shortRef(artifact.commit),
    },
    {
      id: 'build',
      label: 'Build',
      state: artifact.supplied ? 'skipped' : 'done',
      detail: artifact.supplied ? 'Supplied artifact' : 'Built artifact',
    },
    {
      id: 'verify',
      label: 'Verify',
      state: artifact.signed ? 'done' : 'pending',
      detail: provenance,
    },
    {
      id: 'place',
      label: 'Place',
      state: artifact.deploys > 0 ? 'done' : 'pending',
      detail:
        artifact.deploys > 0
          ? `${artifact.deploys} deploy${artifact.deploys === 1 ? '' : 's'}`
          : 'Never placed',
    },
  ];
}

export function deployPipelineStages(
  deploy: DeployLedgerItem,
): PipelineStage[] {
  const placeState: StageState =
    deploy.faulty || deploy.phase === 'FAILED'
      ? 'failed'
      : deploy.phase === 'LIVE'
        ? 'done'
        : 'active';

  return [
    {
      id: 'source',
      label: 'Source',
      state: 'done',
      detail: shortRef(deploy.commit),
    },
    {
      id: 'build',
      label: 'Build',
      state: 'done',
      detail: `#${deploy.buildId}`,
    },
    {
      id: 'verify',
      label: 'Verify',
      state: 'done',
      detail: 'Admitted',
    },
    {
      id: 'place',
      label: 'Place',
      state: placeState,
      detail: deploy.faulty ? 'Faulty' : deploy.phase.toLowerCase(),
    },
  ];
}
