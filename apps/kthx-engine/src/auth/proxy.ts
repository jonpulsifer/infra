import type { PrincipalRole } from '../commands/types.ts';
import type { RequestAuthentication } from './types.ts';

export const PROXY_AUTH_HEADER = 'x-kthx-proxy-auth';
export const PROXY_PERSON_ID_HEADER = 'x-kthx-person-id';
export const PROXY_PERSON_NAME_HEADER = 'x-kthx-person-name';
export const PROXY_PERSON_LOGIN_HEADER = 'x-kthx-person-login';
export const PROXY_ROLE_HEADER = 'x-kthx-role';
export const PROXY_OWNER_LOGIN_HEADER = 'x-kthx-owner-login';
export const PROXY_PRINCIPAL_KIND_HEADER = 'x-kthx-principal-kind';
export const PROXY_ENGINE_ROLE_HEADER = 'x-kthx-engine-role';
export const PROXY_ENGINE_APPS_HEADER = 'x-kthx-engine-apps';
export const PROXY_ENGINE_COMMANDS_HEADER = 'x-kthx-engine-commands';
export const PROXY_ENGINE_DISCOVERY_HEADER = 'x-kthx-engine-discovery';

const KEYS_TTL_MS = 60 * 60 * 1000;
const KEYS_STALE_MS = 24 * 60 * 60 * 1000;
const KID_RELOAD_MS = 60 * 1000;
const FAILED_RELOAD_MS = 10 * 1000;
const FETCH_MS = 5000;
const MAX_ISSUER_BYTES = 64 * 1024;
const SKEW_SECONDS = 30;

const RS256 = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } as const;
const ES384_IMPORT = { name: 'ECDSA', namedCurve: 'P-384' } as const;
const ES384_VERIFY = { name: 'ECDSA', hash: 'SHA-384' } as const;

type SigningAlg = 'RS256' | 'ES384';

interface SigningKey {
  readonly alg: SigningAlg;
  readonly key: CryptoKey;
}

export interface ProxyAuthConfig {
  readonly issuer: string | readonly string[];
  readonly audience: string;
  readonly subject: string | readonly string[];
  readonly jwksFile?: string | null;
}

export interface ProxyAuthenticator {
  verify(bearer: string | null): Promise<boolean>;
}

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

class IssuerKeyCache {
  readonly #issuer: string;
  readonly #fetch: FetchFn;
  readonly #now: () => number;
  readonly #jwksFile: string | null;
  #keys: Map<string, SigningKey> | null = null;
  #loadedAt = Number.NEGATIVE_INFINITY;
  #retryAt = Number.NEGATIVE_INFINITY;
  #kidReloadAt = Number.NEGATIVE_INFINITY;
  #loading: Promise<void> | null = null;

  constructor(
    issuer: string,
    fetch: FetchFn,
    now: () => number,
    jwksFile: string | null = null,
  ) {
    this.#issuer = issuer;
    this.#fetch = fetch;
    this.#now = now;
    this.#jwksFile = jwksFile;
  }

  async keyFor(kid: string): Promise<SigningKey | null> {
    let keys = await this.#current();
    if (keys === null) return null;
    if (!keys.has(kid) && this.#now() - this.#kidReloadAt >= KID_RELOAD_MS) {
      this.#kidReloadAt = this.#now();
      await this.#load();
      keys = this.#usable();
      if (keys === null) return null;
    }
    return keys.get(kid) ?? null;
  }

  async #current(): Promise<Map<string, SigningKey> | null> {
    const now = this.#now();
    const held = this.#usable();
    const due = held === null || now - this.#loadedAt >= KEYS_TTL_MS;
    if (due && (this.#loading !== null || now >= this.#retryAt)) {
      const load = this.#load();
      if (held === null) await load;
    }
    return this.#usable();
  }

  #usable(): Map<string, SigningKey> | null {
    if (this.#keys !== null && this.#now() - this.#loadedAt >= KEYS_STALE_MS) {
      this.#keys = null;
    }
    return this.#keys;
  }

  #load(): Promise<void> {
    this.#loading ??= this.#read()
      .then(
        (keys) => {
          this.#keys = keys;
          this.#loadedAt = this.#now();
        },
        () => {
          this.#retryAt = this.#now() + FAILED_RELOAD_MS;
        },
      )
      .finally(() => {
        this.#loading = null;
      });
    return this.#loading;
  }

  async #read(): Promise<Map<string, SigningKey>> {
    const jwks = await this.#loadJwks().catch(async (cause) => {
      if (this.#jwksFile) {
        return this.#readLocalJwks(this.#jwksFile);
      }
      throw cause;
    });
    const keys = await importJwks(jwks);
    if (keys.size === 0) {
      throw new Error('JWKS has no usable keys');
    }
    return keys;
  }

  async #loadJwks(): Promise<Record<string, unknown>> {
    const issuer = this.#issuer;
    const discovery = await this.#json(
      `${issuer}/.well-known/openid-configuration`,
    );
    if (discovery.issuer !== issuer || typeof discovery.jwks_uri !== 'string') {
      throw new Error('invalid discovery document');
    }
    const jwksUri = new URL(discovery.jwks_uri);
    if (jwksUri.origin !== new URL(issuer).origin) {
      throw new Error('jwks_uri origin mismatch');
    }
    return this.#json(jwksUri.href);
  }

  async #readLocalJwks(filePath: string): Promise<Record<string, unknown>> {
    const text = await Bun.file(filePath).text();
    const parsed: unknown = JSON.parse(text);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      throw new Error('local JWKS is not an object');
    }
    return parsed as Record<string, unknown>;
  }

  async #json(url: string): Promise<Record<string, unknown>> {
    const response = await this.#fetch(url, {
      signal: AbortSignal.timeout(FETCH_MS),
      redirect: 'error',
      headers: { accept: 'application/json' },
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`HTTP ${response.status}`);
    }
    const buf = await response.arrayBuffer();
    if (buf.byteLength > MAX_ISSUER_BYTES) {
      throw new Error('OIDC response too large');
    }
    const parsed: unknown = JSON.parse(new TextDecoder().decode(buf));
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      throw new Error('OIDC response is not an object');
    }
    return parsed as Record<string, unknown>;
  }
}

