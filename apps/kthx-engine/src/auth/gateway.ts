import { eq } from 'drizzle-orm';
import type { Principal } from '../commands/types.ts';
import type { GatewayAuthConfig } from '../config/manifest.ts';
import { users } from '../db/schema.ts';
import { isClaimed, resolveSession } from './session.ts';
import {
  type AuthDeps,
  type AuthResult,
  authFailed,
  authOk,
  type RequestAuthentication,
} from './types.ts';

export interface GatewayDeps extends AuthDeps {
  readonly gateway: GatewayAuthConfig | null;
}

export function gatewayIdentityKey(
  config: GatewayAuthConfig,
  subject: string,
): string {
  return JSON.stringify([config.adapterKey, config.issuer, subject]);
}

function gatewaySubject(
  request: Request,
  gateway: GatewayAuthConfig,
): string | null {
  return request.headers.get(gateway.subjectHeader)?.trim() || null;
}

export async function authenticateRequest(
  request: Request,
  deps: GatewayDeps,
): Promise<RequestAuthentication> {
  const session = await resolveSession(request, deps);
  if (session !== null) {
    return { kind: 'authenticated', principal: session };
  }

  if (deps.gateway === null) return { kind: 'anonymous' };
  const subject = gatewaySubject(request, deps.gateway);
  if (subject === null) return { kind: 'anonymous' };

  const [user] = await deps.db
    .select({
      id: users.id,
      displayName: users.displayName,
      personId: users.personId,
      login: users.login,
      ownerLogin: users.ownerLogin,
      role: users.role,
      isOwner: users.isOwner,
      disabledAt: users.disabledAt,
    })
    .from(users)
    .where(
      eq(users.gatewayIdentity, gatewayIdentityKey(deps.gateway, subject)),
    );

  if (user === undefined || user.disabledAt !== null) {
    return {
      kind: 'forbidden',
      message:
        'that Gateway identity is not linked to an active account on this installation',
    };
  }
  const effectiveLogin = user.login ?? user.ownerLogin;
  return {
    kind: 'authenticated',
    principal: {
      id: user.id,
      displayName: user.displayName,
      kind: 'human',
      role: user.isOwner ? 'admin' : user.role,
      installationOwner: user.isOwner,
      ...(user.personId ? { personId: user.personId } : {}),
      ...(effectiveLogin ? { personLogin: effectiveLogin } : {}),
    },
  };
}

export type SessionState = {
  readonly principal: Principal | null;
  readonly claimed: boolean;
  readonly gatewayUnlinked: boolean;
};

export async function readSessionState(
  request: Request,
  deps: GatewayDeps,
): Promise<SessionState> {
  const authentication = await authenticateRequest(request, deps);
  const principal =
    authentication.kind === 'authenticated' ? authentication.principal : null;
  return {
    principal,
    claimed: await isClaimed(deps),
    gatewayUnlinked: authentication.kind === 'forbidden',
  };
}

export function assertedGatewayIdentity(
  deps: GatewayDeps,
  request: Request,
): AuthResult<string> {
  const subject =
    deps.gateway === null ? null : gatewaySubject(request, deps.gateway);
  if (deps.gateway === null || subject === null) {
    return authFailed(
      'GATEWAY_ASSERTION_MISSING',
      'the trusted Gateway did not supply an identity to link on this request',
    );
  }

  return authOk(gatewayIdentityKey(deps.gateway, subject));
}
