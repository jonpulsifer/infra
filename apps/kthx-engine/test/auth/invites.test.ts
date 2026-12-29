import { describe, expect, test } from 'bun:test';
import {
  beginEnrolment,
  completeEnrolment,
  type EnrolmentDeps,
} from '../../src/auth/enrol.ts';
import {
  beginInviteEnrolment,
  completeInviteEnrolment,
  createMemberInvite,
  INVITE_TTL_MS,
  listHouseholdUsers,
  listMemberInvites,
  revokeMemberInvite,
  setUserDisabled,
} from '../../src/auth/invites.ts';
import { bindInstallationOwner } from '../../src/auth/owner.ts';
import {
  beginSignIn,
  completeSignIn,
  resolveSession,
  SESSION_COOKIE,
} from '../../src/auth/session.ts';
import { createAuthenticator } from '../harness/authenticator.ts';
import { withIsolatedDatabase } from '../harness/db.ts';

const database = withIsolatedDatabase();

const RELYING_PARTY = {
  id: 'crew.example.test',
  name: 'Crew',
  origin: 'https://crew.example.test',
} as const;

function makeDeps(
  nowRef: { value: Date },
  token = 'owner-enrol-token',
): EnrolmentDeps {
  return {
    db: database().db,
    clock: { now: () => nowRef.value },
    relyingParty: RELYING_PARTY,
    enrolmentToken: token,
  };
}

async function enrolOwner(deps: EnrolmentDeps, login = 'owner@example.test') {
  const owner = await bindInstallationOwner(deps, login);
  const begun = await beginEnrolment(
    { ...deps, owner },
    { token: deps.enrolmentToken ?? '' },
  );
  if (!begun.ok) throw new Error(`owner begin failed: ${begun.failure.code}`);
  const auth = await createAuthenticator({
    rpId: RELYING_PARTY.id,
    origin: RELYING_PARTY.origin,
  });
  const attestation = await auth.register(begun.value.challenge);
  const completed = await completeEnrolment(
    { ...deps, owner },
    { token: deps.enrolmentToken ?? '', ...attestation },
  );
  if (!completed.ok) {
    throw new Error(`owner complete failed: ${completed.failure.code}`);
  }
  return { owner, principal: completed.value.principal, authenticator: auth };
}