export class OidcProxyVerifier implements ProxyAuthenticator {
  readonly #config: ProxyAuthConfig;
  readonly #singleAudience: boolean;
  readonly #issuers = new Map<string, IssuerKeyCache>();
  readonly #now: () => number;

  constructor(
    config: ProxyAuthConfig,
    options: {
      fetch?: FetchFn;
      now?: () => number;
      singleAudience?: boolean;
    } = {},
  ) {
    this.#config = config;
    this.#singleAudience = options.singleAudience ?? false;
    const fetchFn: FetchFn =
      options.fetch ?? ((input, init) => fetch(input, init));
    this.#now = options.now ?? Date.now;
    const list = Array.isArray(config.issuer) ? config.issuer : [config.issuer];
    for (const raw of list) {
      const issuer = raw.replace(/\/+$/, '');
      if (!issuer || this.#issuers.has(issuer)) continue;
      this.#issuers.set(
        issuer,
        new IssuerKeyCache(issuer, fetchFn, this.#now, config.jwksFile ?? null),
      );
    }
  }

  async verify(bearer: string | null): Promise<boolean> {
    if (!bearer) return false;
    const parts = bearer.split('.');
    if (parts.length !== 3) return false;
    const [head, body, signature] = parts as [string, string, string];
    const header = parseJsonSegment(head);
    const claims = parseJsonSegment(body);
    const sig = decodeBase64Url(signature);
    if (header === null || claims === null || sig === null) return false;
    if (
      (header.alg !== 'RS256' && header.alg !== 'ES384') ||
      typeof header.kid !== 'string' ||
      typeof claims.iss !== 'string'
    ) {
      return false;
    }

    const cache = this.#issuers.get(claims.iss);
    if (cache === undefined) return false;

    const entry = await cache.keyFor(header.kid);
    if (entry === null || entry.alg !== header.alg) return false;

    const signed = new TextEncoder().encode(`${head}.${body}`);
    const alg = header.alg === 'ES384' ? ES384_VERIFY : RS256;
    const verified = await crypto.subtle
      .verify(alg, entry.key, sig, signed)
      .catch(() => false);
    if (!verified) return false;

    const now = this.#now() / 1000;
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    const allowedSubjects = Array.isArray(this.#config.subject)
      ? this.#config.subject
      : [this.#config.subject];
    if (!audiences.includes(this.#config.audience)) return false;
    if (this.#singleAudience && audiences.length !== 1) return false;
    if (
      typeof claims.sub !== 'string' ||
      !allowedSubjects.includes(claims.sub)
    ) {
      return false;
    }
    if (typeof claims.exp !== 'number' || claims.exp <= now - SKEW_SECONDS) {
      return false;
    }
    if (
      claims.nbf !== undefined &&
      (typeof claims.nbf !== 'number' || claims.nbf > now + SKEW_SECONDS)
    ) {
      return false;
    }
    return true;
  }
}

export async function authenticateProxyRequest(
  request: Request,
  verifier: ProxyAuthenticator | null | undefined,
): Promise<RequestAuthentication | null> {
  const authHeader = request.headers.get(PROXY_AUTH_HEADER)?.trim();
  if (!authHeader) return null;

  if (!verifier) {
    return {
      kind: 'forbidden',
      message: 'proxy authentication is not configured on this installation',
    };
  }

  const bearer = authHeader.startsWith('Bearer ')
    ? authHeader.slice('Bearer '.length).trim()
    : null;
  if (!(await verifier.verify(bearer))) {
    return {
      kind: 'forbidden',
      message: 'the proxy credential was refused',
    };
  }

  const personId = request.headers.get(PROXY_PERSON_ID_HEADER)?.trim();
  const personName = Buffer.from(
    request.headers.get(PROXY_PERSON_NAME_HEADER) ?? '',
    'latin1',
  )
    .toString('utf8')
    .trim();
  const personLogin =
    request.headers.get(PROXY_PERSON_LOGIN_HEADER)?.trim().toLowerCase() ||
    undefined;
  const rawRole = request.headers.get(PROXY_ROLE_HEADER)?.trim();
  const role: PrincipalRole | null =
    rawRole === 'admin' || rawRole === 'member' ? rawRole : null;

  if (!personId || !personName || role === null) {
    return {
      kind: 'forbidden',
      message: 'the proxy request is missing verified identity headers',
    };
  }

  return {
    kind: 'authenticated',
    principal: {
      id: personId,
      displayName: personName,
      kind: 'human',
      role,
      personId,
      ...(personLogin ? { personLogin } : {}),
    },
  };
}

const VALID_ENGINE_ROLES = new Set<PrincipalRole>([
  'admin',
  'member',
  'deployer',
  'viewer',
  'none',
]);

function parseScopeList(raw: string | null): readonly string[] | undefined {
  if (!raw) return undefined;
  const items = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return items.length > 0 ? items : undefined;
}

export async function authenticateAgentProxyRequest(
  request: Request,
  verifier: ProxyAuthenticator | null | undefined,
): Promise<RequestAuthentication | null> {
  const authHeader = request.headers.get(PROXY_AUTH_HEADER)?.trim();
  if (!authHeader) return null;

  if (!verifier) {
    return {
      kind: 'forbidden',
      message:
        'agent proxy authentication is not configured on this installation',
    };
  }

  const bearer = authHeader.startsWith('Bearer ')
    ? authHeader.slice('Bearer '.length).trim()
    : null;
  if (!(await verifier.verify(bearer))) {
    return {
      kind: 'forbidden',
      message: 'the agent proxy credential was refused',
    };
  }

  const principalKind = request.headers
    .get(PROXY_PRINCIPAL_KIND_HEADER)
    ?.trim();
  const ownerLogin = request.headers
    .get(PROXY_OWNER_LOGIN_HEADER)
    ?.trim()
    .toLowerCase();
  if (principalKind !== 'agent' || !ownerLogin) {
    return {
      kind: 'forbidden',
      message:
        'the agent proxy request is missing verified agent identity headers',
    };
  }

  const rawRole = request.headers.get(PROXY_ENGINE_ROLE_HEADER)?.trim();
  const role: PrincipalRole = rawRole ? (rawRole as PrincipalRole) : 'viewer';
  if (!VALID_ENGINE_ROLES.has(role)) {
    return {
      kind: 'forbidden',
      message: 'the agent proxy request specified an invalid engine role',
    };
  }

  const allowedApps = parseScopeList(
    request.headers.get(PROXY_ENGINE_APPS_HEADER),
  );
  const allowedCommands = parseScopeList(
    request.headers.get(PROXY_ENGINE_COMMANDS_HEADER),
  );
  const discovery =
    request.headers.get(PROXY_ENGINE_DISCOVERY_HEADER)?.trim() === '1';

  return {
    kind: 'authenticated',
    principal: {
      id: ownerLogin,
      displayName: ownerLogin,
      kind: 'agent',
      role,
      personLogin: ownerLogin,
      ...(allowedApps ? { allowedApps } : {}),
      ...(allowedCommands ? { allowedCommands } : {}),
      ...(discovery ? { discovery: true } : {}),
    },
  };
}

async function importJwks(
  jwks: Record<string, unknown>,
): Promise<Map<string, SigningKey>> {
  const keys = new Map<string, SigningKey>();
  for (const jwk of Array.isArray(jwks.keys) ? jwks.keys : []) {
    if (typeof jwk !== 'object' || jwk === null) continue;
    const { kty, kid, alg, use, n, e, crv, x, y } = jwk as Record<
      string,
      unknown
    >;
    if (typeof kid !== 'string') continue;
    if (use !== undefined && use !== 'sig') continue;
    if (kty === 'RSA') {
      if (alg !== undefined && alg !== 'RS256') continue;
      if (typeof n !== 'string' || typeof e !== 'string') continue;
      const imported = await crypto.subtle
        .importKey('jwk', { kty, n, e }, RS256, false, ['verify'])
        .catch(() => null);
      if (imported !== null) keys.set(kid, { alg: 'RS256', key: imported });
    } else if (kty === 'EC' && crv === 'P-384') {
      if (alg !== undefined && alg !== 'ES384') continue;
      if (typeof x !== 'string' || typeof y !== 'string') continue;
      const imported = await crypto.subtle
        .importKey('jwk', { kty, crv, x, y }, ES384_IMPORT, false, ['verify'])
        .catch(() => null);
      if (imported !== null) keys.set(kid, { alg: 'ES384', key: imported });
    }
  }
  return keys;
}

function parseJsonSegment(segment: string): Record<string, unknown> | null {
  const bytes = decodeBase64Url(segment);
  if (bytes === null) return null;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function decodeBase64Url(segment: string): Uint8Array<ArrayBuffer> | null {
  try {
    const buf = Buffer.from(segment, 'base64url');
    const out = new Uint8Array(new ArrayBuffer(buf.byteLength));
    out.set(buf);
    return out;
  } catch {
    return null;
  }
}
