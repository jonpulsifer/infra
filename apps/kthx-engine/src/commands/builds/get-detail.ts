import { z } from 'zod';
import { elapsedSince } from '../../domain/elapsed.ts';
import { targetRowLabel } from '../../domain/target.ts';
import { type Command, failed, ok } from '../types.ts';
import type { DeployPhase, DeployView } from '../views.ts';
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
      },
    },
  });

  if (!build) {
    return failed('NOT_FOUND', `Build '${numericId}' not found`);
  }

  const { view: buildView } = await buildViewOf(context, build);
  const target = build.component.placedTarget;

  const previousLive = target
    ? await context.db.query.deploys.findFirst({
        where: (deploys, { eq, and }) =>
          and(
            eq(deploys.componentId, build.componentId),
            eq(deploys.targetId, target.id),
            eq(deploys.phase, 'LIVE'),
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
    phase: PHASE[build.status],
    phaseWord: buildView === null ? 'Extracted' : PHASE_WORD[build.status],
    headline: headlineFor(
      build.status,
      buildView?.runner ?? null,
      target === null ? null : targetRowLabel(target),
    ),
    url: '',
    urlLive: false,
    previousReleaseServing: previousLive !== null,
    diagnosis: null,
    drift: null,
    resources: [],
    source: sourceViewOf(build.component.app, build),
    build: buildView,
    deployLog: null,
    when: elapsedSince(build.createdAt, context.clock.now()),
    at: build.createdAt.toISOString(),
    current: false,
    configVersion: null,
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
