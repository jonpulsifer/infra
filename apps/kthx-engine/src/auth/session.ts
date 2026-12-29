import { and, desc, eq, gt } from 'drizzle-orm';
import type {
  Clock,
  Principal,
  PrincipalKind,
  PrincipalRole,
} from '../commands/types.ts';
import type { Database } from '../db/client.ts';
import { credentials, sessions, users } from '../db/schema.ts';
import {
  type ChallengePurpose,
  issueChallenge,
  spendChallenge,
} from './challenge.ts';
import { type AuthDeps, type AuthResult, authFailed, authOk } from './types.ts';
import {
  base64urlDecode,
  base64urlEncode,
  isNewerSignCount,
  verifyAssertion,
} from './webauthn.ts';

export const SESSION_COOKIE = '__Host-kthx_session';

export const SESSION_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

export const SESSION_KINDS = ['browser', 'agent'] as const;
export type SessionKind = (typeof SESSION_KINDS)[number];

const PRINCIPAL_KIND = {
  browser: 'human',
  agent: 'agent',
} as const satisfies Record<SessionKind, PrincipalKind>;

export const AGENT_TOKEN_LIFETIME_MS = 90 * 24 * 60 * 60 * 1000;

export interface SessionStore {
  readonly db: Database;
  readonly clock: Clock;
}

const TOKEN_BYTES = 32;

export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(token),
  );
  return base64urlEncode(new Uint8Array(digest));
}

function cookieHeader(name: string, value: string, maxAge: number): string {
  return [
    `${name}=${value}`,
    'Path=/',
    'HttpOnly',
    'Secure',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ].join('; ');
}

export function sessionCookie(token: string): string {
  return cookieHeader(SESSION_COOKIE, token, SESSION_LIFETIME_MS / 1000);
}

export function clearedSessionCookies(): readonly string[] {
  return [cookieHeader(SESSION_COOKIE, '', 0)];
}

function cookieOf(request: Request, name: string): string | null {
  const header = request.headers.get('cookie');
  if (header === null) return null;
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) {
      const value = rest.join('=');
      return value === '' ? null : value;
    }
  }
  return null;
}

export function sessionTokenOf(request: Request): string | null {
  return cookieOf(request, SESSION_COOKIE);
}

export interface AgentTokenScope {
  readonly role?: PrincipalRole;
  readonly allowedApps?: readonly string[];
  readonly allowedCommands?: readonly string[];
}

export interface OpenedSession {
  readonly token: string;
  readonly principal: Principal;
}

type SessionUser = Pick<Principal, 'id' | 'displayName'> & {
  readonly personId?: string | null;
  readonly login?: string | null;
  readonly personLogin?: string | null;
  readonly userRole?: 'admin' | 'member' | null;
  readonly isOwner?: boolean | null;
  readonly role?: PrincipalRole | null;
  readonly allowedApps?: readonly string[] | null;
  readonly allowedCommands?: readonly string[] | null;
};

function sessionPrincipal(user: SessionUser, kind: SessionKind): Principal {
  const effectiveLogin = user.login ?? user.personLogin ?? null;
  const owner = user.isOwner === true;
  const humanRole: 'admin' | 'member' =
    owner || user.userRole === 'admin' ? 'admin' : 'member';
  return {
    id: user.id,
    displayName: user.displayName,
    kind: PRINCIPAL_KIND[kind],
    ...(kind === 'browser'
      ? {
          role: humanRole,
          installationOwner: owner,
          ...(user.personId ? { personId: user.personId } : {}),
          ...(effectiveLogin ? { personLogin: effectiveLogin } : {}),
        }
      : {}),
    ...(kind === 'agent' && user.role ? { role: user.role } : {}),
    ...(kind === 'agent' && user.allowedApps && user.allowedApps.length > 0
      ? { allowedApps: user.allowedApps }
      : {}),
    ...(kind === 'agent' &&
    user.allowedCommands &&
    user.allowedCommands.length > 0
      ? { allowedCommands: user.allowedCommands }
      : {}),
  };
}

