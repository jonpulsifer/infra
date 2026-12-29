import { describe, expect, test } from 'bun:test';
import {
  beginEnrolment,
  completeEnrolment,
  type EnrolmentDeps,
  resetOwnerAccess,
} from '../../src/auth/enrol.ts';
import { bindInstallationOwner } from '../../src/auth/owner.ts';
import {
  beginSignIn,
  completeSignIn,
  isClaimed,
  listAgentTokens,
  openAgentToken,
  resolveAgentToken,
  resolveSession,
  SESSION_COOKIE,
} from '../../src/auth/session.ts';
import { credentials, sessions, users } from '../../src/db/schema.ts';
import { createAuthenticator } from '../harness/authenticator.ts';
import { withIsolatedDatabase } from '../harness/db.ts';

const database = withIsolatedDatabase();

const RELYING_PARTY = {
  id: 'spindrift.example.test',
  name: 'Spindrift',
  origin: 'https://spindrift.example.test',
} as const;

function depsWith(relyingParty = RELYING_PARTY): EnrolmentDeps {
  return {
    db: database().db,
    clock: { now: () => new Date('2026-01-01T00:00:00Z') },
    relyingParty,
  };
}

async function enrol(deps: EnrolmentDeps, algorithm?: -35 | -7) {
  const begun = await beginEnrolment(deps);
  if (!begun.ok) return { begun, completed: null };

  const authenticator = await createAuthenticator({
    rpId: deps.relyingParty.id,
    origin: deps.relyingParty.origin,
    algorithm,
  });
  const completed = await completeEnrolment(
    deps,
    await authenticator.register(begun.value.challenge),
  );
  return { begun, completed, authenticator };
}

describe('a first visit', () => {
  test('claims the installation with a passkey and opens a session', async () => {
    const deps = depsWith();
    expect(await isClaimed(deps)).toBe(false);

    const { completed } = await enrol(deps);

    expect(completed?.ok).toBe(true);
    if (!completed?.ok) return;

    expect(completed.value.token).toBeString();
    expect(completed.value.principal.id).toBeString();
    expect(await isClaimed(deps)).toBe(true);

    const [user] = await deps.db.select().from(users);
    expect(user).toBeDefined();

    const stored = await deps.db.select().from(credentials);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.userId).toBe(user!.id);
    expect(stored[0]?.rpId).toBe(RELYING_PARTY.id);
    expect(stored[0]?.publicKey).toBeString();
    expect(stored[0]?.algorithm).toBe(-7);
  });

  test('enrols an ES384 passkey and opens a session', async () => {
    const deps = depsWith();
    const { completed } = await enrol(deps, -35);

    expect(completed?.ok).toBe(true);
    if (!completed?.ok) return;

    const stored = await deps.db.select().from(credentials);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.algorithm).toBe(-35);
    expect(stored[0]?.rpId).toBe(RELYING_PARTY.id);
  });
});

describe('a named installation owner', () => {
  const login = 'owner@example.test';

  test('starts with a named account and claims it on first passkey enrolment', async () => {
    const deps = depsWith();
    const owner = await bindInstallationOwner(deps, login);
    expect(await bindInstallationOwner(deps, login)).toEqual(owner);
    expect(await deps.db.select().from(credentials)).toHaveLength(0);

    const result = await enrol({ ...deps, owner });
    expect(result.begun).toMatchObject({
      ok: true,
      value: { userName: login },
    });
    expect(result.completed).toMatchObject({
      ok: true,
      value: { principal: { id: owner.id, personLogin: login } },
    });
  });

  test('keeps the bound owner when multiple household accounts exist', async () => {
    const deps = depsWith();
    const owner = await bindInstallationOwner(deps, login);
    await deps.db.insert(users).values({
      displayName: 'Alice',
      personId: 'alice',
      login: 'alice@example.test',
      role: 'member',
      isOwner: false,
      createdAt: deps.clock.now(),
    });
    expect(await bindInstallationOwner(deps, login)).toEqual(owner);
  });

  test('keeps the legacy passkey, browser session and agent token on the same account', async () => {
    const deps = depsWith();
    const previous = await enrol(deps);
    if (!previous.completed?.ok || !previous.authenticator) {
      throw new Error('could not enrol the legacy operator');
    }
    const { principal, token } = previous.completed.value;
    const agent = await openAgentToken(deps, principal);
    const agentTokens = await listAgentTokens(deps, principal.id);
    const owner = await bindInstallationOwner(deps, login);
    expect(owner.id).toBe(principal.id);
    expect(
      await resolveSession(
        new Request(RELYING_PARTY.origin, {
          headers: { cookie: `${SESSION_COOKIE}=${token}` },
        }),
        deps,
      ),
    ).toMatchObject({ id: principal.id, personLogin: login });

    const begun = await beginSignIn(deps);
    if (!begun.ok) throw new Error('could not start legacy passkey sign-in');
    const signin = await completeSignIn(
      deps,
      await previous.authenticator.assert(begun.value.challenge),
    );
    expect(signin).toMatchObject({
      ok: true,
      value: { principal: { id: owner.id, personLogin: login } },
    });
    expect(agentTokens).toHaveLength(1);
    expect(await listAgentTokens(deps, owner.id)).toEqual(agentTokens);
    expect(
      await resolveAgentToken(
        new Request(RELYING_PARTY.origin, {
          headers: { authorization: `Bearer ${agent.token}` },
        }),
        deps,
      ),
    ).toMatchObject({ id: owner.id, kind: 'agent' });
    await expect(
      bindInstallationOwner(deps, 'another@example.test'),
    ).rejects.toThrow('a different login');
  });
});

