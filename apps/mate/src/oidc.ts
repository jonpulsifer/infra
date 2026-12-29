export interface ProxyAuthConfig {
  readonly issuer: string;
  readonly audience: string;
  readonly subject: string;
  readonly jwksFile?: string | null;
}

export interface ProxyTokenVerifier {
  verify(bearer: string | null): Promise<boolean>;
}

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
    const parsed: unknown = JSON.parse(await Bun.file(filePath).text());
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

export class OidcTokenVerifier implements ProxyTokenVerifier {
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
    const issuer = config.issuer.replace(/\/+$/, '');
    if (issuer) {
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
    if (!audiences.includes(this.#config.audience)) return false;
    if (this.#singleAudience && audiences.length !== 1) return false;
    if (claims.sub !== this.#config.subject) return false;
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
