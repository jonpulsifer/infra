import { z } from 'zod';
import { elapsedSince } from '../../domain/elapsed.ts';
import { targetRowLabel } from '../../domain/target.ts';
import { type Command, failed, ok } from '../types.ts';
import {
  type DeployPhase,
  type DeployView,
  deployPhaseWord,
  isInFlight,
} from '../views.ts';
import { buildEvidence } from './evidence.ts';
import { buildViewOf, sourceViewOf } from './view.ts';

export const getBuildDetailInput = z.object({
  id: z.union([z.number(), z.string()]),
});
export type GetBuildDetailInput = z.infer<typeof getBuildDetailInput>;

export interface GetBuildDetailResult {
  readonly attempt: DeployView;
  readonly deployId: number | null;
}

export const getBuildDetail: Command<
  GetBuildDetailInput,
  GetBuildDetailResult
> = async (input, context) => {
  const numericId =
    typeof input.id === 'number' ? input.id : Number.parseInt(input.id, 10);

  if (Number.isNaN(numericId)) {
    return failed('NOT_FOUND', `Build '${input.id}' not found`);
  }

  const build = await context.db.query.builds.findFirst({
    where: (builds, { eq }) => eq(builds.id, numericId),
    with: {
      component: {
        with: {
          app: true,
          placedTarget: { with: { vessel: true } },
        },
      },
      deploys: {
        orderBy: (deploys, { desc }) => [desc(deploys.id)],
        limit: 1,
        with: { target: { with: { vessel: true } } },
      },
    },
  });

  if (!build) {
    return failed('NOT_FOUND', `Build '${numericId}' not found`);
  }

  const { view: buildView } = await buildViewOf(context, build);
  const placed = build.deploys[0];
  const target = placed?.target ?? build.component.placedTarget;
  const label = target == null ? null : targetRowLabel(target);

  const desired = placed
    ? await context.db.query.componentTargetDesired.findFirst({
        where: (rows, { eq, and }) =>
          and(
            eq(rows.componentId, build.componentId),
            eq(rows.targetId, placed.targetId),
          ),
      })
    : null;

  const current =
    placed !== undefined && desired?.desiredDeployId === placed.id;
  const superseded =
    placed?.phase === 'LIVE' &&
    !current &&
    Boolean(
      await context.db.query.deploys.findFirst({
        columns: { id: true },
        where: (rows, { and, eq, gt }) =>
          and(
            eq(rows.componentId, build.componentId),
            eq(rows.targetId, placed.targetId),
            gt(rows.id, placed.id),
            eq(rows.phase, 'LIVE'),
          ),
      }),
    );

  const previousLive = target
    ? await context.db.query.deploys.findFirst({
        where: (deploys, { eq, and, lt }) =>
          and(
            eq(deploys.componentId, build.componentId),
            eq(deploys.targetId, target.id),
            eq(deploys.phase, 'LIVE'),
            placed === undefined ? undefined : lt(deploys.id, placed.id),
          ),
        orderBy: (deploys, { desc }) => [desc(deploys.id)],
      })
    : null;

  const attempt: DeployView = {
    id: null,
    buildId: build.id,
    componentId: build.component.id,
    targetId: target?.id ?? '',
    appId: build.component.app.id,
    app: build.component.app.name,
    component: build.component.name,
    target: targetRowLabel(target),
    commit: build.commit,
    phase:
      placed === undefined
        ? PHASE[build.status]
        : (placed.phase as DeployPhase),
    phaseWord:
      placed === undefined
        ? buildView === null
          ? 'Extracted'
          : PHASE_WORD[build.status]
        : deployPhaseWord(placed.phase as DeployPhase, superseded),
    headline:
      placed === undefined
        ? headlineFor(build.status, buildView?.runner ?? null, label)
        : headlineOfRelease(placed.phase as DeployPhase, superseded, label),
    url: placed?.url ?? '',
    urlLive: placed?.phase === 'LIVE',
    previousReleaseServing:
      previousLive !== null &&
      (placed === undefined || placed.phase !== 'LIVE'),
    diagnosis: null,
    drift: null,
    resources: [],
    source: sourceViewOf(build.component.app, build),
    build: buildView,
    evidence: buildEvidence(build),
    deployLog: null,
    when: elapsedSince(build.createdAt, context.clock.now()),
    at: build.createdAt.toISOString(),
    current,
    superseded,
    moving:
      placed === undefined
        ? build.status === 'PENDING' || build.status === 'RUNNING'
        : isInFlight(placed.phase),
    configVersion: placed?.configVersion ?? null,
    artifactDigest: build.artifactDigest,
    previousDeployId: previousLive?.id ?? null,
    rollbackable: false,
  };

  return ok({ attempt, deployId: build.deploys[0]?.id ?? null });
};

const PHASE = {
  PENDING: 'PENDING',
  RUNNING: 'APPLYING',
  SUCCEEDED: 'WAITING',
  FAILED: 'FAILED',
} as const satisfies Record<string, DeployPhase>;

const PHASE_WORD = {
  PENDING: 'Queued',
  RUNNING: 'Building',
  SUCCEEDED: 'Built',
  FAILED: 'Build failed',
} as const;

function headlineOfRelease(
  phase: DeployPhase,
  superseded: boolean,
  target: string | null,
): string {
  const where = target ?? 'its Target';
  if (superseded) {
    return `Released to ${where} — superseded by a newer Build`;
  }
  switch (phase) {
    case 'LIVE':
      return `Released to ${where} and serving`;
    case 'FAILED':
      return `Built, then its release to ${where} failed`;
    default:
      return `Releasing to ${where}`;
  }
}

function headlineFor(
  status: keyof typeof PHASE,
  runner: string | null,
  target: string | null,
): string {
  const ready =
    target === null
      ? 'this Component has no Target placement yet'
      : `ready to deploy to ${target}`;

  switch (status) {
    case 'PENDING':
      return 'Queued — waiting for a runner to claim it';
    case 'RUNNING':
      return `Building on ${runner ?? 'a runner'}`;
    case 'SUCCEEDED':
      return runner === null
        ? `Uploaded output recorded as-is — ${ready}`
        : `Built — ${ready}`;
    case 'FAILED':
      return 'Build failed — nothing was placed';
  }
}
