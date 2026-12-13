import { describe, expect, test } from 'bun:test';
import {
  beginEnrolment,
  completeEnrolment,
  type EnrolmentDeps,
} from '../../src/auth/enrol.ts';
import {
  listAgentTokens,
  resolveAgentToken,
  resolveSession,
  SESSION_COOKIE,
} from '../../src/auth/session.ts';
import { dispatch } from '../../src/commands/registry.ts';
import type { CommandContext, Principal } from '../../src/commands/types.ts';
import { apps } from '../../src/db/schema.ts';
import { createAuthenticator } from '../harness/authenticator.ts';
import { unreachableContext } from '../harness/context.ts';
import { withIsolatedDatabase } from '../harness/db.ts';

const database = withIsolatedDatabase();

const RELYING_PARTY = {
  id: 'spindrift.example.test',
  name: 'Spindrift',
  origin: 'https://spindrift.example.test',
} as const;

async function enrolledHuman(): Promise<{
  deps: EnrolmentDeps;
  principal: Principal;
}> {
  const clock = { now: () => new Date('2026-06-01T00:00:00Z') };
  const deps: EnrolmentDeps = {
    db: database().db,
    clock,
    relyingParty: RELYING_PARTY,
    enrolmentToken: 'scope-test-enrol-token',
  };
  const begun = await beginEnrolment(deps, { token: deps.enrolmentToken! });
  if (!begun.ok) throw new Error('enrolment failed');
  const authenticator = await createAuthenticator({
    rpId: RELYING_PARTY.id,
    origin: RELYING_PARTY.origin,
  });
  const completed = await completeEnrolment(deps, {
    token: deps.enrolmentToken!,
    ...(await authenticator.register(begun.value.challenge)),
  });
  if (!completed.ok) throw new Error('enrolment complete failed');
  const human = await resolveSession(
    new Request(RELYING_PARTY.origin, {
      headers: { cookie: `${SESSION_COOKIE}=${completed.value.token}` },
    }),
    deps,
  );
  if (!human) throw new Error('missing human session');
  return { deps, principal: human };
}

async function contextFor(
  deps: EnrolmentDeps,
  principal: Principal,
): Promise<CommandContext> {
  return {
    ...(await unreachableContext()),
    principal,
    db: deps.db,
    clock: deps.clock,
  };
}

