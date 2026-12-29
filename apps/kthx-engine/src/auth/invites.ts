import { base64urlEncode } from '@repo/archive/bytes';
import { and, desc, eq, isNull, or } from 'drizzle-orm';
import type { Principal } from '../commands/types.ts';
import { credentials, memberInvites, sessions, users } from '../db/schema.ts';
import { issueChallenge, spendChallenge } from './challenge.ts';
import type { EnrolmentChallenge } from './enrol.ts';
import {
  hashToken,
  type OpenedSession,
  openSession,
  readChallenge,
} from './session.ts';
import { type AuthDeps, type AuthResult, authFailed, authOk } from './types.ts';
import { SUPPORTED_ALGORITHMS, verifyRegistration } from './webauthn.ts';

export const INVITE_TTL_MS = 24 * 60 * 60 * 1000;

const TOKEN_BYTES = 32;

export interface CreateInviteInput {
  readonly personId: string;
  readonly login: string;
  readonly displayName: string;
  readonly role: 'admin' | 'member';
}

export interface CreatedInvite {
  readonly id: string;
  readonly token: string;
  readonly personId: string;
  readonly login: string;
  readonly displayName: string;
  readonly role: 'admin' | 'member';
  readonly expiresAt: string;
  readonly inviteUrl: string;
}

export interface MemberInviteSummary {
  readonly id: string;
  readonly personId: string;
  readonly login: string;
  readonly displayName: string;
  readonly role: 'admin' | 'member';
  readonly expiresAt: string;
  readonly consumedAt: string | null;
  readonly createdAt: string;
}

export interface HouseholdUserSummary {
  readonly id: string;
  readonly personId: string | null;
  readonly login: string | null;
  readonly displayName: string;
  readonly role: 'admin' | 'member';
  readonly isOwner: boolean;
  readonly disabledAt: string | null;
  readonly createdAt: string;
}

export async function createMemberInvite(
  deps: AuthDeps,
  creator: Principal,
  input: CreateInviteInput,
): Promise<CreatedInvite> {
  const token = base64urlEncode(
    crypto.getRandomValues(new Uint8Array(TOKEN_BYTES)),
  );
  const tokenHash = await hashToken(token);
  const now = deps.clock.now();
  const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);
  const login = input.login.trim().toLowerCase();
  const personId = input.personId.trim().toLowerCase();
  const displayName = input.displayName.trim();

  const [row] = await deps.db
    .insert(memberInvites)
    .values({
      tokenHash,
      personId,
      login,
      displayName,
      role: input.role,
      createdBy: creator.id,
      expiresAt,
      createdAt: now,
    })
    .returning({ id: memberInvites.id });

  return {
    id: row!.id,
    token,
    personId,
    login,
    displayName,
    role: input.role,
    expiresAt: expiresAt.toISOString(),
    inviteUrl: `${deps.relyingParty.origin}/#enrol-invite=${encodeURIComponent(token)}`,
  };
}

