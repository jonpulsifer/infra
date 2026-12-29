import { eq, or, sql } from 'drizzle-orm';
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
  const normalized = login.trim().toLowerCase();
  return deps.db.transaction(async (tx) => {
    await tx.execute(sql`lock table ${users} in share row exclusive mode`);
    const [existingOwner] = await tx
      .select()
      .from(users)
      .where(or(eq(users.isOwner, true), sql`${users.ownerLogin} is not null`))
      .limit(1);

    if (existingOwner !== undefined) {
      const boundLogin = (
        existingOwner.ownerLogin ?? existingOwner.login
      )?.toLowerCase();
      if (boundLogin !== undefined && boundLogin !== normalized) {
        throw new Error(
          'cannot bind the installation owner: a different login is already bound',
        );
      }
      if (
        !existingOwner.isOwner ||
        existingOwner.role !== 'admin' ||
        existingOwner.ownerLogin !== normalized ||
        existingOwner.login !== normalized
      ) {
        await tx
          .update(users)
          .set({
            isOwner: true,
            role: 'admin',
            ownerLogin: normalized,
            login: normalized,
          })
          .where(eq(users.id, existingOwner.id));
      }
      return { id: existingOwner.id, login: normalized };
    }

    const [single, second] = await tx.select().from(users).limit(2);
    if (single !== undefined && second === undefined) {
      await tx
        .update(users)
        .set({
          displayName: normalized,
          ownerLogin: normalized,
          login: normalized,
          role: 'admin',
          isOwner: true,
        })
        .where(eq(users.id, single.id));
      return { id: single.id, login: normalized };
    }
    if (second !== undefined) {
      throw new Error(
        'cannot bind the installation owner: multiple accounts exist without an owner',
      );
    }

    const [created] = await tx
      .insert(users)
      .values({
        displayName: normalized,
        ownerLogin: normalized,
        login: normalized,
        role: 'admin',
        isOwner: true,
        createdAt: deps.clock.now(),
      })
      .returning({ id: users.id });
    return { id: created!.id, login: normalized };
  });
}
