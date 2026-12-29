import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { credentials, sessions, users } from '../db/schema.ts';
import { issueChallenge, spendChallenge } from './challenge.ts';
import {
  isClaimed,
  type OpenedSession,
  openSession,
  readChallenge,
} from './session.ts';
import { type AuthDeps, type AuthResult, authFailed, authOk } from './types.ts';
import { SUPPORTED_ALGORITHMS, verifyRegistration } from './webauthn.ts';

const OPERATOR_NAME = 'Operator';
const ALREADY_CLAIMED_MESSAGE =
  'this installation has already been claimed — reset owner access from the cluster to claim again';

export type EnrolmentDeps = AuthDeps;

export interface EnrolmentChallenge {
  readonly challenge: string;
  readonly rpId: string;
  readonly rpName: string;
  readonly userName: string;
  readonly displayName: string;
  readonly algorithms: readonly number[];
  readonly residentKey: 'required';
}

export async function beginEnrolment(
  deps: EnrolmentDeps,
): Promise<AuthResult<EnrolmentChallenge>> {
  if (await isClaimed(deps)) {
    return authFailed('ALREADY_CLAIMED', ALREADY_CLAIMED_MESSAGE);
  }

  let displayName = OPERATOR_NAME;
  if (deps.owner) {
    const [user] = await deps.db
      .select({ displayName: users.displayName })
      .from(users)
      .where(eq(users.id, deps.owner.id));
    displayName = user?.displayName ?? deps.owner.login;
  }
  return authOk({
    challenge: await issueChallenge(deps, 'enrol'),
    rpId: deps.relyingParty.id,
    rpName: deps.relyingParty.name,
    userName: deps.owner?.login ?? OPERATOR_NAME,
    displayName,
    algorithms: SUPPORTED_ALGORITHMS,
    residentKey: 'required',
  });
}

export interface EnrolmentResponse {
  readonly credentialId: string;
  readonly publicKey: string;
  readonly algorithm: number;
  readonly authenticatorData: string;
  readonly clientDataJSON: string;
}

export async function completeEnrolment(
  deps: EnrolmentDeps,
  response: EnrolmentResponse,
): Promise<AuthResult<OpenedSession>> {
  const challenge = readChallenge(response.clientDataJSON);
  if (challenge === null || !(await spendChallenge(deps, challenge, 'enrol'))) {
    return authFailed(
      'CHALLENGE_UNKNOWN',
      'that enrolment was not one this installation had open — try again',
    );
  }

  const verdict = await verifyRegistration({
    authenticatorData: response.authenticatorData,
    clientDataJSON: response.clientDataJSON,
    expected: {
      challenge,
      origin: deps.relyingParty.origin,
      rpId: deps.relyingParty.id,
    },
  });

  if (!verdict.ok) {
    return authFailed(
      'CEREMONY_REFUSED',
      'that passkey was not enrolled against this installation',
      verdict.rejection,
    );
  }

  if (
    !SUPPORTED_ALGORITHMS.includes(
      response.algorithm as (typeof SUPPORTED_ALGORITHMS)[number],
    )
  ) {
    return authFailed(
      'CEREMONY_REFUSED',
      'that passkey uses an algorithm this installation cannot verify',
      'UNSUPPORTED_ALGORITHM',
    );
  }

  const now = deps.clock.now();

  const user = await deps.db.transaction(async (tx) => {
    await tx.execute(
      sql`lock table ${credentials} in share row exclusive mode`,
    );
    const [claimed] = await tx
      .select({ id: credentials.id })
      .from(credentials)
      .innerJoin(users, eq(credentials.userId, users.id))
      .where(
        and(
          eq(users.isOwner, true),
          eq(credentials.rpId, deps.relyingParty.id),
        ),
      )
      .limit(1);
    if (claimed !== undefined) return null;

    const [existing] = await tx
      .select()
      .from(users)
      .where(deps.owner ? eq(users.id, deps.owner.id) : eq(users.isOwner, true))
      .limit(1);
    if (deps.owner && existing === undefined) {
      throw new Error('the bound installation owner is missing');
    }
    if (existing !== undefined) {
      await tx
        .delete(sessions)
        .where(
          and(eq(sessions.userId, existing.id), eq(sessions.kind, 'browser')),
        );
      await tx.delete(credentials).where(eq(credentials.userId, existing.id));
    }
    const operator =
      existing ??
      (
        await tx
          .insert(users)
          .values({
            displayName: OPERATOR_NAME,
            role: 'admin',
            isOwner: true,
            createdAt: now,
          })
          .returning()
      )[0]!;

    await tx.insert(credentials).values({
      userId: operator.id,
      credentialId: response.credentialId,
      rpId: deps.relyingParty.id,
      publicKey: response.publicKey,
      algorithm: response.algorithm,
      signCount: verdict.signCount,
      createdAt: now,
    });

    return operator;
  });

  if (user === null) {
    return authFailed('ALREADY_CLAIMED', ALREADY_CLAIMED_MESSAGE);
  }

  return authOk(
    await openSession(deps, {
      id: user.id,
      displayName: user.displayName,
      personId: user.personId,
      login: user.login ?? user.ownerLogin,
      personLogin: user.ownerLogin ?? user.login,
      userRole: 'admin',
      isOwner: true,
    }),
  );
}

export async function resetOwnerAccess(deps: { db: Database }): Promise<{
  readonly credentialsRemoved: number;
  readonly sessionsRemoved: number;
}> {
  return deps.db.transaction(async (tx) => {
    const owners = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.isOwner, true));
    if (owners.length === 0) {
      return { credentialsRemoved: 0, sessionsRemoved: 0 };
    }
    const ownerIds = owners.map((row) => row.id);
    const removedCreds = await tx
      .delete(credentials)
      .where(inArray(credentials.userId, ownerIds))
      .returning({ id: credentials.id });
    const removedSessions = await tx
      .delete(sessions)
      .where(
        and(inArray(sessions.userId, ownerIds), eq(sessions.kind, 'browser')),
      )
      .returning({ id: sessions.id });
    return {
      credentialsRemoved: removedCreds.length,
      sessionsRemoved: removedSessions.length,
    };
  });
}
