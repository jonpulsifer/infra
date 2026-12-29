import { equalText } from '@repo/archive/bytes';
import { and, eq, or } from 'drizzle-orm';
import { credentials, enrolments, sessions, users } from '../db/schema.ts';
import { issueChallenge, spendChallenge } from './challenge.ts';
import {
  hashToken,
  type OpenedSession,
  openSession,
  readChallenge,
} from './session.ts';
import { type AuthDeps, type AuthResult, authFailed, authOk } from './types.ts';
import { SUPPORTED_ALGORITHMS, verifyRegistration } from './webauthn.ts';

const OPERATOR_NAME = 'Operator';

export interface EnrolmentDeps extends AuthDeps {
  readonly enrolmentToken: string | null;
}

export interface EnrolmentChallenge {
  readonly challenge: string;
  readonly rpId: string;
  readonly rpName: string;
  readonly userName: string;
  readonly displayName: string;
  readonly algorithms: readonly number[];
  readonly residentKey: 'required';
}

async function checkToken(
  deps: EnrolmentDeps,
  presented: string,
): Promise<{ ok: true; hash: string } | AuthResult<never>> {
  const shipped = deps.enrolmentToken;
  if (shipped === null || shipped === '' || !equalText(shipped, presented)) {
    return authFailed(
      'TOKEN_INVALID',
      'that is not the enrolment token this installation shipped with',
    );
  }

  const hash = await hashToken(presented);
  const [spent] = await deps.db
    .select({ id: enrolments.id })
    .from(enrolments)
    .where(eq(enrolments.tokenHash, hash));

  if (spent !== undefined) {
    return authFailed(
      'TOKEN_SPENT',
      'this installation has already been claimed with that token — to recover, rotate it in the installation Secret and enrol again',
    );
  }

  return { ok: true, hash };
}

export async function beginEnrolment(
  deps: EnrolmentDeps,
  input: { readonly token: string },
): Promise<AuthResult<EnrolmentChallenge>> {
  const token = await checkToken(deps, input.token);
  if (!('hash' in token)) return token;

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
  readonly token: string;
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

  const token = await checkToken(deps, response.token);
  if (!('hash' in token)) return token;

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
    const [existing] = await tx
      .select()
      .from(users)
      .where(
        deps.owner ? eq(users.id, deps.owner.id) : or(eq(users.isOwner, true)),
      )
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
      publicKey: response.publicKey,
      algorithm: response.algorithm,
      signCount: verdict.signCount,
      createdAt: now,
    });

    await tx.insert(enrolments).values({
      tokenHash: token.hash,
      userId: operator.id,
      consumedAt: now,
    });

    return operator;
  });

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