describe('scoped agent tokens and app RBAC in Postgres', () => {
  test('mints, lists, resolves, and enforces role, allowedApps, and allowedCommands', async () => {
    const { deps, principal: human } = await enrolledHuman();
    const humanCtx = await contextFor(deps, human);

    const insertedApps = await deps.db
      .insert(apps)
      .values([
        {
          name: 'alpha',
          sourceKind: 'archive',
        },
        {
          name: 'beta',
          sourceKind: 'archive',
        },
      ])
      .returning({ id: apps.id, name: apps.name });
    expect(insertedApps).toHaveLength(2);
    const betaId = insertedApps.find((a) => a.name === 'beta')!.id;

    const viewerMint = await dispatch(
      'mintAgentToken',
      {
        role: 'viewer',
        allowedApps: ['alpha'],
        allowedCommands: ['listApps', 'getAppWorkspace', 'deployApp'],
      },
      humanCtx,
    );
    expect(viewerMint.ok).toBe(true);
    if (!viewerMint.ok) return;
    const viewerToken = (viewerMint.value as { token: string }).token;

    const deployerMint = await dispatch(
      'mintAgentToken',
      {
        role: 'deployer',
        allowedApps: ['alpha'],
      },
      humanCtx,
    );
    expect(deployerMint.ok).toBe(true);
    if (!deployerMint.ok) return;
    const deployerToken = (deployerMint.value as { token: string }).token;

    const listed = await listAgentTokens(deps, human.id);
    expect(listed).toHaveLength(2);
    expect(listed.map((r) => r.role).sort()).toEqual(['deployer', 'viewer']);
    expect(
      listed.every((r) => JSON.stringify(r.allowedApps) === '["alpha"]'),
    ).toBe(true);

    const viewerPrincipal = await resolveAgentToken(
      new Request(RELYING_PARTY.origin, {
        headers: { authorization: `Bearer ${viewerToken}` },
      }),
      deps,
    );
    expect(viewerPrincipal).toMatchObject({
      kind: 'agent',
      role: 'viewer',
      allowedApps: ['alpha'],
      allowedCommands: ['listApps', 'getAppWorkspace', 'deployApp'],
    });
    const viewerCtx = await contextFor(deps, viewerPrincipal!);

    const visibleApps = await dispatch('listApps', {}, viewerCtx);
    expect(visibleApps.ok).toBe(true);
    if (visibleApps.ok) {
      const names = (
        visibleApps.value as { apps: Array<{ name: string }> }
      ).apps.map((a) => a.name);
      expect(names).toEqual(['alpha']);
    }

    const alphaWs = await dispatch(
      'getAppWorkspace',
      { name: 'alpha' },
      viewerCtx,
    );
    expect(alphaWs.ok).toBe(true);

    const betaWsByName = await dispatch(
      'getAppWorkspace',
      { name: 'beta' },
      viewerCtx,
    );
    expect(betaWsByName.ok).toBe(false);
    if (!betaWsByName.ok) expect(betaWsByName.failure.code).toBe('FORBIDDEN');

    const betaWsById = await dispatch(
      'getAppWorkspace',
      { name: betaId },
      viewerCtx,
    );
    expect(betaWsById.ok).toBe(false);
    if (!betaWsById.ok) expect(betaWsById.failure.code).toBe('FORBIDDEN');

    const blockedDeploy = await dispatch(
      'deployApp',
      { name: 'alpha' },
      viewerCtx,
    );
    expect(blockedDeploy.ok).toBe(false);
    if (!blockedDeploy.ok) expect(blockedDeploy.failure.code).toBe('FORBIDDEN');

    const blockedByCommand = await dispatch('listTargets', {}, viewerCtx);
    expect(blockedByCommand.ok).toBe(false);
    if (!blockedByCommand.ok) {
      expect(blockedByCommand.failure.code).toBe('FORBIDDEN');
    }

    const deployerPrincipal = await resolveAgentToken(
      new Request(RELYING_PARTY.origin, {
        headers: { authorization: `Bearer ${deployerToken}` },
      }),
      deps,
    );
    const deployerCtx = await contextFor(deps, deployerPrincipal!);

    const blockedDelete = await dispatch(
      'deleteApp',
      { name: 'alpha' },
      deployerCtx,
    );
    expect(blockedDelete.ok).toBe(false);
    if (!blockedDelete.ok) expect(blockedDelete.failure.code).toBe('FORBIDDEN');

    const blockedDeployBeta = await dispatch(
      'deployApp',
      { name: 'beta' },
      deployerCtx,
    );
    expect(blockedDeployBeta.ok).toBe(false);
    if (!blockedDeployBeta.ok) {
      expect(blockedDeployBeta.failure.code).toBe('FORBIDDEN');
    }

    const allowedDeployAlpha = await dispatch(
      'deployApp',
      { name: 'alpha' },
      deployerCtx,
    );
    if (!allowedDeployAlpha.ok) {
      expect(allowedDeployAlpha.failure.code).not.toBe('FORBIDDEN');
    }

    const noneCtx = await contextFor(deps, {
      id: 'none-agent',
      displayName: 'none-agent',
      kind: 'agent',
      role: 'none',
    });
    const blockedNone = await dispatch('listApps', {}, noneCtx);
    expect(blockedNone.ok).toBe(false);
    if (!blockedNone.ok) expect(blockedNone.failure.code).toBe('FORBIDDEN');
  });
});
