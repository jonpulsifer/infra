import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { builds, components } from '../../db/schema.ts';
import { type Command, failed, ok } from '../types.ts';

export const adoptBuildInput = z
  .object({
    componentId: z.uuid(),
    fromBuildId: z.number().int().positive(),
  })
  .strict();

export type AdoptBuildInput = z.infer<typeof adoptBuildInput>;

export interface AdoptBuildResult {
  readonly buildId: number;
  readonly artifactDigest: string;
}

export const adoptBuild: Command<AdoptBuildInput, AdoptBuildResult> = async (
  input,
  context,
) => {
  const [component] = await context.db
    .select()
    .from(components)
    .where(eq(components.id, input.componentId));
  if (component === undefined) {
    return failed(
      'NOT_FOUND',
      `there is no Component with id ${input.componentId}`,
    );
  }

  const source = await context.db.query.builds.findFirst({
    where: (build, { eq: eqOp }) => eqOp(build.id, input.fromBuildId),
    with: { component: true },
  });
  if (source === undefined) {
    return failed(
      'NOT_FOUND',
      `there is no Build with id ${input.fromBuildId}`,
    );
  }

  if (source.component.appId !== component.appId) {
    return failed(
      'INVALID_INPUT',
      `Build ${source.id} belongs to Component ${source.component.id}, which is in a different App than Component ${component.id} — an artifact can only be adopted within one App`,
      [{ path: 'fromBuildId', message: 'a Build of another App' }],
    );
  }

  if (source.status !== 'SUCCEEDED' || source.artifactDigest === null) {
    return failed(
      'NOT_DEPLOYABLE',
      `Build ${source.id} has no artifact — it is ${source.status.toLowerCase()}`,
    );
  }

  const artifactDigest = source.artifactDigest;

  const [row] = await context.db
    .insert(builds)
    .values({
      componentId: component.id,
      commit: source.commit,
      commitMessage: source.commitMessage,
      commitAuthor: source.commitAuthor,
      commitAuthoredAt: source.commitAuthoredAt,
      targetShape: source.targetShape,
      artifactType: source.artifactType,
      artifactDigest,
      artifactRefs: source.artifactRefs,
      bundleDigest: source.bundleDigest,
      bundleLocation: source.bundleLocation,
      bundleSubpath: source.bundleSubpath,
      status: 'SUCCEEDED',
      verifiedBuildLevel: source.verifiedBuildLevel,
      signature: source.signature,
      provenance: source.provenance,
      runner: source.runner,
      createdAt: context.clock.now(),
    })
    .onConflictDoNothing()
    .returning();

  if (row !== undefined) return ok({ buildId: row.id, artifactDigest });

  const [existing] = await context.db
    .select()
    .from(builds)
    .where(
      and(
        eq(builds.componentId, component.id),
        eq(builds.commit, source.commit),
        eq(builds.targetShape, source.targetShape),
      ),
    );
  if (existing === undefined) {
    return failed(
      'NOT_FOUND',
      'the adopted Build could not be read back after writing it',
    );
  }
  if (existing.artifactDigest !== artifactDigest) {
    return failed(
      'INVALID_INPUT',
      `${component.name} already has Build ${existing.id} for commit ${source.commit} as ${source.targetShape}, carrying a different artifact — not a contradiction, but a row a Deploy may name, so it is not retargeted`,
      [{ path: 'componentId', message: 'already has a Build for that commit' }],
    );
  }
  return ok({ buildId: existing.id, artifactDigest });
};
