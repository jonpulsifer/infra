import { desc, isNotNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { builds } from '../../db/schema.ts';
import { isFetchableBundleLocation } from '../../storage/archives.ts';
import { type Command, ok } from '../types.ts';

export const SOURCE_PAGE = 50;

export const listSourcesInput = z
  .object({
    limit: z.number().int().positive().max(SOURCE_PAGE).optional(),
  })
  .strict();

export type ListSourcesInput = z.infer<typeof listSourcesInput>;

export type SourceRetention = 'durable' | 'ephemeral';

export interface SourceView {
  readonly digest: string;
  readonly origin: 'repo' | 'upload';
  readonly repository: string | null;
  readonly commit: string | null;
  readonly commitMessage: string | null;
  readonly commitAuthor: string | null;
  readonly commitAuthoredAt: string | null;
  readonly location: string | null;
  readonly fetchable: boolean;
  readonly retention: SourceRetention;
  readonly appId: string;
  readonly app: string;
  readonly component: string;
  readonly builds: number;
  readonly latestBuildId: number;
  readonly supplied: boolean;
  readonly at: string;
}

export interface ListSourcesResult {
  readonly sources: readonly SourceView[];
  readonly limit: number;
}

export const listSources: Command<ListSourcesInput, ListSourcesResult> = async (
  input,
  context,
) => {
  const limit = input.limit ?? SOURCE_PAGE;

  const grouped = await context.db
    .select({
      digest: builds.bundleDigest,
      latestBuildId: sql<number>`max(${builds.id})::int`,
      builds: sql<number>`count(*)::int`,
    })
    .from(builds)
    .where(isNotNull(builds.bundleDigest))
    .groupBy(builds.bundleDigest)
    .orderBy(desc(sql`max(${builds.id})`))
    .limit(limit);

  if (grouped.length === 0) return ok({ sources: [], limit });

  const rows = await context.db.query.builds.findMany({
    where: (build, { inArray }) =>
      inArray(
        build.id,
        grouped.map((one) => one.latestBuildId),
      ),
    with: { component: { with: { app: true } } },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));

  return ok({
    limit,
    sources: grouped.flatMap((group) => {
      const row = byId.get(group.latestBuildId);
      if (row === undefined) return [];
      const app = row.component.app;
      const isRepo = app.sourceKind === 'repo';
      return [
        {
          digest: group.digest ?? '',
          origin: isRepo ? ('repo' as const) : ('upload' as const),
          repository: app.sourceRepoUrl,
          commit: isRepo ? row.commit : null,
          commitMessage: isRepo ? row.commitMessage : null,
          commitAuthor: isRepo ? row.commitAuthor : null,
          commitAuthoredAt: isRepo
            ? (row.commitAuthoredAt?.toISOString() ?? null)
            : null,
          location: row.bundleLocation,
          fetchable: isFetchableBundleLocation(row.bundleLocation),
          retention: isRepo ? ('ephemeral' as const) : ('durable' as const),
          appId: app.id,
          app: app.name,
          component: row.component.name,
          builds: group.builds,
          latestBuildId: group.latestBuildId,
          supplied: row.status === 'SUCCEEDED' && row.runner === null,
          at: row.createdAt.toISOString(),
        },
      ];
    }),
  });
};
