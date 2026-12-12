import { eq, sql } from 'drizzle-orm';
import type { Clock } from '../commands/types.ts';
import type { Database } from '../db/client.ts';
import { users } from '../db/schema.ts';

export interface InstallationOwner {
  readonly id: string;
  readonly login: string;
}

export async function bindInstallationOwner(
  deps: { db: Database; clock: Clock },
  login: string,
): Promise<InstallationOwner> {
  return deps.db.transaction(async (tx) => {
    await tx.execute(sql`lock table ${users} in share row exclusive mode`);
    const [existing, second] = await tx.select().from(users).limit(2);
    if (second !== undefined) {
      throw new Error(
        'cannot bind the installation owner: multiple accounts exist',
      );
    }
    if (existing === undefined) {
      const [created] = await tx
        .insert(users)
        .values({
          displayName: login,
          ownerLogin: login,
          createdAt: deps.clock.now(),
        })
        .returning({ id: users.id });
      return { id: created!.id, login };
    }
    if (existing.ownerLogin !== null && existing.ownerLogin !== login) {
      throw new Error(
        'cannot bind the installation owner: a different login is already bound',
      );
    }
    if (existing.ownerLogin === null) {
      await tx
        .update(users)
        .set({ displayName: login, ownerLogin: login })
        .where(eq(users.id, existing.id));
    }
    return { id: existing.id, login };
  });
}
