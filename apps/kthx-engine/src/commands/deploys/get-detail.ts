import { and, desc, eq, lt, min } from 'drizzle-orm';
import { z } from 'zod';
import type { Blame, FailureReason } from '../../adapters/deploy/contract.ts';
import { attemptEvents, deploys } from '../../db/schema.ts';
import { elapsedSince } from '../../domain/elapsed.ts';
import { targetRowLabel } from '../../domain/target.ts';
import { buildViewOf, sourceViewOf } from '../builds/view.ts';
import { principalLabels } from '../principals.ts';
import { type Command, type CommandContext, failed, ok } from '../types.ts';
import {
  type ChecklistItem,
  type DeployPhase,
  type DeployView,
  type Diagnosis,
  type ExpectedDuration,
  isInFlight,
  type LogLine,
} from '../views.ts';

export const getDeployDetailInput = z.object({
  id: z.union([z.number(), z.string()]),
});
export type GetDeployDetailInput = z.infer<typeof getDeployDetailInput>;

function evidenceOf(debug: unknown): string | null {
  if (debug === null || debug === undefined) return null;
  if (typeof debug === 'string') return debug.trim() === '' ? null : debug;
  const serialised = JSON.stringify(debug);
  if (serialised === undefined || serialised === '{}' || serialised === '[]') {
    return null;
  }
  return serialised;
}

const HISTORY = 100;
const MIN_SAMPLES = 3;

async function expectedDurationOf(
  context: CommandContext,
  subject: { id: number; componentId: string; targetId: string },
): Promise<ExpectedDuration | undefined> {
  const rows = await context.db
    .select({
      startedAt: deploys.createdAt,
      liveAt: min(attemptEvents.createdAt),
    })
    .from(deploys)
    .innerJoin(
      attemptEvents,
      and(
        eq(attemptEvents.deployId, deploys.id),
        eq(attemptEvents.eventType, 'status'),
        eq(attemptEvents.phase, 'LIVE'),
      ),
    )
    .where(
      and(
        eq(deploys.componentId, subject.componentId),
        eq(deploys.targetId, subject.targetId),
        lt(deploys.id, subject.id),
      ),
    )
    .groupBy(deploys.id)
    .orderBy(desc(deploys.id))
    .limit(HISTORY);

  const durations = rows
    .map((row) => new Date(row.liveAt!).getTime() - row.startedAt.getTime())
    .filter((ms) => ms >= 0)
    .sort((a, b) => a - b);
  if (durations.length < MIN_SAMPLES) return undefined;
  const p90Ms = durations[Math.ceil(durations.length * 0.9) - 1]!;
  return { p90Ms, samples: durations.length };
}

export const getDeployDetail: Command<
  GetDeployDetailInput,
  { deploy: DeployView }
