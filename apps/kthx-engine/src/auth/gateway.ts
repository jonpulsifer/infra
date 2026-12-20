import { and, eq, ne } from 'drizzle-orm';
import type { Principal } from '../commands/types.ts';
import type { GatewayAuthConfig } from '../config/manifest.ts';
import { users } from '../db/schema.ts';
import { COMMAND_PATH_PREFIX } from '../web/command-path.ts';
import { ATTEMPT_LOG_TEXT_PATH, STREAM_PATHS } from '../web/stream-path.ts';
import { UPLOAD_PATH } from '../web/upload-path.ts';
import {
  authenticateProxyRequest,
  PROXY_PERSON_LOGIN_HEADER,
  PROXY_PRINCIPAL_KIND_HEADER,
  type ProxyAuthenticator,
} from './proxy.ts';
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
  readonly proxy?: ProxyAuthenticator | null;
  readonly crewProxy?: ProxyAuthenticator | null;
  readonly ownerSignInUrl?: string;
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

function isProxiedOwner(principal: Principal, login: string): boolean {
  return (
    principal.kind === 'human' &&
    !!principal.personId &&
    principal.role === 'admin' &&
    principal.personLogin === login
  );
}

function isCrewConsoleRequest(request: Request): boolean {
  const { host, pathname } = new URL(request.url);
  if (
    host !== 'crew.kthx.dev' ||
    request.headers.get('X-Kthx-Crew-Session') !== '1' ||
    !request.headers.get(PROXY_PERSON_LOGIN_HEADER)?.trim() ||
    request.headers.has(PROXY_PRINCIPAL_KIND_HEADER)
  )
    return false;
  if (request.method === 'GET') {
    return (
      pathname === '/internal/auth/session' ||
      pathname === ATTEMPT_LOG_TEXT_PATH ||
      STREAM_PATHS.some((path) => pathname === path)
    );
  }
  return (
    request.method === 'POST' &&
    (pathname === UPLOAD_PATH ||
      (pathname.startsWith(`${COMMAND_PATH_PREFIX}/`) &&
        /^[a-zA-Z0-9]+$/.test(pathname.slice(COMMAND_PATH_PREFIX.length + 1))))
  );
}

export async function authenticateRequest(
  request: Request,
  deps: GatewayDeps,
): Promise<RequestAuthentication> {
  const proxied = await authenticateProxyRequest(request, deps.proxy);
  if (
    proxied?.kind === 'forbidden' &&
    deps.crewProxy &&
    isCrewConsoleRequest(request)
  ) {
    const crew = await authenticateProxyRequest(request, deps.crewProxy);
    if (crew?.kind === 'authenticated') {
      return {
        ...crew,
        principal: { ...crew.principal, installationOwner: false },
      };
    }
  }
  if (proxied !== null) {
    if (
      proxied.kind === 'authenticated' &&
      deps.owner &&
      isProxiedOwner(proxied.principal, deps.owner.login)
    ) {
      return {
        kind: 'authenticated',
        principal: {
          ...proxied.principal,
          id: deps.owner.id,
          installationOwner: true,
        },
      };
    }
    if (proxied.kind === 'authenticated' && deps.owner) {
      return {
        kind: 'authenticated',
        principal: { ...proxied.principal, installationOwner: false },
      };
    }
    return proxied;
  }

  const session = await resolveSession(request, deps);
  if (session !== null) {
    return { kind: 'authenticated', principal: session };
  }

  if (deps.gateway === null) return { kind: 'anonymous' };
  const subject = gatewaySubject(request, deps.gateway);
  if (subject === null) return { kind: 'anonymous' };

  const [user] = await deps.db
    .select({ id: users.id, displayName: users.displayName })
    .from(users)
    .where(
      eq(users.gatewayIdentity, gatewayIdentityKey(deps.gateway, subject)),
    );

  return user === undefined
    ? {
        kind: 'forbidden',
        message:
          'that Gateway identity is not linked to the operator on this installation',
      }
    : {
        kind: 'authenticated',
        principal: {
          id: user.id,
          displayName: user.displayName,
          kind: 'human',
        },
      };
}

export type SessionState = {
  readonly principal: Principal | null;
  readonly claimed: boolean;
  readonly gatewayUnlinked: boolean;
  readonly crewSignIn?: boolean;
  readonly ownerSignInUrl?: string;
};

export async function readSessionState(
  request: Request,
  deps: GatewayDeps,
): Promise<SessionState> {
  const authentication = await authenticateRequest(request, deps);

  const principal =
    authentication.kind === 'authenticated' ? authentication.principal : null;
  const crewSignIn =
    !!principal?.personId && request.headers.get('X-Kthx-Crew-Session') === '1';
  if (
    !crewSignIn &&
    deps.owner &&
    principal &&
    isProxiedOwner(principal, deps.owner.login)
  ) {
    await deps.db
      .update(users)
      .set({ displayName: principal.displayName })
      .where(
        and(
          eq(users.id, deps.owner.id),
          eq(users.ownerLogin, deps.owner.login),
          ne(users.displayName, principal.displayName),
        ),
      );
  }
  return {
    principal,
    claimed: await isClaimed(deps),
    gatewayUnlinked: authentication.kind === 'forbidden',
    ...(crewSignIn
      ? { crewSignIn: true }
      : deps.ownerSignInUrl
        ? { ownerSignInUrl: deps.ownerSignInUrl }
        : {}),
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
