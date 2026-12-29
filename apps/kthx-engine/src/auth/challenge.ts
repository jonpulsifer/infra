import { and, eq, isNull, lt } from 'drizzle-orm';
import { webauthnChallenges } from '../db/schema.ts';
import type { AuthDeps } from './types.ts';
import { base64urlEncode } from './webauthn.ts';

export const CHALLENGE_TTL_MS = 5 * 60 * 1000;

const CHALLENGE_BYTES = 32;

export type ChallengePurpose =
  | 'enrol'
  | 'sign_in'
  | 'credential_admin'
  | 'add_passkey'
  | 'invite_enrol';

export async function issueChallenge(
  deps: AuthDeps,
  purpose: ChallengePurpose,
  userId: string | null = null,
): Promise<string> {
  const challenge = base64urlEncode(
    crypto.getRandomValues(new Uint8Array(CHALLENGE_BYTES)),
  );
  const now = deps.clock.now();

  await deps.db
    .delete(webauthnChallenges)
    .where(lt(webauthnChallenges.expiresAt, now));

  await deps.db.insert(webauthnChallenges).values({
    challenge,
    purpose,
    userId,
    createdAt: now,
    expiresAt: new Date(now.getTime() + CHALLENGE_TTL_MS),
  });

  return challenge;
}

export async function spendChallenge(
  deps: AuthDeps,
  challenge: string,
  purpose: ChallengePurpose,
  userId: string | null = null,
): Promise<boolean> {
  const spent = await deps.db
    .delete(webauthnChallenges)
    .where(
      and(
        eq(webauthnChallenges.challenge, challenge),
        eq(webauthnChallenges.purpose, purpose),
        userId === null
          ? isNull(webauthnChallenges.userId)
          : eq(webauthnChallenges.userId, userId),
      ),
    )
    .returning();

  const row = spent[0];
  if (row === undefined) return false;
  return row.expiresAt.getTime() > deps.clock.now().getTime();
}