async function mint(
  deps: SessionStore,
  user: SessionUser,
  kind: SessionKind,
  lifetimeMs: number,
  scope?: AgentTokenScope,
): Promise<OpenedSession & { readonly expiresAt: Date }> {
  const token = base64urlEncode(
    crypto.getRandomValues(new Uint8Array(TOKEN_BYTES)),
  );
  const now = deps.clock.now();
  const expiresAt = new Date(now.getTime() + lifetimeMs);
  const allowedApps =
    scope?.allowedApps && scope.allowedApps.length > 0
      ? [...scope.allowedApps]
      : null;
  const allowedCommands =
    scope?.allowedCommands && scope.allowedCommands.length > 0
      ? [...scope.allowedCommands]
      : null;
  const role = scope?.role ?? null;

  await deps.db.insert(sessions).values({
    userId: user.id,
    tokenHash: await hashToken(token),
    kind,
    role,
    allowedApps,
    allowedCommands,
    createdAt: now,
    expiresAt,
  });

  return {
    token,
    expiresAt,
    principal: sessionPrincipal(
      { ...user, role, allowedApps, allowedCommands },
      kind,
    ),
  };
}

export function openSession(
  deps: AuthDeps,
  user: SessionUser,
): Promise<OpenedSession> {
  return mint(deps, user, 'browser', SESSION_LIFETIME_MS);
}

export function openAgentToken(
  deps: SessionStore,
  user: { id: string; displayName: string },
  scope?: AgentTokenScope,
): Promise<OpenedSession & { readonly expiresAt: Date }> {
  return mint(deps, user, 'agent', AGENT_TOKEN_LIFETIME_MS, scope);
}

