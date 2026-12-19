import { describe, expect, test } from 'bun:test';
import {
  beginEnrolment,
  completeEnrolment,
  type EnrolmentDeps,
} from '../../src/auth/enrol.ts';
import { readSessionState } from '../../src/auth/gateway.ts';
import { bindInstallationOwner } from '../../src/auth/owner.ts';
import {
  beginSignIn,
  completeSignIn,
  listAgentTokens,
  openAgentToken,
  resolveAgentToken,
  resolveSession,
  SESSION_COOKIE,
} from '../../src/auth/session.ts';
import {
  credentials,
  enrolments,
  sessions,
  users,
} from '../../src/db/schema.ts';
import { createAuthenticator } from '../harness/authenticator.ts';
import { withIsolatedDatabase } from '../harness/db.ts';

const database = withIsolatedDatabase();

const RELYING_PARTY = {
  id: 'spindrift.example.test',
  name: 'Spindrift',
  origin: 'https://spindrift.example.test',
} as const;

const SHIPPED_TOKEN = 'the-token-in-the-installation-secret';

function depsWith(token: string | null = SHIPPED_TOKEN): EnrolmentDeps {
  return {
    db: database().db,
    clock: { now: () => new Date('2026-01-01T00:00:00Z') },
    relyingParty: RELYING_PARTY,
    enrolmentToken: token,
  };
}

async function enrol(
  deps: EnrolmentDeps,
  token = SHIPPED_TOKEN,
  algorithm?: -35 | -7,
) {
  const begun = await beginEnrolment(deps, { token });
  if (!begun.ok) return { begun, completed: null };

  const authenticator = await createAuthenticator({
    rpId: RELYING_PARTY.id,
    origin: RELYING_PARTY.origin,
    algorithm,
  });
  const completed = await completeEnrolment(deps, {
    token,
    ...(await authenticator.register(begun.value.challenge)),
  });
  return { begun, completed, authenticator };
}

describe('a first visit', () => {
  test('enrols a passkey and opens a session', async () => {
    const deps = depsWith();
    const { completed } = await enrol(deps);

    expect(completed?.ok).toBe(true);
    if (!completed?.ok) return;

    expect(completed.value.token).toBeString();
    expect(completed.value.principal.id).toBeString();

    const [user] = await deps.db.select().from(users);
    expect(user).toBeDefined();

    const stored = await deps.db.select().from(credentials);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.userId).toBe(user!.id);
    expect(stored[0]?.publicKey).toBeString();
    expect(stored[0]?.algorithm).toBe(-7);
  });

  test('enrols an ES384 passkey and opens a session', async () => {
    const deps = depsWith();
    const { completed } = await enrol(deps, SHIPPED_TOKEN, -35);

    expect(completed?.ok).toBe(true);
    if (!completed?.ok) return;

    const stored = await deps.db.select().from(credentials);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.algorithm).toBe(-35);
  });

  test('offers the challenge only against the shipped token', async () => {
    const deps = depsWith();
    const begun = await beginEnrolment(deps, { token: 'a guess' });

    expect(begun.ok).toBe(false);
    if (begun.ok) return;
    expect(begun.failure.code).toBe('TOKEN_INVALID');

    expect(await deps.db.select().from(users)).toHaveLength(0);
  });

  test('is impossible on an installation that shipped no token', async () => {
    const deps = depsWith(null);
    const begun = await beginEnrolment(deps, { token: '' });

    expect(begun.ok).toBe(false);
    if (begun.ok) return;
    expect(begun.failure.code).toBe('TOKEN_INVALID');
  });
});

