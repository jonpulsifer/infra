import { and, eq, isNull, lt, or } from 'drizzle-orm';
import { z } from 'zod';
import { targetAdapterSchema } from '../../config/manifest.schema.ts';
import {
  type apps,
  builds,
  components,
  componentTargetDesired,
  repositories,
  targets,
  vessels,
} from '../../db/schema.ts';
import { artifactTypeFor, placementTargetOf } from '../../domain/placement.ts';
import { repositoryRefOf } from '../../domain/repository.ts';
import type { CommitHeadline } from '../../domain/source-bundle.ts';
import {
  isEphemeralBundleLocation,
  isFetchableBundleLocation,
} from '../../storage/archives.ts';
import { DISPATCH_LEASE_TIMEOUT_MS } from '../builds/dispatch.ts';
import { createDeploy } from '../deploys/create.ts';
import {
  type Command,
  type CommandContext,
  type CommandResult,
  failed,
  ok,
} from '../types.ts';

export const deployAppInput = z
  .object({
    name: z.string().trim().min(1),
    rebuild: z.boolean().optional(),
    commit: z.string().trim().min(1).optional(),
    component: z.string().trim().min(1).optional(),
    buildId: z.number().int().positive().optional(),
    target: z.string().trim().min(1).optional(),
  })
  .strict();

export type DeployAppInput = z.infer<typeof deployAppInput>;

export const deployAppRequestInput = deployAppInput.omit({ commit: true });

export interface DeployAppResult {
  readonly deployId: number | null;
  readonly buildId: number;
  readonly phase: 'PENDING' | 'BUILDING' | 'UNCHANGED';
}

interface RerunSource {
  readonly commit: string;
  readonly bundleDigest: string | null;
  readonly bundleLocation: string | null;
  readonly headline: CommitHeadline | null;
}

async function sourceForRerun(
  app: Pick<
    typeof apps.$inferSelect,
    'name' | 'sourceKind' | 'sourceArchiveDigest' | 'repositoryId'
  >,
  componentName: string,
  previous: Pick<
    typeof builds.$inferSelect,
    | 'commit'
    | 'bundleDigest'
    | 'bundleLocation'
    | 'commitMessage'
    | 'commitAuthor'
    | 'commitAuthoredAt'
  > | null,
  requested: string | null,
  context: Pick<CommandContext, 'db' | 'adapters' | 'clock'>,
): Promise<CommandResult<RerunSource>> {
  const baseCommit = (previous?.commit ?? 'HEAD').split('#')[0] || 'HEAD';
  const inheritedDigest =
    previous?.bundleDigest ?? app.sourceArchiveDigest ?? null;
  const inherited = previous?.bundleLocation ?? null;

  const [repository] =
    app.sourceKind === 'repo' && app.repositoryId !== null
      ? await context.db
          .select()
          .from(repositories)
          .where(eq(repositories.id, app.repositoryId))
          .limit(1)
      : [];
  const wanted =
    requested ??
    (repository?.access === 'active'
      ? (repository.authoritativeCommit ?? baseCommit)
      : baseCommit);

  if (
    wanted === baseCommit &&
    inherited !== null &&
    isFetchableBundleLocation(inherited) &&
    !isEphemeralBundleLocation(inherited)
  ) {
    return ok({
      commit: baseCommit,
      bundleDigest: inheritedDigest,
      bundleLocation: inherited,
      headline:
        previous === null
          ? null
          : {
              message: previous.commitMessage,
              author: previous.commitAuthor,
              authoredAt: previous.commitAuthoredAt,
            },
    });
  }

  if (app.sourceKind !== 'repo') {
    return failed(
      'NOT_BUILDABLE',
      inherited === null
        ? `${app.name} is deployed from an uploaded archive and '${componentName}' has no bundle of its own, so there is nothing to build for it — upload an archive for this Component, or adopt the artifact a sibling Component already built`
        : `${app.name}'s uploaded archive was staged at ${inherited}, which no build route can fetch, and an archive cannot be staged again from anything kthx holds — upload it again to stage it in the depot`,
    );
  }

  const was =
    wanted !== baseCommit
      ? `staged at ${baseCommit}, which ${wanted} has moved past`
      : inherited === null
        ? 'never staged for this Component'
        : `staged at ${inherited}, which no build route can fetch`;

  const stager = context.adapters.source?.() ?? null;
  if (stager === null) {
    return failed(
      'NOT_BUILDABLE',
      `${app.name}'s bundle was ${was}, and this installation configures no source depot to stage a fresh one into`,
    );
  }

  if (repository === undefined) {
    return failed(
      'NOT_BUILDABLE',
      `${app.name}'s bundle was ${was}, and ${app.name} has no connected repository to stage a fresh one from — connect its repository to make it buildable`,
    );
  }
  if (repository.access !== 'active') {
    return failed(
      'NOT_BUILDABLE',
      `${app.name}'s bundle was ${was}, and ${repository.fullName} is ${repository.access}, so no fresh bundle can be staged: ${repository.frozenReason ?? 'access to it was lost'}`,
    );
  }

  const commit = wanted === 'HEAD' ? repository.authoritativeCommit : wanted;
  if (commit === null) {
    return failed(
      'NOT_BUILDABLE',
      `${app.name}'s bundle was ${was}, and ${repository.fullName} has no authoritative commit ready to stage a fresh one from`,
    );
  }

  try {
    const staged = await stager.stageRepository({
      ref: repositoryRefOf(repository),
      repository: repository.fullName,
      commit,
      stagedAt: context.clock.now(),
    });
    return ok({
      commit,
      bundleDigest: staged.digest,
      bundleLocation: staged.location,
      headline: staged.commit ?? null,
    });
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    return failed(
      'NOT_BUILDABLE',
      `could not stage ${repository.fullName} at ${commit} to replace ${app.name}'s unfetchable bundle: ${detail}`,
    );
  }
}