async function resolveRow(
  deps: SessionStore,
  token: string,
  kind: SessionKind,
): Promise<{ sessionId: string; principal: Principal } | null> {
  const [row] = await deps.db
    .select({
      sessionId: sessions.id,
      id: users.id,
      displayName: users.displayName,
      personId: users.personId,
      login: users.login,
      personLogin: users.ownerLogin,
      userRole: users.role,
      isOwner: users.isOwner,
      disabledAt: users.disabledAt,
      role: sessions.role,
      allowedApps: sessions.allowedApps,
      allowedCommands: sessions.allowedCommands,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(
      and(
        eq(sessions.tokenHash, await hashToken(token)),
        eq(sessions.kind, kind),
        gt(sessions.expiresAt, deps.clock.now()),
      ),
    );

  if (row === undefined) return null;
  if (kind === 'browser' && row.disabledAt !== null) return null;
  return {
    sessionId: row.sessionId,
    principal: sessionPrincipal(row, kind),
  };
}

async function resolveToken(
  deps: SessionStore,
  token: string,
  kind: SessionKind,
): Promise<Principal | null> {
  const resolved = await resolveRow(deps, token, kind);
  return resolved === null ? null : resolved.principal;
}

export function bearerTokenOf(request: Request): string | null {
  const header = request.headers.get('authorization');
  if (header === null) return null;
  const [scheme, ...rest] = header.trim().split(/\s+/);
  if (scheme?.toLowerCase() !== 'bearer') return null;
  const value = rest.join(' ');
  return value === '' ? null : value;
}

export async function resolveSession(
  request: Request,
  deps: AuthDeps,
): Promise<Principal | null> {
  const token = sessionTokenOf(request);
  return token === null ? null : resolveToken(deps, token, 'browser');
}

export async function resolveAgentToken(
  request: Request,
  deps: SessionStore,
): Promise<Principal | null> {
  const token = bearerTokenOf(request);
  if (token === null) return null;
  const resolved = await resolveRow(deps, token, 'agent');
  if (resolved === null) return null;
  await stampUse(deps, resolved.sessionId, request);
  return resolved.principal;
}

const IP_MAX = 45;
const AGENT_MAX = 200;

function callerTrace(request: Request): {
  ip: string | null;
  agent: string | null;
} {
  const clip = (value: string | null | undefined, max: number) => {
    const trimmed = value?.trim();
    return trimmed ? trimmed.slice(0, max) : null;
  };
  return {
    ip: clip(request.headers.get('x-forwarded-for')?.split(',')[0], IP_MAX),
    agent: clip(request.headers.get('user-agent'), AGENT_MAX),
  };
}

async function stampUse(
  deps: SessionStore,
  sessionId: string,
  request: Request,
): Promise<void> {
  const { ip, agent } = callerTrace(request);
  await deps.db
    .update(sessions)
    .set({ lastUsedAt: deps.clock.now(), lastUsedIp: ip, lastUsedAgent: agent })
    .where(eq(sessions.id, sessionId));
}

export interface AgentTokenRow {
  readonly id: string;
  readonly role: PrincipalRole | null;
  readonly allowedApps: readonly string[] | null;
  readonly allowedCommands: readonly string[] | null;
  readonly createdAt: Date;
  readonly expiresAt: Date;
  readonly lastUsedAt: Date | null;
  readonly lastUsedIp: string | null;
  readonly lastUsedAgent: string | null;
}

export async function listAgentTokens(
  deps: SessionStore,
  userId: string,
): Promise<readonly AgentTokenRow[]> {
  return deps.db
    .select({
      id: sessions.id,
      role: sessions.role,
      allowedApps: sessions.allowedApps,
      allowedCommands: sessions.allowedCommands,
      createdAt: sessions.createdAt,
      expiresAt: sessions.expiresAt,
      lastUsedAt: sessions.lastUsedAt,
      lastUsedIp: sessions.lastUsedIp,
      lastUsedAgent: sessions.lastUsedAgent,
    })
    .from(sessions)
    .where(and(eq(sessions.userId, userId), eq(sessions.kind, 'agent')))
    .orderBy(desc(sessions.createdAt));
}

export async function revokeAgentToken(
  deps: SessionStore,
  userId: string,
  id: string,
): Promise<boolean> {
  const gone = await deps.db
    .delete(sessions)
    .where(
      and(
        eq(sessions.id, id),
        eq(sessions.userId, userId),
        eq(sessions.kind, 'agent'),
      ),
    )
    .returning({ id: sessions.id });
  return gone.length > 0;
}

export async function closeSession(
  request: Request,
  deps: AuthDeps,
): Promise<void> {
  const token = cookieOf(request, SESSION_COOKIE);
  if (token === null) return;
  await deps.db
    .delete(sessions)
    .where(
      and(
        eq(sessions.tokenHash, await hashToken(token)),
        eq(sessions.kind, 'browser'),
      ),
    );
}

export async function endSession(
  request: Request,
  deps: AuthDeps,
): Promise<readonly string[]> {
  await closeSession(request, deps);
  return clearedSessionCookies();
}

export async function isClaimed(deps: AuthDeps): Promise<boolean> {
  const [ownerCred] = await deps.db
    .select({ id: credentials.id })
    .from(credentials)
    .innerJoin(users, eq(credentials.userId, users.id))
    .where(
      and(eq(users.isOwner, true), eq(credentials.rpId, deps.relyingParty.id)),
    )
    .limit(1);
  return ownerCred !== undefined;
}

export interface SignInChallenge {
  readonly challenge: string;
  readonly rpId: string;
}

export async function beginSignIn(
  deps: AuthDeps,
): Promise<AuthResult<SignInChallenge>> {
  const [enrolled] = await deps.db
    .select({ id: credentials.id })
    .from(credentials)
    .where(eq(credentials.rpId, deps.relyingParty.id))
    .limit(1);
  if (enrolled === undefined) {
    return authFailed(
      'NOT_ENROLLED',
      'nobody has enrolled a passkey on this installation yet — claim it first',
    );
  }

  return authOk({
    challenge: await issueChallenge(deps, 'sign_in'),
    rpId: deps.relyingParty.id,
  });
}

export interface SignInResponse {
  readonly credentialId: string;
  readonly authenticatorData: string;
  readonly clientDataJSON: string;
  readonly signature: string;
}

export async function verifyPasskeyAssertion(
  deps: AuthDeps,
  response: SignInResponse,
  {
    purpose,
    userId = null,
    unknownChallengeMessage,
  }: {
    readonly purpose: ChallengePurpose;
    readonly userId?: string | null;
    readonly unknownChallengeMessage: string;
  },
): Promise<AuthResult<Principal>> {
  const clientData = readChallenge(response.clientDataJSON);
  if (
    clientData === null ||
    !(await spendChallenge(deps, clientData, purpose, userId))
  ) {
    return authFailed('CHALLENGE_UNKNOWN', unknownChallengeMessage);
  }

  const [credential] = await deps.db
    .select()
    .from(credentials)
    .where(
      and(
        eq(credentials.credentialId, response.credentialId),
        eq(credentials.rpId, deps.relyingParty.id),
      ),
    );

  if (
    credential === undefined ||
    (userId !== null && credential.userId !== userId)
  ) {
    return authFailed(
      'CREDENTIAL_UNKNOWN',
      'that passkey is not enrolled on this installation',
    );
  }

  const verdict = await verifyAssertion({
    credential: {
      publicKey: credential.publicKey,
      algorithm: credential.algorithm,
    },
    authenticatorData: response.authenticatorData,
    clientDataJSON: response.clientDataJSON,
    signature: response.signature,
    expected: {
      challenge: clientData,
      origin: deps.relyingParty.origin,
      rpId: deps.relyingParty.id,
    },
  });

  if (!verdict.ok) {
    return authFailed(
      'CEREMONY_REFUSED',
      'that passkey did not sign what this installation asked it to',
      verdict.rejection,
    );
  }

  if (!isNewerSignCount(credential.signCount, verdict.signCount)) {
    return authFailed(
      'CEREMONY_REFUSED',
      'that passkey reported a counter that went backwards, which means it has been cloned',
      'SIGNATURE_INVALID',
    );
  }

  const now = deps.clock.now();
  await deps.db
    .update(credentials)
    .set({ signCount: verdict.signCount, lastUsedAt: now })
    .where(eq(credentials.id, credential.id));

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
    .where(eq(users.id, credential.userId));

  if (user === undefined) {
    return authFailed(
      'CREDENTIAL_UNKNOWN',
      'that passkey has no account behind it',
    );
  }
  if (user.disabledAt !== null) {
    return authFailed('ACCOUNT_DISABLED', 'this account has been disabled');
  }
  const effectiveLogin = user.login ?? user.ownerLogin;
  return authOk({
    id: user.id,
    displayName: user.displayName,
    role: user.isOwner ? 'admin' : user.role,
    installationOwner: user.isOwner,
    ...(user.personId ? { personId: user.personId } : {}),
    ...(effectiveLogin ? { personLogin: effectiveLogin } : {}),
  });
}

export async function completeSignIn(
  deps: AuthDeps,
  response: SignInResponse,
): Promise<AuthResult<OpenedSession>> {
  const verified = await verifyPasskeyAssertion(deps, response, {
    purpose: 'sign_in',
    unknownChallengeMessage:
      'that sign-in was not one this installation had open — try again',
  });
  if (!verified.ok) return verified;
  const p = verified.value;
  return authOk(
    await openSession(deps, {
      id: p.id,
      displayName: p.displayName,
      personId: p.personId ?? null,
      login: p.personLogin ?? null,
      personLogin: p.personLogin ?? null,
      userRole: p.role === 'admin' ? 'admin' : 'member',
      isOwner: p.installationOwner === true,
    }),
  );
}

export function readChallenge(clientDataJSON: string): string | null {
  const bytes = base64urlDecode(clientDataJSON);
  if (bytes === null) return null;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (typeof parsed !== 'object' || parsed === null) return null;
    const challenge = (parsed as { challenge?: unknown }).challenge;
    return typeof challenge === 'string' ? challenge : null;
  } catch {
    return null;
  }
}