describe('a named installation owner', () => {
  const login = 'owner@example.test';

  test('starts with a named account and enrols any fallback passkey to it', async () => {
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

  test('Crew keeps the owner identity separate from members and recovery credentials', async () => {
    const deps = depsWith();
    const owner = await bindInstallationOwner(deps, login);
    const session = (user: string, role: string) =>
      readSessionState(
        new Request(RELYING_PARTY.origin, {
          headers: {
            'x-kthx-proxy-auth': 'Bearer valid',
            'X-Kthx-Crew-Session': '1',
            'x-kthx-person-id': user.slice(0, user.indexOf('@')),
            'x-kthx-person-name': 'Crew display',
            'x-kthx-person-login': user,
            'x-kthx-role': role,
          },
        }),
        {
          ...deps,
          owner,
          gateway: null,
          ownerSignInUrl: 'https://other.example.test/',
          proxy: { verify: async (token) => token === 'valid' },
        },
      );
    expect(await session('member@example.test', 'member')).toMatchObject({
      crewSignIn: true,
      principal: { id: 'member', installationOwner: false, role: 'member' },
    });
    expect(
      (await session('admin@example.test', 'admin')).principal
        ?.installationOwner,
    ).toBe(false);
    const state = await session(login, 'admin');
    expect(state.ownerSignInUrl).toBeUndefined();
    expect(state.principal).toMatchObject({
      id: owner.id,
      personId: 'owner',
      installationOwner: true,
    });
    expect(await deps.db.select().from(credentials)).toHaveLength(0);
    expect((await deps.db.select().from(users))[0]?.displayName).not.toBe(
      'Crew display',
    );
  });

  test('only a verified session for the bound owner updates the passkey name', async () => {
    const deps = depsWith();
    const owner = await bindInstallationOwner(deps, login);
    const profile = {
      ...deps,
      owner,
      gateway: null,
      proxy: { verify: async (token: string | null) => token === 'valid' },
    };
    const tailnet = (
      name: string,
      user = login,
      role = 'admin',
      token = 'valid',
    ) =>
      readSessionState(
        new Request(RELYING_PARTY.origin, {
          headers: {
            'x-kthx-proxy-auth': 'Bearer ' + token,
            'x-kthx-person-id': 'owner',
            'x-kthx-person-login': user,
            'x-kthx-role': role,
            'x-kthx-person-name': Buffer.from(name).toString('latin1'),
          },
        }),
        profile,
      );
    const name = 'Alex Büller';
    const common = {
      id: owner.id,
      displayName: name,
      personLogin: login,
      installationOwner: true,
      role: 'admin',
      kind: 'human',
    };
    expect((await tailnet(name, login.toUpperCase())).principal).toMatchObject({
      ...common,
      personId: 'owner',
    });
    await tailnet('Wrong user', 'other@example.test');
    await tailnet('Not admin', login, 'member');
    expect(
      (await tailnet('Forged', login, 'admin', 'invalid')).principal,
    ).toBeNull();
    const { begun, completed, authenticator } = await enrol(profile);
    expect(begun).toMatchObject({
      value: { userName: login, displayName: name },
    });
    if (!completed?.ok || !authenticator) throw new Error('enrol failed');
    expect(completed.value.principal).toMatchObject(common);
    const browser = new Request(RELYING_PARTY.origin, {
      headers: {
        cookie: `${SESSION_COOKIE}=${completed.value.token}`,
        'x-kthx-person-name': 'Spoofed',
      },
    });
    expect((await readSessionState(browser, profile)).principal).toMatchObject(
      common,
    );
    const renamed = 'Alex Smith';
    await tailnet(renamed);
    expect((await readSessionState(browser, profile)).principal).toMatchObject({
      ...common,
      displayName: renamed,
    });
    const challenge = await beginSignIn(profile);
    if (!challenge.ok) throw new Error('begin sign-in failed');
    expect(
      await completeSignIn(
        profile,
        await authenticator.assert(challenge.value.challenge),
      ),
    ).toMatchObject({
      value: { principal: { ...common, displayName: renamed } },
    });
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

describe('the enrolment token is consumed on use', () => {
  test('a second enrolment with the same token is refused', async () => {
    const deps = depsWith();
    const first = await enrol(deps);
    expect(first.completed?.ok).toBe(true);

    const second = await beginEnrolment(deps, { token: SHIPPED_TOKEN });
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.failure.code).toBe('TOKEN_SPENT');

    expect(await deps.db.select().from(credentials)).toHaveLength(1);
  });

  test('and is refused at completion too, not only at the start', async () => {
    const deps = depsWith();
    const begun = await beginEnrolment(deps, { token: SHIPPED_TOKEN });
    expect(begun.ok).toBe(true);
    if (!begun.ok) return;

    await enrol(deps);

    const authenticator = await createAuthenticator({
      rpId: RELYING_PARTY.id,
      origin: RELYING_PARTY.origin,
    });
    const late = await completeEnrolment(deps, {
      token: SHIPPED_TOKEN,
      ...(await authenticator.register(begun.value.challenge)),
    });

    expect(late.ok).toBe(false);
    if (late.ok) return;
    expect(late.failure.code).toBe('TOKEN_SPENT');
    expect(await deps.db.select().from(credentials)).toHaveLength(1);
  });

  test('and the record of spending it survives the enrolment', async () => {
    const deps = depsWith();
    await enrol(deps);

    const spent = await deps.db.select().from(enrolments);
    expect(spent).toHaveLength(1);
    expect(JSON.stringify(spent[0])).not.toContain(SHIPPED_TOKEN);
  });
});

describe('recovery is rotating the token', () => {
  test('a rotated token enrols and replaces every passkey', async () => {
    const deps = depsWith();
    await enrol(deps);

    const before = await deps.db.select().from(credentials);
    expect(before).toHaveLength(1);

    const rotated: EnrolmentDeps = {
      ...deps,
      enrolmentToken: 'the token after the Secret was rotated',
    };
    const again = await enrol(rotated, rotated.enrolmentToken!);
    expect(again.completed?.ok).toBe(true);

    const after = await deps.db.select().from(credentials);
    expect(after).toHaveLength(1);
    expect(after[0]?.id).not.toBe(before[0]?.id);
  });

  test('and every session the lost device held', async () => {
    const deps = depsWith();
    const first = await enrol(deps);
    expect(first.completed?.ok).toBe(true);

    expect(await deps.db.select().from(sessions)).toHaveLength(1);

    const rotated: EnrolmentDeps = {
      ...deps,
      enrolmentToken: 'the token after the Secret was rotated',
    };
    await enrol(rotated, rotated.enrolmentToken!);

    const open = await deps.db.select().from(sessions);
    expect(open).toHaveLength(1);
  });

  test('and the installation keeps one operator, not two', async () => {
    const deps = depsWith();
    await enrol(deps);
    const rotated: EnrolmentDeps = {
      ...deps,
      enrolmentToken: 'the token after the Secret was rotated',
    };
    await enrol(rotated, rotated.enrolmentToken!);

    expect(await deps.db.select().from(users)).toHaveLength(1);
  });
});

describe('the ceremony itself', () => {
  test('is refused when it answers a challenge nobody issued', async () => {
    const deps = depsWith();
    const authenticator = await createAuthenticator({
      rpId: RELYING_PARTY.id,
      origin: RELYING_PARTY.origin,
    });

    const completed = await completeEnrolment(deps, {
      token: SHIPPED_TOKEN,
      ...(await authenticator.register('a challenge of my own')),
    });

    expect(completed.ok).toBe(false);
    if (completed.ok) return;
    expect(completed.failure.code).toBe('CHALLENGE_UNKNOWN');
    expect(await deps.db.select().from(credentials)).toHaveLength(0);
  });

  test('spends its challenge, so the same ceremony cannot be replayed', async () => {
    const deps = depsWith();
    const begun = await beginEnrolment(deps, { token: SHIPPED_TOKEN });
    expect(begun.ok).toBe(true);
    if (!begun.ok) return;

    const authenticator = await createAuthenticator({
      rpId: RELYING_PARTY.id,
      origin: RELYING_PARTY.origin,
    });
    const response = await authenticator.register(begun.value.challenge);

    expect(
      (await completeEnrolment(deps, { token: SHIPPED_TOKEN, ...response })).ok,
    ).toBe(true);

    const replay = await completeEnrolment(deps, {
      token: SHIPPED_TOKEN,
      ...response,
    });
    expect(replay.ok).toBe(false);
    if (replay.ok) return;
    expect(replay.failure.code).toBe('CHALLENGE_UNKNOWN');
  });

  test('is refused when it was performed for another origin', async () => {
    const deps = depsWith();
    const begun = await beginEnrolment(deps, { token: SHIPPED_TOKEN });
    expect(begun.ok).toBe(true);
    if (!begun.ok) return;

    const authenticator = await createAuthenticator({
      rpId: RELYING_PARTY.id,
      origin: RELYING_PARTY.origin,
    });
    const completed = await completeEnrolment(deps, {
      token: SHIPPED_TOKEN,
      ...(await authenticator.register(begun.value.challenge, {
        origin: 'https://evil.example',
      })),
    });

    expect(completed.ok).toBe(false);
    if (completed.ok) return;
    expect(completed.failure.code).toBe('CEREMONY_REFUSED');
    expect(completed.failure.rejection).toBe('ORIGIN_MISMATCH');
    expect(await deps.db.select().from(credentials)).toHaveLength(0);
  });

  test('offers only the algorithms this installation can verify', async () => {
    const deps = depsWith();
    const begun = await beginEnrolment(deps, { token: SHIPPED_TOKEN });
    expect(begun.ok).toBe(true);
    if (!begun.ok) return;
    expect(begun.value.algorithms).toEqual([-35, -7, -257]);
  });

  test('asks for a discoverable credential, so signing in needs no username', async () => {
    const deps = depsWith();
    const begun = await beginEnrolment(deps, { token: SHIPPED_TOKEN });
    expect(begun.ok).toBe(true);
    if (!begun.ok) return;
    expect(begun.value.residentKey).toBe('required');
  });
});