export const deployApp: Command<DeployAppInput, DeployAppResult> = async (
  input,
  context,
) => {
  const isUuid = z.uuid().safeParse(input.name).success;
  const matches = await context.db.query.apps.findMany({
    where: (appsTable, { eq: eqOp, or: orOp }) =>
      isUuid
        ? orOp(eqOp(appsTable.name, input.name), eqOp(appsTable.id, input.name))
        : eqOp(appsTable.name, input.name),
    with: {
      components: {
        orderBy: (componentsTable, { asc }) => [asc(componentsTable.createdAt)],
        with: {
          builds: {
            orderBy: (buildsTable, { desc }) => [
              desc(buildsTable.createdAt),
              desc(buildsTable.id),
            ],
            limit: 1,
          },
        },
      },
    },
  });

  if (matches.length === 0) {
    return failed('NOT_FOUND', `App '${input.name}' not found`);
  }

  if (matches.length > 1) {
    return failed(
      'INVALID_INPUT',
      `${matches.length} Apps answer to '${input.name}', so this would deploy an arbitrary one — deploy by id: ${matches
        .map((candidate) => candidate.id)
        .join(', ')}`,
      [{ path: 'name', message: 'names more than one App' }],
    );
  }

  const app = matches[0]!;

  const primaryComponent = app.components[0];
  if (!primaryComponent) {
    return failed('NOT_FOUND', `App '${app.name}' has no components to deploy`);
  }

  let component = primaryComponent;
  if (input.component === undefined && app.components.length > 1) {
    return failed(
      'INVALID_INPUT',
      `App '${app.name}' has ${app.components.length} Components, so this would deploy an arbitrary one — name one: ${app.components
        .map((candidate) => candidate.name)
        .join(', ')}`,
      [{ path: 'component', message: 'names no Component of several' }],
    );
  }
  if (input.component !== undefined) {
    const named = app.components.find(
      (candidate) =>
        candidate.id === input.component || candidate.name === input.component,
    );
    if (!named) {
      const names = app.components
        .map((candidate) => candidate.name)
        .join(', ');
      return failed(
        'NOT_FOUND',
        `App '${app.name}' has no Component '${input.component}' — it has: ${names}`,
      );
    }
    component = named;
  }

  const placedTargetId = component.placedTargetId ?? undefined;

  let targetId = placedTargetId;
  if (input.target !== undefined) {
    const [vessel, surface] = input.target.split('/');
    const adapter = targetAdapterSchema.safeParse(surface);
    const identifies = z.uuid().safeParse(input.target).success
      ? eq(targets.id, input.target)
      : vessel !== undefined && adapter.success
        ? and(eq(vessels.name, vessel), eq(targets.adapter, adapter.data))
        : null;
    const [named] =
      identifies === null
        ? []
        : await context.db
            .select({ id: targets.id })
            .from(targets)
            .innerJoin(vessels, eq(targets.vesselId, vessels.id))
            .where(identifies);
    if (named === undefined) {
      return failed('NOT_FOUND', `there is no Target '${input.target}'`);
    }
    if (placedTargetId !== undefined && placedTargetId !== named.id) {
      return failed(
        'INVALID_INPUT',
        `Component '${component.name}' is placed elsewhere — deploy without ` +
          'naming a Target, or move it first',
        [{ path: 'target', message: 'disagrees with the existing placement' }],
      );
    }
    targetId = named.id;
  }

  if (!targetId) {
    return failed(
      'NOT_FOUND',
      `Component '${component.name}' has no target placement — name one: ` +
        'a first deploy is what writes it',
    );
  }

  if (input.buildId !== undefined) {
    if (input.rebuild || input.commit !== undefined) {
      return failed(
        'INVALID_INPUT',
        'a named Build is deployed as it is, so it cannot also be rebuilt or be of another commit',
        [{ path: 'buildId', message: 'conflicts with rebuild or commit' }],
      );
    }
    const named = await createDeploy(
      { componentId: component.id, targetId, buildId: input.buildId },
      context,
    );
    if (!named.ok) return named;
    return ok({
      deployId: named.value.deployId,
      buildId: input.buildId,
      phase: 'PENDING' as const,
    });
  }

  const latestBuild = component.builds[0];

  const builtCommit =
    latestBuild === undefined
      ? null
      : (latestBuild.commit.split('#')[0] ?? latestBuild.commit);
  const isRequestedCommit =
    input.commit === undefined || builtCommit === input.commit;

  if (
    !input.rebuild &&
    isRequestedCommit &&
    latestBuild &&
    latestBuild.status === 'SUCCEEDED' &&
    latestBuild.artifactDigest !== null
  ) {
    if (input.commit !== undefined) {
      const [desired] = await context.db
        .select({
          desiredBuildId: componentTargetDesired.desiredBuildId,
          desiredDeployId: componentTargetDesired.desiredDeployId,
        })
        .from(componentTargetDesired)
        .where(
          and(
            eq(componentTargetDesired.componentId, component.id),
            eq(componentTargetDesired.targetId, targetId),
          ),
        )
        .limit(1);
      if (desired?.desiredBuildId === latestBuild.id) {
        return ok({
          deployId: desired.desiredDeployId,
          buildId: latestBuild.id,
          phase: 'UNCHANGED' as const,
        });
      }
    }

    const deployAttempt = await createDeploy(
      {
        componentId: component.id,
        targetId,
        buildId: latestBuild.id,
      },
      context,
    );

    if (!deployAttempt.ok) return deployAttempt;

    return ok({
      deployId: deployAttempt.value.deployId,
      buildId: latestBuild.id,
      phase: 'PENDING' as const,
    });
  }

  const now = context.clock.now();
  const leaseCutoff = new Date(now.getTime() - DISPATCH_LEASE_TIMEOUT_MS);
  let buildToRun = latestBuild;

  const inFlight =
    buildToRun !== undefined &&
    (buildToRun.status === 'PENDING' ||
      (buildToRun.status === 'RUNNING' &&
        buildToRun.leasedAt !== null &&
        buildToRun.leasedAt >= leaseCutoff));

  if (input.commit !== undefined && isRequestedCommit && inFlight) {
    return ok({
      deployId: null,
      buildId: buildToRun!.id,
      phase: 'BUILDING' as const,
    });
  }

  if (
    !buildToRun ||
    buildToRun.status === 'FAILED' ||
    buildToRun.status === 'SUCCEEDED' ||
    !isRequestedCommit
  ) {
    const placedOn = targetId;
    const target = await context.db.query.targets.findFirst({
      where: (targetsTable, { eq: eqOp }) => eqOp(targetsTable.id, placedOn),
      with: { vessel: true },
    });
    if (target === undefined) {
      return failed('NOT_FOUND', `there is no Target with id ${targetId}`);
    }
    const shape = artifactTypeFor(
      component.kind,
      placementTargetOf(target, {
        artifactTypes:
          context.adapters.deploy(target.adapter)?.artifactTypes ?? null,
        manifest: context.manifest,
      }),
    );

    const rerun = await sourceForRerun(
      app,
      component.name,
      buildToRun ?? null,
      input.commit ?? null,
      context,
    );
    if (!rerun.ok) return rerun;

    const commitRef = `${rerun.value.commit}#${now.getTime()}`;

    const [newBuild] = await context.db
      .insert(builds)
      .values({
        componentId: component.id,
        commit: commitRef,
        targetShape: shape,
        artifactType: shape,
        bundleDigest: rerun.value.bundleDigest,
        bundleLocation: rerun.value.bundleLocation,
        commitMessage: rerun.value.headline?.message ?? null,
        commitAuthor: rerun.value.headline?.author ?? null,
        commitAuthoredAt: rerun.value.headline?.authoredAt ?? null,
        bundleSubpath:
          app.sourceKind === 'repo'
            ? (app.sourceRepoSubpath ?? '.')
            : (buildToRun?.bundleSubpath ?? '.'),
        status: 'PENDING',
        createdAt: now,
        deployOnSuccess: input.commit !== undefined || !input.rebuild,
      })
      .returning();

    buildToRun = newBuild;
  } else {
    const rearmed = await context.db
      .update(builds)
      .set({
        status: 'PENDING',
        runner: null,
        logFidelity: null,
        dispatchId: null,
        leasedAt: null,
        dispatchAttempts: 0,
        nextDispatchAt: null,
        ...(input.rebuild ? {} : { deployOnSuccess: true }),
      })
      .where(
        and(
          eq(builds.id, buildToRun.id),
          or(
            eq(builds.status, 'PENDING'),
            and(
              eq(builds.status, 'RUNNING'),
              or(isNull(builds.leasedAt), lt(builds.leasedAt, leaseCutoff)),
            ),
          ),
        ),
      )
      .returning({ id: builds.id });

    if (rearmed.length === 0) {
      return failed(
        'NOT_BUILDABLE',
        `Build ${buildToRun.id} for '${component.name}' is already running — ` +
          'wait for it to finish, or for its lease to expire, before starting ' +
          'another',
      );
    }
  }

  await context.db
    .insert(componentTargetDesired)
    .values({
      componentId: component.id,
      targetId,
      updatedAt: now,
    })
    .onConflictDoNothing();

  await context.db
    .update(components)
    .set({ placedTargetId: targetId })
    .where(
      and(eq(components.id, component.id), isNull(components.placedTargetId)),
    );

  return ok({
    deployId: null,
    buildId: buildToRun!.id,
    phase: 'BUILDING' as const,
  });
};
