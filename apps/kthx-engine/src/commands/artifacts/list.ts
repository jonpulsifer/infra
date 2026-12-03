import { count, desc, inArray, isNotNull } from 'drizzle-orm';
import { z } from 'zod';
import { deploys } from '../../db/schema.ts';
import { type Command, ok } from '../types.ts';

export const ARTIFACT_PAGE = 50;

export const listArtifactsInput = z
  .object({
    limit: z.number().int().positive().max(ARTIFACT_PAGE).optional(),
  })
  .strict();

export type ListArtifactsInput = z.infer<typeof listArtifactsInput>;

export interface ArtifactView {
  readonly digest: string;
  readonly type: string;
  readonly refs: readonly string[];
  readonly app: string;
  readonly component: string;
  readonly buildId: number;
  readonly sourceDigest: string | null;
  readonly commit: string;
  readonly provenanceLevel: number | null;
  readonly signed: boolean;
  readonly supplied: boolean;
  readonly deploys: number;
  readonly at: string;
}

export interface ListArtifactsResult {
  readonly artifacts: readonly ArtifactView[];
  readonly limit: number;
}

export const listArtifacts: Command<
  ListArtifactsInput,
  ListArtifactsResult
> = async (input, context) => {
  const limit = input.limit ?? ARTIFACT_PAGE;
  const rows = await context.db.query.builds.findMany({
    where: (build) => isNotNull(build.artifactDigest),
    orderBy: (build, { desc: newestFirst }) => [newestFirst(build.id)],
    limit,
    with: { component: { with: { app: true } } },
  });

  if (rows.length === 0) return ok({ artifacts: [], limit });

  const placements = await context.db
    .select({ buildId: deploys.buildId, placements: count() })
    .from(deploys)
    .where(
      inArray(
        deploys.buildId,
        rows.map((row) => row.id),
      ),
    )
    .groupBy(deploys.buildId)
    .orderBy(desc(deploys.buildId));
  const placedBy = new Map(
    placements.map((one) => [one.buildId, one.placements]),
  );

  return ok({
    limit,
    artifacts: rows.map((row) => ({
      digest: row.artifactDigest ?? '',
      type: row.artifactType,
      refs: row.artifactRefs ?? [],
      app: row.component.app.name,
      component: row.component.name,
      buildId: row.id,
      sourceDigest: row.bundleDigest,
      commit: row.commit,
      provenanceLevel: row.verifiedBuildLevel,
      signed: row.signature !== null,
      supplied: row.status === 'SUCCEEDED' && row.runner === null,
      deploys: placedBy.get(row.id) ?? 0,
      at: row.createdAt.toISOString(),
    })),
  });
};
