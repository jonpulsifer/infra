import { and, desc, eq } from 'drizzle-orm';
import { builds, deploys } from '../../db/schema.ts';
import type { CommandContext } from '../types.ts';
import type { Revision } from '../views.ts';

export async function revisionsOf(
  context: CommandContext,
  subject: { componentId: string; targetId: string },
  desiredBuildId: number | null,
): Promise<Revision[]> {
  const scope = and(
    eq(deploys.componentId, subject.componentId),
    eq(deploys.targetId, subject.targetId),
  );
  const recent = (onlyLive: boolean) =>
    context.db
      .select({
        id: deploys.id,
        buildId: deploys.buildId,
        phase: deploys.phase,
        commit: builds.commit,
        message: builds.commitMessage,
        artifactDigest: builds.artifactDigest,
        configVersion: deploys.configVersion,
        createdAt: deploys.createdAt,
        url: deploys.url,
        observedDigest: deploys.observedDigest,
        faultyAt: deploys.faultyAt,
        driftedAt: deploys.driftedAt,
        orphanedAt: deploys.orphanedAt,
      })
      .from(deploys)
      .innerJoin(builds, eq(builds.id, deploys.buildId))
      .where(onlyLive ? and(scope, eq(deploys.phase, 'LIVE')) : scope)
      .orderBy(desc(deploys.id))
      .limit(onlyLive ? 2 : 25);
  const rows = await recent(false);
  if (rows.filter((r) => r.phase === 'LIVE').length < 2 && rows.length === 25) {
    const oldest = rows.at(-1)!.id;
    rows.push(...(await recent(true)).filter((r) => r.id < oldest));
  }
  const seen = new Set<number>();
  return rows.map(({ createdAt, faultyAt, driftedAt, orphanedAt, ...row }) => {
    const restorable = row.phase === 'LIVE' && faultyAt === null;
    const rollbackable =
      restorable &&
      !seen.has(row.buildId) &&
      desiredBuildId !== null &&
      row.buildId < desiredBuildId &&
      row.artifactDigest !== null &&
      orphanedAt === null;
    if (restorable) seen.add(row.buildId);
    return {
      ...row,
      at: createdAt.toISOString(),
      faulty: faultyAt !== null,
      drifted: driftedAt !== null,
      orphaned: orphanedAt !== null,
      rollbackable,
    };
  });
}
