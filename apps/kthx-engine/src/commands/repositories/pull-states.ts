import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { githubPullStates, repositories } from '../../db/schema.ts';
import { type Command, ok } from '../types.ts';
export const listPullStatesInput = z.object({
  urls: z.array(z.string().max(512)).min(1).max(200),
});
export const listPullStates: Command<
  z.infer<typeof listPullStatesInput>,
  { url: string; state: string; updatedAt: string }[]
> = async ({ urls }, context) => {
  const url = sql<string>`'https://github.com/' || ${repositories.fullName} || '/pull/' || ${githubPullStates.number}::text`;
  const rows = await context.db
    .select({
      url,
      state: githubPullStates.state,
      updatedAt: githubPullStates.updatedAt,
    })
    .from(githubPullStates)
    .innerJoin(repositories, eq(repositories.id, githubPullStates.repositoryId))
    .where(and(eq(repositories.access, 'active'), inArray(url, urls)));
  return ok(rows.map((r) => ({ ...r, updatedAt: r.updatedAt.toISOString() })));
};
