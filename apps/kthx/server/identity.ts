import { base64urlDecode } from '@repo/archive/bytes';
import type { Config } from './env.ts';

const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
const SKEW_MS = 60_000;
const MAX_TOKEN_BYTES = 8192;
const REFETCH_FLOOR_MS = 5 * 60_000;
const FALLBACK_MAX_AGE_MS = 60 * 60_000;
const JWKS_TIMEOUT_MS = 5_000;

export const GOOGLE_JWKS = 'https://www.googleapis.com/oauth2/v3/certs';

type SigningAlg = 'RS256' | 'ES384';

interface KeyEntry {
  readonly alg: SigningAlg;
  readonly key: CryptoKey;
}

interface Keys {
  readonly url: string;
  readonly byKid: ReadonlyMap<string, KeyEntry>;
  readonly at: number;
  readonly until: number;
}

let keys: Keys | null = null;
let fetching: Promise<Keys> | null = null;

const RS256 = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } as const;
const ES384_IMPORT = { name: 'ECDSA', namedCurve: 'P-384' } as const;
const ES384_VERIFY = { name: 'ECDSA', hash: 'SHA-384' } as const;

export function looksLikeJwt(token: string): boolean {
  return token.length <= MAX_TOKEN_BYTES && token.split('.').length === 3;
}

export async function verifyIdToken(
  token: string,
  config: Pick<Config, 'idAudiences' | 'jwksUrl'>,
): Promise<string | null> {
  if (config.idAudiences.length === 0 || !looksLikeJwt(token)) return null;
  const [head = '', body = '', signature = ''] = token.split('.');
  const header = decodeJson(head);
  const payload = decodeJson(body);
  const bytes = base64urlDecode(signature);
  if (header === null || payload === null || bytes === null) return null;
  if (
    (header.alg !== 'RS256' && header.alg !== 'ES384') ||
    typeof header.kid !== 'string'
  ) {
    return null;
  }

  const entry = await keyFor(header.kid, config.jwksUrl);
  if (entry === null || entry.alg !== header.alg) return null;
  const signed = new TextEncoder().encode(`${head}.${body}`);
  const algorithm = header.alg === 'ES384' ? ES384_VERIFY : RS256;
  if (!(await crypto.subtle.verify(algorithm, entry.key, bytes, signed))) {
    return null;
  }
  return emailOf(payload, config.idAudiences);
}

function emailOf(
  payload: Record<string, unknown>,
  audiences: readonly string[],
): string | null {
  const now = Date.now();
  const { iss, aud, exp, email } = payload;
  if (typeof iss !== 'string' || !ISSUERS.has(iss)) return null;
  const named = (Array.isArray(aud) ? aud : [aud]).some(
    (one) => typeof one === 'string' && audiences.includes(one),
  );
  if (!named) return null;
  if (typeof exp !== 'number' || exp * 1000 + SKEW_MS <= now) return null;
  if (typeof payload.iat === 'number' && payload.iat * 1000 - SKEW_MS > now) {
    return null;
  }
  if ('email_verified' in payload && payload.email_verified !== true) {
    return null;
  }
  if (typeof email !== 'string' || email === '') return null;
  return email.trim().toLowerCase();
}

function decodeJson(part: string): Record<string, unknown> | null {
  const bytes = base64urlDecode(part);
  if (bytes === null) return null;
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function keyFor(kid: string, url: string): Promise<KeyEntry | null> {
  const held = await currentKeys(url, false);
  const key = held.byKid.get(kid);
  if (key !== undefined) return key;
  if (Date.now() - held.at < REFETCH_FLOOR_MS) return null;
  return (await currentKeys(url, true)).byKid.get(kid) ?? null;
}

async function currentKeys(url: string, force: boolean): Promise<Keys> {
  const held = keys?.url === url ? keys : null;
  if (!force && held !== null && Date.now() < held.until) return held;
  fetching ??= fetchKeys(url)
    .then((fresh) => {
      keys = fresh;
      return fresh;
    })
    .finally(() => {
      fetching = null;
    });
  try {
    return await fetching;
  } catch (cause) {
    if (held !== null) return held;
    throw cause;
  }
}

async function fetchKeys(url: string): Promise<Keys> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(JWKS_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`the jwks answered ${response.status}`);
  const body = (await response.json()) as { keys?: unknown };
  const byKid = new Map<string, KeyEntry>();
  for (const entry of Array.isArray(body.keys) ? body.keys : []) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { kid, kty, n, e, crv, x, y, alg } = entry as Record<string, unknown>;
    if (typeof kid !== 'string') continue;
    if (kty === 'RSA') {
      if (typeof n !== 'string' || typeof e !== 'string') continue;
      if (alg !== undefined && alg !== 'RS256') continue;
      byKid.set(kid, {
        alg: 'RS256',
        key: await crypto.subtle.importKey(
          'jwk',
          { kty: 'RSA', n, e, alg: 'RS256', ext: true },
          RS256,
          false,
          ['verify'],
        ),
      });
    } else if (kty === 'EC' && crv === 'P-384') {
      if (typeof x !== 'string' || typeof y !== 'string') continue;
      if (alg !== undefined && alg !== 'ES384') continue;
      byKid.set(kid, {
        alg: 'ES384',
        key: await crypto.subtle.importKey(
          'jwk',
          { kty: 'EC', crv: 'P-384', x, y, alg: 'ES384', ext: true },
          ES384_IMPORT,
          false,
          ['verify'],
        ),
      });
    }
  }
  if (byKid.size === 0)
    throw new Error('the jwks carries no RS256 or ES384 key');
  const at = Date.now();
  return {
    url,
    byKid,
    at,
    until: at + maxAge(response.headers.get('cache-control')),
  };
}

function maxAge(header: string | null): number {
  const seconds = Number(/max-age\s*=\s*(\d+)/i.exec(header ?? '')?.[1]);
  return Number.isFinite(seconds) && seconds > 0
    ? seconds * 1000
    : FALLBACK_MAX_AGE_MS;
}
