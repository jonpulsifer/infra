import type { App, AttemptEvent, Build } from '../../db/schema.ts';
import type { CommandContext } from '../types.ts';
import type {
  BuildView,
  ChecklistItem,
  LogFidelity,
  LogLine,
  SourceView,
  StepStatus,
  StepTime,
} from '../views.ts';

export function buildStepStatus(status: Build['status']): StepStatus {
  if (status === 'SUCCEEDED') return 'done';
  if (status === 'FAILED') return 'failed';
  if (status === 'PENDING') return 'waiting';
  return 'running';
}

export function isSuppliedArtifact(build: Build): boolean {
  return (
    build.runner === null &&
    build.artifactDigest !== null &&
    build.artifactDigest === build.bundleDigest
  );
}

export function sourceViewOf(app: App, build: Build): SourceView {
  const subpath = build.bundleSubpath ?? app.sourceRepoSubpath ?? '.';

  if (app.sourceKind === 'repo') {
    return {
      kind: 'repo',
      repo: app.sourceRepoUrl ?? 'unknown repository',
      commit: build.commit,
      commitMessage: build.commitMessage,
      commitAuthor: build.commitAuthor,
      commitAuthoredAt: build.commitAuthoredAt?.toISOString() ?? null,
      subpath,
    };
  }

  return {
    kind: 'archive',
    digest: build.bundleDigest ?? build.commit,
    location: build.bundleLocation,
    subpath,
    extracted: isSuppliedArtifact(build),
  };
}

export async function buildViewOf(
  context: CommandContext,
  build: Build,
): Promise<{ view: BuildView | null; events: readonly AttemptEvent[] }> {
  if (isSuppliedArtifact(build)) {
    return { view: null, events: [] };
  }

  const events = await context.db.query.attemptEvents.findMany({
    where: (rows, { eq }) => eq(rows.buildId, build.id),
    orderBy: (rows, { asc }) => [asc(rows.id)],
  });

  const status = buildStepStatus(build.status);

  const log: LogLine[] = events
    .filter((event) => event.eventType === 'log' && event.line)
    .map((event) => ({
      text: event.line!,
      tone: event.reason ? ('error' as const) : undefined,
    }));

  const { steps, stepTimes } = checkpointsOf(events, status, build.createdAt);

  return {
    view: {
      status,
      duration: durationOf(context, build, events),
      fidelity: (build.logFidelity ?? 'LIVE_TEXT') as LogFidelity,
      stepTimes,
      steps: steps.length > 0 ? steps : [{ name: 'build artifact', status }],
      log: log.length > 0 ? log.slice(-LOG_TAIL) : null,
      logTotal: log.length,
      runner: build.runner ?? 'hosted runner',
      runnerAdapter:
        context.manifest.build.routes.find(
          (route) => route.name === build.runner,
        )?.adapter ?? null,
      runUrl: build.runUrl ?? null,
    },
    events,
  };
}

const LOG_TAIL = 60;

function stepStatusOf(phase: string | null, failed: boolean): StepStatus {
  if (failed || phase === 'FAILED') return 'failed';
  if (phase === 'SUCCEEDED') return 'done';
  if (phase === 'RUNNING') return 'running';
  return 'waiting';
}

function checkpointsOf(
  events: readonly AttemptEvent[],
  runStatus: StepStatus,
  start: Date,
): { steps: ChecklistItem[]; stepTimes: StepTime[] } {
  interface Checkpoint {
    status: StepStatus;
    logOnly: boolean;
    errored: boolean;
    from: Date;
    to: Date | null;
    line: string | null;
  }
  const seen = new Map<string, Checkpoint>();
  const finished = runStatus !== 'running' && runStatus !== 'waiting';

  for (const event of events) {
    const name = event.resource;
    if (!name) continue;
    const isLog = event.eventType === 'log';
    const prior = seen.get(name);

    if (!prior) {
      seen.set(name, {
        status: isLog
          ? 'running'
          : stepStatusOf(event.phase, event.reason !== null),
        logOnly: isLog,
        errored: isLog && event.reason !== null,
        from: event.createdAt,
        to: null,
        line: isLog ? event.line : null,
      });
      continue;
    }

    if (isLog) {
      if (event.line) prior.line = event.line;
      if (event.reason !== null) prior.errored = true;
      continue;
    }
    prior.logOnly = false;
    prior.status = stepStatusOf(event.phase, event.reason !== null);
    prior.to = prior.status === 'running' ? null : event.createdAt;
  }

  const offset = (at: Date) => Math.max(0, at.getTime() - start.getTime());
  const stepTimes = Array.from(seen.values(), ({ from, to }) => ({
    startMs: offset(from),
    endMs: to === null ? null : offset(to),
  }));
  const steps = Array.from(seen, ([name, checkpoint]) => ({
    name,
    status: resolvedStatus(checkpoint, runStatus, finished),
    ...detailOf(checkpoint),
  }));
  return { steps, stepTimes };
}

function resolvedStatus(
  checkpoint: { status: StepStatus; logOnly: boolean; errored: boolean },
  runStatus: StepStatus,
  finished: boolean,
): StepStatus {
  if (!finished || checkpoint.status !== 'running') return checkpoint.status;
  return checkpoint.logOnly
    ? checkpoint.errored
      ? 'failed'
      : 'done'
    : runStatus;
}

function detailOf(checkpoint: {
  from: Date;
  to: Date | null;
  line: string | null;
}): { detail?: string } {
  if (checkpoint.to !== null) {
    const seconds = Math.max(
      0,
      (checkpoint.to.getTime() - checkpoint.from.getTime()) / 1000,
    );
    return { detail: `${seconds.toFixed(1)}s` };
  }
  if (checkpoint.line !== null) {
    return {
      detail:
        checkpoint.line.length > 64
          ? `${checkpoint.line.slice(0, 63)}…`
          : checkpoint.line,
    };
  }
  return {};
}

function durationOf(
  context: CommandContext,
  build: Build,
  events: readonly AttemptEvent[],
): string | undefined {
  const running = build.status === 'RUNNING';
  const last = events.at(-1);
  if (!(running || last)) return undefined;

  const end = running ? context.clock.now() : last!.createdAt;
  const seconds = Math.max(
    0,
    Math.round((end.getTime() - build.createdAt.getTime()) / 1000),
  );
  return `${seconds}s`;
}