> = async (input, context) => {
  const numericId =
    typeof input.id === 'number' ? input.id : Number.parseInt(input.id, 10);

  if (Number.isNaN(numericId)) {
    return failed('NOT_FOUND', `Deploy '${input.id}' not found`);
  }

  const deploy = await context.db.query.deploys.findFirst({
    where: (deploys, { eq }) => eq(deploys.id, numericId),
    with: {
      component: {
        with: {
          app: true,
        },
      },
      target: { with: { vessel: true } },
      build: true,
    },
  });

  if (!deploy) {
    return failed('NOT_FOUND', `Deploy '${numericId}' not found`);
  }

  const previousLiveDeploy = await context.db.query.deploys.findFirst({
    where: (deploys, { eq, and, lt }) =>
      and(
        eq(deploys.componentId, deploy.componentId),
        eq(deploys.targetId, deploy.targetId),
        lt(deploys.id, deploy.id),
        eq(deploys.phase, 'LIVE'),
      ),
    orderBy: (deploys, { desc }) => [desc(deploys.id)],
  });

  const previousReleaseServing = Boolean(
    previousLiveDeploy && deploy.phase !== 'LIVE',
  );

  const previousDeploy = await context.db.query.deploys.findFirst({
    where: (deploys, { eq, and, lt }) =>
      and(
        eq(deploys.componentId, deploy.componentId),
        eq(deploys.targetId, deploy.targetId),
        lt(deploys.id, deploy.id),
      ),
    orderBy: (deploys, { desc }) => [desc(deploys.id)],
  });

  const desired = await context.db.query.componentTargetDesired.findFirst({
    where: (rows, { eq, and }) =>
      and(
        eq(rows.componentId, deploy.componentId),
        eq(rows.targetId, deploy.targetId),
      ),
  });

  let diagnosis: Diagnosis | null = null;
  if (
    (deploy.phase === 'FAILED' || deploy.faultyAt !== null) &&
    deploy.reason
  ) {
    diagnosis = {
      reason: deploy.reason as FailureReason,
      blame: (deploy.blame ?? null) as Blame | null,
      detail: deploy.detail ?? 'Deploy failed',
      evidence: evidenceOf(deploy.debug),
    };
  }

  const resourceEvents = await context.db.query.attemptEvents.findMany({
    where: (events, { eq, and, isNotNull }) =>
      and(eq(events.deployId, deploy.id), isNotNull(events.resource)),
  });

  const resources: ChecklistItem[] = resourceEvents.map((e) => ({
    name: e.resource!,
    status: e.reason
      ? 'failed'
      : e.phase === 'LIVE' || e.phase === 'done'
        ? 'done'
        : 'waiting',
    detail: e.line ?? undefined,
  }));

  if (resources.length === 0) {
    resources.push(
      {
        name: `Deployment/${deploy.component.name}`,
        status:
          deploy.phase === 'LIVE'
            ? 'done'
            : deploy.phase === 'FAILED'
              ? 'failed'
              : 'waiting',
      },
      {
        name: `Service/${deploy.component.name}`,
        status: deploy.phase === 'LIVE' ? 'done' : 'waiting',
      },
    );
  }

  const { view: build } = await buildViewOf(context, deploy.build);
  const source = sourceViewOf(deploy.component.app, deploy.build);
  const expectedDuration = await expectedDurationOf(context, deploy);

  const deployLogEvents = await context.db.query.attemptEvents.findMany({
    where: (events, { eq }) => eq(events.deployId, deploy.id),
    orderBy: (events, { asc }) => [asc(events.id)],
  });
  const deployLogs: LogLine[] = deployLogEvents
    .filter((event) => event.eventType === 'log' && event.line)
    .map((event) => ({
      text: event.line!,
      tone: event.reason ? ('error' as const) : undefined,
    }));
  if (deployLogs.length === 0 && diagnosis?.evidence) {
    deployLogs.push(
      ...diagnosis.evidence.split('\n').map((text) => ({
        text,
        tone: 'error' as const,
      })),
    );
  }

  const superseded =
    deploy.phase === 'LIVE' &&
    desired?.desiredDeployId != null &&
    desired.desiredDeployId !== deploy.id;
  const current = desired?.desiredDeployId === deploy.id;

  let phaseWord = build === null ? 'Releasing' : 'Building';
  if (deploy.phase === 'LIVE') {
    phaseWord = deploy.faultyAt === null ? 'Live' : 'Faulty';
  } else if (deploy.phase === 'FAILED') {
    phaseWord =
      deploy.reason === null && deploy.build.status === 'FAILED'
        ? 'Build failed'
        : 'Deploy failed';
  } else if (deploy.phase === 'APPLYING') phaseWord = 'Applying';
  if (superseded) phaseWord = 'Superseded';

  let headline = `Deployed to ${targetRowLabel(deploy.target)}`;
  if (deploy.phase === 'LIVE') {
    headline =
      deploy.faultyAt === null
        ? `Reconciled on ${targetRowLabel(deploy.target)}`
        : (deploy.detail ?? 'Failed after readiness');
  } else if (deploy.phase === 'FAILED') {
    headline = deploy.detail ?? 'Deploy failed';
  } else {
    headline = `Deploying on ${targetRowLabel(deploy.target)}`;
  }
  if (superseded) {
    headline = `Superseded by Deploy ${desired?.desiredDeployId} on ${targetRowLabel(deploy.target)}`;
  }

  const requestedBy = (await principalLabels(context.db, [deploy.requestedBy]))(
    deploy.requestedBy,
  );

  const view: DeployView = {
    id: deploy.id,
    buildId: deploy.build.id,
    componentId: deploy.component.id,
    targetId: deploy.target.id,
    appId: deploy.component.app.id,
    app: deploy.component.app.name,
    component: deploy.component.name,
    target: targetRowLabel(deploy.target),
    commit: deploy.build.commit,
    phase: deploy.phase as DeployPhase,
    phaseWord,
    headline,
    superseded,
    url: deploy.url ?? '',
    urlLive: deploy.phase === 'LIVE',
    previousReleaseServing,
    diagnosis,
    drift:
      deploy.driftedAt === null
        ? null
        : {
            since: elapsedSince(deploy.driftedAt, context.clock.now()),
            at: deploy.driftedAt.toISOString(),
            observedDigest: deploy.observedDigest,
            detail: deploy.driftDetail,
          },
    ...(deploy.faultyAt === null
      ? {}
      : { faultyAt: deploy.faultyAt.toISOString() }),
    ...(deploy.cancelRequestedBy === null || !isInFlight(deploy.phase)
      ? {}
      : { cancelRequestedBy: deploy.cancelRequestedBy }),
    resources,
    source,
    build,
    deployLog: deployLogs.length > 0 ? deployLogs : null,
    when: elapsedSince(deploy.createdAt, context.clock.now()),
    at: deploy.createdAt.toISOString(),
    current,
    configVersion: deploy.configVersion,
    artifactDigest: deploy.build.artifactDigest,
    ...(requestedBy === undefined ? {} : { requestedBy }),
    previousDeployId: previousDeploy?.id ?? null,
    rollbackable:
      desired?.desiredDeployId !== deploy.id &&
      desired?.desiredBuildId != null &&
      deploy.buildId < desired.desiredBuildId &&
      deploy.build.artifactDigest !== null,
    ...(expectedDuration === undefined ? {} : { expectedDuration }),
  };

  return ok({ deploy: view });
};