describe('household passkey invites and user lifecycle', () => {
  test('mints a one-time invite, enrols a member with a 30-day session, and rejects reuse', async () => {
    const nowRef = { value: new Date('2026-01-01T00:00:00Z') };
    const deps = makeDeps(nowRef);
    const { principal: ownerPrincipal } = await enrolOwner(deps);

    const invite = await createMemberInvite(deps, ownerPrincipal, {
      personId: 'Alice',
      login: 'Alice@Example.test',
      displayName: 'Alice Example',
      role: 'member',
    });
    expect(invite.personId).toBe('alice');
    expect(invite.login).toBe('alice@example.test');
    expect(invite.inviteUrl).toContain('#enrol-invite=');
    expect(await listMemberInvites(deps)).toHaveLength(1);

    const begun = await beginInviteEnrolment(deps, { token: invite.token });
    expect(begun.ok).toBe(true);
    if (!begun.ok) return;
    expect(begun.value.userName).toBe('alice@example.test');

    const aliceAuth = await createAuthenticator({
      rpId: RELYING_PARTY.id,
      origin: RELYING_PARTY.origin,
    });
    const attestation = await aliceAuth.register(begun.value.challenge);
    const completed = await completeInviteEnrolment(deps, {
      token: invite.token,
      ...attestation,
    });
    expect(completed.ok).toBe(true);
    if (!completed.ok) return;

    expect(completed.value.principal).toMatchObject({
      displayName: 'Alice Example',
      kind: 'human',
      role: 'member',
      installationOwner: false,
      personId: 'alice',
      personLogin: 'alice@example.test',
    });
    expect(await listMemberInvites(deps)).toHaveLength(0);

    const reuse = await beginInviteEnrolment(deps, { token: invite.token });
    expect(reuse).toMatchObject({
      ok: false,
      failure: { code: 'INVITE_USED' },
    });

    const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
    const baseTime = nowRef.value.getTime();
    nowRef.value = new Date(baseTime + THIRTY_DAYS_MS - 1000);
    const resolved = await resolveSession(
      new Request(RELYING_PARTY.origin, {
        headers: { cookie: `${SESSION_COOKIE}=${completed.value.token}` },
      }),
      deps,
    );
    expect(resolved).toMatchObject({
      id: completed.value.principal.id,
      personId: 'alice',
      personLogin: 'alice@example.test',
      role: 'member',
      installationOwner: false,
    });

    nowRef.value = new Date(baseTime + THIRTY_DAYS_MS + 1000);
    expect(
      await resolveSession(
        new Request(RELYING_PARTY.origin, {
          headers: { cookie: `${SESSION_COOKIE}=${completed.value.token}` },
        }),
        deps,
      ),
    ).toBeNull();
  });

  test('rejects expired and revoked invites', async () => {
    const nowRef = { value: new Date('2026-01-01T00:00:00Z') };
    const deps = makeDeps(nowRef);
    const { principal: ownerPrincipal } = await enrolOwner(deps);

    const revoked = await createMemberInvite(deps, ownerPrincipal, {
      personId: 'bob',
      login: 'bob@example.test',
      displayName: 'Bob',
      role: 'member',
    });
    expect(await revokeMemberInvite(deps, revoked.id)).toBe(true);
    expect(await revokeMemberInvite(deps, revoked.id)).toBe(false);
    expect(
      await beginInviteEnrolment(deps, { token: revoked.token }),
    ).toMatchObject({
      ok: false,
      failure: { code: 'INVITE_INVALID' },
    });

    const expiring = await createMemberInvite(deps, ownerPrincipal, {
      personId: 'carol',
      login: 'carol@example.test',
      displayName: 'Carol',
      role: 'member',
    });
    nowRef.value = new Date(nowRef.value.getTime() + INVITE_TTL_MS + 1000);
    expect(
      await beginInviteEnrolment(deps, { token: expiring.token }),
    ).toMatchObject({
      ok: false,
      failure: { code: 'INVITE_EXPIRED' },
    });
  });

  test('disabling a household member ends sessions and blocks sign-in while protecting the owner', async () => {
    const nowRef = { value: new Date('2026-01-01T00:00:00Z') };
    const deps = makeDeps(nowRef);
    const { owner, principal: ownerPrincipal } = await enrolOwner(deps);

    const refuseOwner = await setUserDisabled(deps, owner.id, true);
    expect(refuseOwner).toMatchObject({
      ok: false,
      failure: { code: 'CEREMONY_REFUSED' },
    });

    const invite = await createMemberInvite(deps, ownerPrincipal, {
      personId: 'alice',
      login: 'alice@example.test',
      displayName: 'Alice',
      role: 'member',
    });
    const begun = await beginInviteEnrolment(deps, { token: invite.token });
    if (!begun.ok) throw new Error('beginInviteEnrolment failed');
    const aliceAuth = await createAuthenticator({
      rpId: RELYING_PARTY.id,
      origin: RELYING_PARTY.origin,
    });
    const completed = await completeInviteEnrolment(deps, {
      token: invite.token,
      ...(await aliceAuth.register(begun.value.challenge)),
    });
    if (!completed.ok) throw new Error('completeInviteEnrolment failed');

    const aliceId = completed.value.principal.id;
    const disabled = await setUserDisabled(deps, aliceId, true);
    expect(disabled.ok).toBe(true);
    expect(disabled.ok && disabled.value.disabledAt).not.toBeNull();

    expect(
      await resolveSession(
        new Request(RELYING_PARTY.origin, {
          headers: { cookie: `${SESSION_COOKIE}=${completed.value.token}` },
        }),
        deps,
      ),
    ).toBeNull();

    const signInChallenge = await beginSignIn(deps);
    if (!signInChallenge.ok) throw new Error('beginSignIn failed');
    const blocked = await completeSignIn(
      deps,
      await aliceAuth.assert(signInChallenge.value.challenge),
    );
    expect(blocked).toMatchObject({
      ok: false,
      failure: { code: 'ACCOUNT_DISABLED' },
    });

    const usersList = await listHouseholdUsers(deps);
    expect(usersList.find((u) => u.id === aliceId)?.disabledAt).not.toBeNull();

    const reenabled = await setUserDisabled(deps, aliceId, false);
    expect(reenabled.ok && reenabled.value.disabledAt).toBeNull();
    const retryChallenge = await beginSignIn(deps);
    if (!retryChallenge.ok) throw new Error('beginSignIn retry failed');
    const okSignIn = await completeSignIn(
      deps,
      await aliceAuth.assert(retryChallenge.value.challenge),
    );
    expect(okSignIn.ok).toBe(true);
  });
});