describe('first-come claim refuses subsequent claims for the same RP ID', () => {
  test('a second claim is refused at begin', async () => {
    const deps = depsWith();
    const first = await enrol(deps);
    expect(first.completed?.ok).toBe(true);

    const second = await beginEnrolment(deps);
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.failure.code).toBe('ALREADY_CLAIMED');

    expect(await deps.db.select().from(credentials)).toHaveLength(1);
  });

  test('and is refused at completion too if another claim finishes first', async () => {
    const deps = depsWith();
    const begun = await beginEnrolment(deps);
    expect(begun.ok).toBe(true);
    if (!begun.ok) return;

    await enrol(deps);

    const authenticator = await createAuthenticator({
      rpId: RELYING_PARTY.id,
      origin: RELYING_PARTY.origin,
    });
    const late = await completeEnrolment(
      deps,
      await authenticator.register(begun.value.challenge),
    );

    expect(late.ok).toBe(false);
    if (late.ok) return;
    expect(late.failure.code).toBe('ALREADY_CLAIMED');
    expect(await deps.db.select().from(credentials)).toHaveLength(1);
  });
});

describe('relying party migration and owner reset', () => {
  const login = 'owner@example.test';

  test('credentials without the current RP ID leave the installation unclaimed and can be reclaimed without harming members', async () => {
    const deps = depsWith();
    const owner = await bindInstallationOwner(deps, login);
    await deps.db.insert(credentials).values({
      userId: owner.id,
      credentialId: 'legacy-owner-cred',
      rpId: null,
      publicKey: 'legacy-key',
      algorithm: -7,
      signCount: 0,
      createdAt: deps.clock.now(),
    });
    const [member] = await deps.db
      .insert(users)
      .values({
        displayName: 'Alice',
        personId: 'alice',
        login: 'alice@example.test',
        role: 'member',
        isOwner: false,
        createdAt: deps.clock.now(),
      })
      .returning();
    await deps.db.insert(credentials).values({
      userId: member!.id,
      credentialId: 'member-cred-1',
      rpId: RELYING_PARTY.id,
      publicKey: 'member-key-1',
      algorithm: -7,
      signCount: 0,
      createdAt: deps.clock.now(),
    });
    await deps.db.insert(sessions).values({
      tokenHash: 'member-session-hash',
      userId: member!.id,
      expiresAt: new Date('2026-02-01T00:00:00Z'),
      createdAt: deps.clock.now(),
    });

    expect(await isClaimed(deps)).toBe(false);

    const reclaimed = await enrol({ ...deps, owner });
    expect(reclaimed.completed?.ok).toBe(true);
    expect(await isClaimed(deps)).toBe(true);

    const remainingCreds = await deps.db.select().from(credentials);
    expect(
      remainingCreds.some((c) => c.credentialId === 'legacy-owner-cred'),
    ).toBe(false);
    expect(remainingCreds.some((c) => c.credentialId === 'member-cred-1')).toBe(
      true,
    );
    const remainingSessions = await deps.db.select().from(sessions);
    expect(
      remainingSessions.some((s) => s.tokenHash === 'member-session-hash'),
    ).toBe(true);
  });

  test('resetOwnerAccess clears only owner passkeys and browser sessions, reopening claiming', async () => {
    const deps = depsWith();
    const owner = await bindInstallationOwner(deps, login);
    const first = await enrol({ ...deps, owner });
    if (!first.completed?.ok) throw new Error('initial claim failed');
    const agent = await openAgentToken(deps, first.completed.value.principal);

    const [member] = await deps.db
      .insert(users)
      .values({
        displayName: 'Alice',
        personId: 'alice',
        login: 'alice@example.test',
        role: 'member',
        isOwner: false,
        createdAt: deps.clock.now(),
      })
      .returning();
    await deps.db.insert(credentials).values({
      userId: member!.id,
      credentialId: 'member-cred-1',
      rpId: RELYING_PARTY.id,
      publicKey: 'member-key-1',
      algorithm: -7,
      signCount: 0,
      createdAt: deps.clock.now(),
    });
    await deps.db.insert(sessions).values({
      tokenHash: 'member-session-hash',
      userId: member!.id,
      expiresAt: new Date('2026-02-01T00:00:00Z'),
      createdAt: deps.clock.now(),
    });

    const reset = await resetOwnerAccess({ db: deps.db });
    expect(reset).toEqual({ credentialsRemoved: 1, sessionsRemoved: 1 });
    expect(await isClaimed(deps)).toBe(false);

    expect(
      await resolveAgentToken(
        new Request(RELYING_PARTY.origin, {
          headers: { authorization: `Bearer ${agent.token}` },
        }),
        deps,
      ),
    ).toMatchObject({ id: owner.id, kind: 'agent' });

    const remainingCreds = await deps.db.select().from(credentials);
    expect(remainingCreds.map((c) => c.credentialId)).toEqual([
      'member-cred-1',
    ]);
    const remainingSessions = await deps.db.select().from(sessions);
    expect(
      remainingSessions.some((s) => s.tokenHash === 'member-session-hash'),
    ).toBe(true);

    const second = await enrol({ ...deps, owner });
    expect(second.completed?.ok).toBe(true);
    expect(await isClaimed(deps)).toBe(true);
    expect(await deps.db.select().from(users)).toHaveLength(2);
  });
});