export async function listMemberInvites(
  deps: AuthDeps,
): Promise<readonly MemberInviteSummary[]> {
  const rows = await deps.db
    .select({
      id: memberInvites.id,
      personId: memberInvites.personId,
      login: memberInvites.login,
      displayName: memberInvites.displayName,
      role: memberInvites.role,
      expiresAt: memberInvites.expiresAt,
      consumedAt: memberInvites.consumedAt,
      createdAt: memberInvites.createdAt,
    })
    .from(memberInvites)
    .where(isNull(memberInvites.consumedAt))
    .orderBy(desc(memberInvites.createdAt));

  return rows.map((row) => ({
    id: row.id,
    personId: row.personId,
    login: row.login,
    displayName: row.displayName,
    role: row.role,
    expiresAt: row.expiresAt.toISOString(),
    consumedAt: row.consumedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function revokeMemberInvite(
  deps: AuthDeps,
  id: string,
): Promise<boolean> {
  const gone = await deps.db
    .delete(memberInvites)
    .where(and(eq(memberInvites.id, id), isNull(memberInvites.consumedAt)))
    .returning({ id: memberInvites.id });
  return gone.length > 0;
}

export async function listHouseholdUsers(
  deps: AuthDeps,
): Promise<readonly HouseholdUserSummary[]> {
  const rows = await deps.db
    .select({
      id: users.id,
      personId: users.personId,
      login: users.login,
      ownerLogin: users.ownerLogin,
      displayName: users.displayName,
      role: users.role,
      isOwner: users.isOwner,
      disabledAt: users.disabledAt,
      createdAt: users.createdAt,
    })
    .from(users)
    .orderBy(desc(users.isOwner), users.displayName);

  return rows.map((row) => ({
    id: row.id,
    personId: row.personId,
    login: row.login ?? row.ownerLogin,
    displayName: row.displayName,
    role: row.isOwner ? 'admin' : row.role,
    isOwner: row.isOwner,
    disabledAt: row.disabledAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function setUserDisabled(
  deps: AuthDeps,
  userId: string,
  disabled: boolean,
): Promise<AuthResult<HouseholdUserSummary>> {
  const now = deps.clock.now();
  return deps.db.transaction(async (tx) => {
    const [target] = await tx
      .select()
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (target === undefined) {
      return authFailed('CREDENTIAL_UNKNOWN', 'no such user account');
    }
    if (target.isOwner && disabled) {
      return authFailed(
        'CEREMONY_REFUSED',
        'the installation owner cannot be disabled',
      );
    }
    const [updated] = await tx
      .update(users)
      .set({ disabledAt: disabled ? now : null })
      .where(eq(users.id, userId))
      .returning();
    if (disabled) {
      await tx
        .delete(sessions)
        .where(and(eq(sessions.userId, userId), eq(sessions.kind, 'browser')));
    }
    return authOk({
      id: updated!.id,
      personId: updated!.personId,
      login: updated!.login ?? updated!.ownerLogin,
      displayName: updated!.displayName,
      role: updated!.isOwner ? 'admin' : updated!.role,
      isOwner: updated!.isOwner,
      disabledAt: updated!.disabledAt?.toISOString() ?? null,
      createdAt: updated!.createdAt.toISOString(),
    });
  });
}

async function checkInvite(
  deps: AuthDeps,
  token: string,
): Promise<AuthResult<typeof memberInvites.$inferSelect>> {
  const hash = await hashToken(token);
  const [invite] = await deps.db
    .select()
    .from(memberInvites)
    .where(eq(memberInvites.tokenHash, hash))
    .limit(1);
  if (invite === undefined) {
    return authFailed('INVITE_INVALID', 'this invite link is not valid');
  }
  if (invite.consumedAt !== null) {
    return authFailed('INVITE_USED', 'this invite link has already been used');
  }
  if (invite.expiresAt.getTime() <= deps.clock.now().getTime()) {
    return authFailed('INVITE_EXPIRED', 'this invite link has expired');
  }
  return authOk(invite);
}

export async function beginInviteEnrolment(
  deps: AuthDeps,
  input: { readonly token: string },
): Promise<AuthResult<EnrolmentChallenge>> {
  const checked = await checkInvite(deps, input.token);
  if (!checked.ok) return checked;
  return authOk({
    challenge: await issueChallenge(deps, 'invite_enrol'),
    rpId: deps.relyingParty.id,
    rpName: deps.relyingParty.name,
    userName: checked.value.login,
    displayName: checked.value.displayName,
    algorithms: SUPPORTED_ALGORITHMS,
    residentKey: 'required',
  });
}

export interface InviteEnrolmentResponse {
  readonly token: string;
  readonly credentialId: string;
  readonly publicKey: string;
  readonly algorithm: number;
  readonly authenticatorData: string;
  readonly clientDataJSON: string;
}

export async function completeInviteEnrolment(
  deps: AuthDeps,
  response: InviteEnrolmentResponse,
): Promise<AuthResult<OpenedSession>> {
  const challenge = readChallenge(response.clientDataJSON);
  if (
    challenge === null ||
    !(await spendChallenge(deps, challenge, 'invite_enrol'))
  ) {
    return authFailed(
      'CHALLENGE_UNKNOWN',
      'that invite enrolment was not one this installation had open — try again',
    );
  }

  const checked = await checkInvite(deps, response.token);
  if (!checked.ok) return checked;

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
  const result = await deps.db.transaction(async (tx) => {
    const [consumed] = await tx
      .update(memberInvites)
      .set({ consumedAt: now })
      .where(
        and(
          eq(memberInvites.id, checked.value.id),
          isNull(memberInvites.consumedAt),
        ),
      )
      .returning();
    if (consumed === undefined) {
      return authFailed<typeof users.$inferSelect>(
        'INVITE_USED',
        'this invite link has already been used',
      );
    }

    const [existingCred] = await tx
      .select({ id: credentials.id })
      .from(credentials)
      .where(eq(credentials.credentialId, response.credentialId))
      .limit(1);
    if (existingCred !== undefined) {
      return authFailed<typeof users.$inferSelect>(
        'CREDENTIAL_ALREADY_ENROLLED',
        'that passkey is already enrolled on this installation',
      );
    }

    const [existingUser] = await tx
      .select()
      .from(users)
      .where(
        or(
          eq(users.login, consumed.login),
          eq(users.ownerLogin, consumed.login),
          eq(users.personId, consumed.personId),
        ),
      )
      .limit(1);

    const user =
      existingUser === undefined
        ? (
            await tx
              .insert(users)
              .values({
                personId: consumed.personId,
                login: consumed.login,
                displayName: consumed.displayName,
                role: consumed.role,
                isOwner: false,
                disabledAt: null,
                createdAt: now,
              })
              .returning()
          )[0]!
        : (
            await tx
              .update(users)
              .set({
                personId: consumed.personId,
                login: consumed.login,
                displayName: consumed.displayName,
                role: existingUser.isOwner ? 'admin' : consumed.role,
                disabledAt: null,
              })
              .where(eq(users.id, existingUser.id))
              .returning()
          )[0]!;

    await tx.insert(credentials).values({
      userId: user.id,
      credentialId: response.credentialId,
      rpId: deps.relyingParty.id,
      publicKey: response.publicKey,
      algorithm: response.algorithm,
      signCount: verdict.signCount,
      createdAt: now,
    });

    return authOk(user);
  });

  if (!result.ok) return result;
  const user = result.value;
  return authOk(
    await openSession(deps, {
      id: user.id,
      displayName: user.displayName,
      personId: user.personId,
      login: user.login ?? user.ownerLogin,
      personLogin: user.ownerLogin ?? user.login,
      userRole: user.isOwner ? 'admin' : user.role,
      isOwner: user.isOwner,
    }),
  );
}
