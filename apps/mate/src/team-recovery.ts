import { createHash } from 'node:crypto';
import { agentEmail } from './identity.ts';
import type { KubeExecutorDeps } from './lease.ts';
import { authorizationId, type Profile } from './profiles.ts';
import type { TurnMark } from './thread-store.ts';

function fingerprint(profile: Profile, scope: object) {
  const canonical = JSON.stringify(
    {
      team: profile.id,
      coordinator: profile.team?.coordinator,
      authorization: authorizationId(profile),
      mode: profile.mode,
      grants: profile.grants,
      tools: profile.tools,
      privateMcp: profile.privateMcp,
      githubPolicy: profile.githubPolicy,
      githubPolicyIsDefault: profile.githubPolicyIsDefault,
      siteAccess: profile.siteAccess,
      siteTools: profile.siteTools,
      enginePolicy: profile.enginePolicy,
      skills: profile.skills,
      network: profile.sandbox.network,
      pool: profile.sandbox.pool,
      workspace: profile.workspace,
      delegationLimits: profile.delegationLimits,
      disabledSubagentRoles: profile.disabledSubagentRoles,
      scope,
    },
    (_key, value) =>
      value !== null && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, value[key]]),
          )
        : value,
  );
  return `v1:${createHash('sha256').update(canonical).digest('hex')}`;
}

export function teamTurn(profile: Profile, domain?: string): TurnMark['team'] {
  const { team } = profile;
  if (!team || profile.personalChat) return;
  return {
    coordinator: {
      authorId: team.coordinator,
      authorName: team.coordinatorName,
    },
    permissionFingerprint: fingerprint(profile, {
      email: agentEmail(authorizationId(profile), domain),
      teammates: profile.teammates,
      specialists: Object.fromEntries(
        Object.entries(profile.specialists ?? {}).map(([id, role]) => [
          id,
          { baseRole: role.baseRole, disabled: role.disabled },
        ]),
      ),
    }),
  };
}

export function teamWorkspaceBinding(
  profile: Profile,
  {
    config,
    githubAllowedRepos,
  }: Pick<KubeExecutorDeps, 'config' | 'githubAllowedRepos'>,
) {
  if (!profile.team) return;
  const { checkoutRepo, checkoutRef, githubCheckoutActionsWrite } = config;
  return fingerprint(profile, {
    checkout: profile.workspace ? undefined : { checkoutRepo, checkoutRef },
    githubAllowedRepos,
    githubCheckoutActionsWrite,
  });
}