describe('the ceremony itself', () => {
  test('is refused when it answers a challenge nobody issued', async () => {
    const deps = depsWith();
    const authenticator = await createAuthenticator({
      rpId: RELYING_PARTY.id,
      origin: RELYING_PARTY.origin,
    });

    const completed = await completeEnrolment(
      deps,
      await authenticator.register('a challenge of my own'),
    );

    expect(completed.ok).toBe(false);
    if (completed.ok) return;
    expect(completed.failure.code).toBe('CHALLENGE_UNKNOWN');
    expect(await deps.db.select().from(credentials)).toHaveLength(0);
  });

  test('spends its challenge, so the same ceremony cannot be replayed', async () => {
    const deps = depsWith();
    const begun = await beginEnrolment(deps);
    expect(begun.ok).toBe(true);
    if (!begun.ok) return;

    const authenticator = await createAuthenticator({
      rpId: RELYING_PARTY.id,
      origin: RELYING_PARTY.origin,
    });
    const response = await authenticator.register(begun.value.challenge);

    expect((await completeEnrolment(deps, response)).ok).toBe(true);

    const replay = await completeEnrolment(deps, response);
    expect(replay.ok).toBe(false);
    if (replay.ok) return;
    expect(replay.failure.code).toBe('CHALLENGE_UNKNOWN');
  });

  test('is refused when it was performed for another origin', async () => {
    const deps = depsWith();
    const begun = await beginEnrolment(deps);
    expect(begun.ok).toBe(true);
    if (!begun.ok) return;

    const authenticator = await createAuthenticator({
      rpId: RELYING_PARTY.id,
      origin: RELYING_PARTY.origin,
    });
    const completed = await completeEnrolment(
      deps,
      await authenticator.register(begun.value.challenge, {
        origin: 'https://evil.example',
      }),
    );

    expect(completed.ok).toBe(false);
    if (completed.ok) return;
    expect(completed.failure.code).toBe('CEREMONY_REFUSED');
    expect(completed.failure.rejection).toBe('ORIGIN_MISMATCH');
    expect(await deps.db.select().from(credentials)).toHaveLength(0);
  });

  test('offers only the algorithms this installation can verify', async () => {
    const deps = depsWith();
    const begun = await beginEnrolment(deps);
    expect(begun.ok).toBe(true);
    if (!begun.ok) return;
    expect(begun.value.algorithms).toEqual([-35, -7, -257]);
  });

  test('asks for a discoverable credential, so signing in needs no username', async () => {
    const deps = depsWith();
    const begun = await beginEnrolment(deps);
    expect(begun.ok).toBe(true);
    if (!begun.ok) return;
    expect(begun.value.residentKey).toBe('required');
  });
});
