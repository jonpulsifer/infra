import type {
  BuildListItem,
  ChecklistItem,
  DeployLedgerItem,
  StepStatus,
} from '../../commands/views.ts';
import {
  Plan,
  PlanAction,
  PlanContent,
  PlanHeader,
  PlanStep,
  type PlanStepStatus,
  PlanTitle,
  PlanTrigger,
} from '../ui/ai-elements/plan.tsx';
import {
  Test,
  type TestItemStatus,
  TestResults,
  TestResultsContent,
  TestResultsHeader,
  TestResultsProgress,
  TestResultsSummary,
  TestSuite,
  TestSuiteContent,
  TestSuiteName,
  TestSuiteStats,
} from '../ui/ai-elements/test-results.tsx';
import { Badge } from '../ui/badge.tsx';
import { CardTitle } from '../ui/card.tsx';

export type StageState = PlanStepStatus;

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

function toTestStatus(status: StepStatus): TestItemStatus {
  switch (status) {
    case 'done':
      return 'passed';
    case 'failed':
      return 'failed';
    case 'running':
      return 'running';
    case 'waiting':
      return 'waiting';
  }
}

export interface EvidenceSuite {
  readonly name: string;
  readonly items?: readonly ChecklistItem[];
  readonly empty?: string;
}

export function EvidenceResults({
  title,
  suites,
}: {
  readonly title: string;
  readonly suites: readonly EvidenceSuite[];
}) {
  const all = suites.flatMap((suite) => suite.items ?? []);
  const passed = all.filter((item) => item.status === 'done').length;
  const failed = all.filter((item) => item.status === 'failed').length;
  const running = all.filter((item) => item.status === 'running').length;
  const skipped = all.filter((item) => item.status === 'waiting').length;

  return (
    <TestResults
      summary={{
        passed,
        failed,
        running,
        skipped,
        total: all.length,
      }}
    >
      <TestResultsHeader>
        <CardTitle className="text-sm">{title}</CardTitle>
        <TestResultsSummary />
      </TestResultsHeader>
      <TestResultsProgress />
      <TestResultsContent>
        {suites.map((suite) => {
          if (!suite.items) {
            return (
              <div
                key={suite.name}
                className="rounded-md border border-border-soft bg-background/60 px-3 py-2 text-xs text-muted-foreground"
              >
                <p className="font-medium text-foreground">{suite.name}</p>
                {suite.empty ? <p className="mt-1">{suite.empty}</p> : null}
              </div>
            );
          }
          const suitePassed = suite.items.filter(
            (item) => item.status === 'done',
          ).length;
          const suiteFailed = suite.items.filter(
            (item) => item.status === 'failed',
          ).length;
          return (
            <TestSuite key={suite.name} defaultOpen>
              <TestSuiteName
                name={suite.name}
                stats={
                  <TestSuiteStats
                    passed={suitePassed}
                    failed={suiteFailed}
                    total={suite.items.length}
                  />
                }
              />
              <TestSuiteContent>
                {suite.items.map((item) => (
                  <Test
                    key={item.name}
                    name={item.name}
                    status={toTestStatus(item.status)}
                    detail={item.detail}
                  />
                ))}
              </TestSuiteContent>
            </TestSuite>
          );
        })}
      </TestResultsContent>
    </TestResults>
  );
}

export function PipelineStrip({
  stages,
  className,
}: {
  readonly stages: readonly PipelineStage[];
  readonly className?: string;
}) {
  const doneCount = stages.filter((stage) => stage.state === 'done').length;
  const active = stages.some((stage) => stage.state === 'active');

  return (
    <Plan defaultOpen isStreaming={active} className={className}>
      <PlanHeader>
        <PlanTitle>Delivery pipeline</PlanTitle>
        <PlanAction>
          <Badge tone={active ? 'warning' : 'idle'}>
            {doneCount}/{stages.length}
          </Badge>
          <PlanTrigger />
        </PlanAction>
      </PlanHeader>
      <PlanContent>
        <ol
          aria-label="Delivery pipeline"
          className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-4"
        >
          {stages.map((stage, index) => (
            <PlanStep
              key={stage.id}
              index={index + 1}
              title={stage.label}
              detail={stage.detail}
              status={stage.state}
            />
          ))}
        </ol>
      </PlanContent>
    </Plan>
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
