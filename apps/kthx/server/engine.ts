import { type Bytes, base64urlDecode } from '@repo/archive/bytes';
import type { SQL } from 'bun';
import type { EngineConfig } from './env.ts';
import {
  bodyWithin,
  isJson,
  logCause,
  ok,
  problem,
  refuse,
  siteUrl,
} from './http.ts';
import { nameProblem } from './names.ts';
import {
  type Ctx,
  type EngineSite,
  listSitesForEngine,
  NAME_LOCK,
  report,
  siteForEngine,
} from './sites.ts';

export const KEYS_TTL_MS = 60 * 60 * 1000;
export const KEYS_STALE_MS = 24 * 60 * 60 * 1000;
export const KID_RELOAD_MS = 60 * 1000;
export const FAILED_RELOAD_MS = 10 * 1000;
export const RELOAD_WAIT_MS = 1000;
const FETCH_MS = 5000;
const MAX_ISSUER_BYTES = 64 * 1024;
const SKEW_SECONDS = 30;

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export type Verdict =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: 'NOT_ENGINE' | 'ISSUER_UNREACHABLE';
      readonly check: string;
      readonly claims?: Readonly<Record<'kid' | 'iss' | 'sub', unknown>>;
    };

const RS256 = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } as const;
const ES384_IMPORT = { name: 'ECDSA', namedCurve: 'P-384' } as const;
const ES384_VERIFY = { name: 'ECDSA', hash: 'SHA-384' } as const;

type EngineSigningAlg = 'RS256' | 'ES384';

interface EngineKey {
  readonly alg: EngineSigningAlg;
  readonly key: CryptoKey;
}

class IssuerKeys {
  readonly #issuer: string;
  readonly #fetch: Fetch;
  readonly #now: () => number;
  readonly #jwksFile: string | null;
  #keys: Map<string, EngineKey> | null = null;
  #loadedAt = Number.NEGATIVE_INFINITY;
  #retryAt = Number.NEGATIVE_INFINITY;
  #kidReloadAt = Number.NEGATIVE_INFINITY;
  #loading: Promise<void> | null = null;
  #failed = false;

  constructor(
    issuer: string,
    fetch: Fetch,
    now: () => number,
    jwksFile: string | null = null,
  ) {
    this.#issuer = issuer;
    this.#fetch = fetch;
    this.#now = now;
    this.#jwksFile = jwksFile;
  }

  warm(): void {
    void this.#load();
  }

  async keyFor(kid: string): Promise<EngineKey | 'unknown' | 'unreachable'> {
    let keys = await this.#current();
    if (keys === null) return 'unreachable';
    if (!keys.has(kid) && this.#now() - this.#kidReloadAt >= KID_RELOAD_MS) {
      this.#kidReloadAt = this.#now();
      await this.#load();
      keys = this.#usable();
      if (keys === null) return 'unreachable';
    }
    return keys.get(kid) ?? 'unknown';
  }

  async #current(): Promise<Map<string, EngineKey> | null> {
    const now = this.#now();
    const held = this.#usable();
    const due = held === null || now - this.#loadedAt >= KEYS_TTL_MS;
    if (due && (this.#loading !== null || now >= this.#retryAt)) {
      const load = this.#load();
      if (held === null) await load;
      else if (!this.#failed)
        await Promise.race([load, Bun.sleep(RELOAD_WAIT_MS)]);
    }
    return this.#usable();
  }

  #usable(): Map<string, EngineKey> | null {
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
          this.#failed = false;
        },
        (cause: unknown) => {
          this.#failed = true;
          this.#retryAt = this.#now() + FAILED_RELOAD_MS;
          logCause('engine', 'loading the engine issuer keys', cause);
        },
      )
      .finally(() => {
        this.#loading = null;
      });
    return this.#loading;
  }

  async #read(): Promise<Map<string, EngineKey>> {
    const jwks = await this.#loadJwks().catch(async (cause) => {
      if (this.#jwksFile) {
        return this.#readLocalJwks(this.#jwksFile);
      }
      throw cause;
    });
    const keys = new Map<string, EngineKey>();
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
    if (keys.size === 0) {
      throw new Error('the JWKS has no RS256 or ES384 signing key');
    }
    return keys;
  }

  async #loadJwks(): Promise<Record<string, unknown>> {
    const issuer = this.#issuer;
    const discovery = await this.#json(
      `${issuer}/.well-known/openid-configuration`,
    );
    if (discovery.issuer !== issuer) {
      throw new Error('the discovery document names another issuer');
    }
    if (typeof discovery.jwks_uri !== 'string') {
      throw new Error('the discovery document has no jwks_uri');
    }
    const jwksUri = new URL(discovery.jwks_uri);
    if (jwksUri.origin !== new URL(issuer).origin) {
      throw new Error('jwks_uri is not on the issuer origin');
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
      throw new Error('local JWKS is not a JSON object');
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
      throw new Error(`${url} answered ${response.status}`);
    }
    const bytes = await within(response, MAX_ISSUER_BYTES);
    if (bytes === null)
      throw new Error(`${url} is over ${MAX_ISSUER_BYTES} bytes`);
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      throw new Error(`${url} is not a JSON object`);
    }
    return parsed as Record<string, unknown>;
  }
}

export class EngineKeys {
  readonly #engine: EngineConfig;
  readonly #issuers = new Map<string, IssuerKeys>();
  readonly #now: () => number;

  constructor(
    engine: EngineConfig,
    options: { fetch?: Fetch; now?: () => number } = {},
  ) {
    this.#engine = engine;
    const fetchFn: Fetch =
      options.fetch ?? ((input, init) => fetch(input, init));
    this.#now = options.now ?? Date.now;
    const issuer = engine.issuer.replace(/\/+$/, '');
    if (issuer) {
      this.#issuers.set(
        issuer,
        new IssuerKeys(issuer, fetchFn, this.#now, engine.jwksFile ?? null),
      );
    }
  }

  warm(): void {
    for (const cache of this.#issuers.values()) cache.warm();
  }

  async verify(
    bearer: string | null,
    allowedSubjects?: readonly string[],
  ): Promise<Verdict> {
    if (bearer === null) return refused('bearer');
    const [head, body, signature, extra] = bearer.split('.');
    if (
      head === undefined ||
      body === undefined ||
      signature === undefined ||
      extra !== undefined
    ) {
      return refused('shape');
    }
    const header = jsonOf(head);
    const claims = jsonOf(body);
    const sig = base64urlDecode(signature);
    if (header === null || claims === null || sig === null) {
      return refused('shape');
    }
    const seen = { kid: header.kid, iss: claims.iss, sub: claims.sub };
    if (
      (header.alg !== 'RS256' && header.alg !== 'ES384') ||
      typeof header.kid !== 'string'
    ) {
      return refused('alg', seen);
    }
    if (typeof claims.iss !== 'string') return refused('iss', seen);
    const cache = this.#issuers.get(claims.iss);
    if (cache === undefined) return refused('iss', seen);

    const entry = await cache.keyFor(header.kid);
    if (entry === 'unreachable') {
      return {
        ok: false,
        code: 'ISSUER_UNREACHABLE',
        check: 'issuer',
        claims: seen,
      };
    }
    if (entry === 'unknown') return refused('kid', seen);
    if (entry.alg !== header.alg) return refused('alg', seen);
    const signed = new TextEncoder().encode(`${head}.${body}`);
    const algorithm = header.alg === 'ES384' ? ES384_VERIFY : RS256;
    if (!(await crypto.subtle.verify(algorithm, entry.key, sig, signed))) {
      return refused('signature', seen);
    }
    const now = this.#now() / 1000;
    const { aud, exp, nbf } = claims;
    const audiences = Array.isArray(aud) ? aud : [aud];
    const subjects = allowedSubjects ?? [this.#engine.subject];
    if (!audiences.includes(this.#engine.audience)) return refused('aud', seen);
    if (typeof claims.sub !== 'string' || !subjects.includes(claims.sub)) {
      return refused('sub', seen);
    }
    if (typeof exp !== 'number' || exp <= now - SKEW_SECONDS) {
      return refused('exp', seen);
    }
    if (
      nbf !== undefined &&
      (typeof nbf !== 'number' || nbf > now + SKEW_SECONDS)
    ) {
      return refused('nbf', seen);
    }
    return { ok: true };
  }
}

function refused(
  check: string,
  claims?: Readonly<Record<'kid' | 'iss' | 'sub', unknown>>,
): Verdict {
  return claims === undefined
    ? { ok: false, code: 'NOT_ENGINE', check }
    : { ok: false, code: 'NOT_ENGINE', check, claims };
}

function jsonOf(segment: string): Record<string, unknown> | null {
  const bytes = base64urlDecode(segment);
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

async function within(
  response: Response,
  maxBytes: number,
): Promise<Bytes | null> {
  const reader = response.body?.getReader();
  if (reader === undefined) return new Uint8Array();
  const parts: Uint8Array[] = [];
  let seen = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    seen += value.byteLength;
    if (seen > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  return new Uint8Array(Buffer.concat(parts));
}

function logged(value: unknown): string {
  return typeof value === 'string' ? JSON.stringify(value.slice(0, 128)) : '-';
}

const LABEL = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;
const HOLDER = /^[a-z0-9-]{1,64}$/;
const MAX_RESERVE_BYTES = 16 * 1024;
const RESERVE_BODY_MS = 10_000;
const MAX_RESERVE_NAMES = 32;
export const ENGINE_PAGE = 50;
export const MAX_ENGINE_PAGE = 200;

function isLabel(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 63 && LABEL.test(value);
}

function isHolder(value: unknown): value is string {
  return typeof value === 'string' && HOLDER.test(value);
}

export async function engineApi(
  request: Request,
  ctx: Ctx,
  segments: readonly string[],
): Promise<Response> {
  if (ctx.engine === null || ctx.caller.door !== 'control') {
    return refuse('NOT_FOUND', ctx.id);
  }
  if (request.headers.has('origin')) return refuse('FORBIDDEN', ctx.id);
  const verdict = await ctx.engine.verify(ctx.caller.bearer);
  if (!verdict.ok) {
    const claims = verdict.claims;
    const seen =
      claims === undefined
        ? ''
        : ` kid=${logged(claims.kid)} iss=${logged(claims.iss)} sub=${logged(claims.sub)}`;
    logCause(ctx.id, 'the engine credential', `${verdict.check} failed${seen}`);
    return refuse(verdict.code, ctx.id);
  }

  const [, , , collection, item, extra] = segments;
  const method = request.method;
  if (collection === 'sites' && item === undefined) {
    return method === 'GET'
      ? list(request, ctx)
      : refuse('METHOD_NOT_ALLOWED', ctx.id);
  }
  if (collection === 'sites' && item !== '' && extra === undefined) {
    return method === 'GET'
      ? detail(ctx, item ?? '')
      : refuse('METHOD_NOT_ALLOWED', ctx.id);
  }
  if (collection === 'reservations' && item === undefined) {
    if (method === 'POST') return reserve(request, ctx);
    if (method === 'DELETE') return release(request, ctx);
    return refuse('METHOD_NOT_ALLOWED', ctx.id);
  }
  return refuse('NOT_FOUND', ctx.id);
}

function listed(ctx: Ctx, row: EngineSite): Record<string, unknown> {
  const at = row.deployed ?? new Date(0).toISOString();
  return {
    name: row.name,
    url: siteUrl(ctx.config.zone, row.name, ctx.port, row.visibility),
    owner: row.owner === '' ? null : row.owner,
    serving: 1,
    held: false,
    created: at,
    deployed: row.deployed,
    provisioned: row.provisioned,
  };
}

async function list(request: Request, ctx: Ctx): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const after = query.get('after');
  if (after !== null && nameProblem(after) === 'INVALID_NAME') {
    return refuse('INVALID_QUERY', ctx.id);
  }
  const raw = query.get('limit');
  const asked = raw ? Number(raw) : ENGINE_PAGE;
  const limit = Number.isFinite(asked)
    ? Math.min(Math.max(Math.trunc(asked), 1), MAX_ENGINE_PAGE)
    : ENGINE_PAGE;
  const page = await listSitesForEngine(ctx, limit, after);
  return ok(
    {
      total: page.total,
      items: page.rows.map((row) => listed(ctx, row)),
      next: page.next,
    },
    ctx.id,
  );
}

async function detail(ctx: Ctx, segment: string): Promise<Response> {
  let name: string;
  try {
    name = decodeURIComponent(segment);
  } catch {
    return refuse('NO_SITE', ctx.id);
  }
  if (nameProblem(name) !== null) return refuse('NO_SITE', ctx.id);
  const found = await siteForEngine(ctx, name);
  if (found === undefined) return refuse('NO_SITE', ctx.id);
  return ok(
    {
      ...(await report(ctx, found.marker)),
      ...listed(ctx, found.site),
      releases: [],
    },
    ctx.id,
  );
}

interface Taken {
  readonly name: string;
  readonly by: 'site' | 'app';
}

async function reserve(request: Request, ctx: Ctx): Promise<Response> {
  if (!isJson(request)) return refuse('MALFORMED_REQUEST', ctx.id);
  let bytes: Uint8Array | null;
  try {
    bytes = await bodyWithin(request, RESERVE_BODY_MS, MAX_RESERVE_BYTES);
  } catch (cause) {
    logCause(ctx.id, 'reading a reservation', cause);
    return refuse('TIMEOUT', ctx.id);
  }
  if (bytes === null) return refuse('TOO_LARGE', ctx.id);
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return refuse('MALFORMED_REQUEST', ctx.id);
  }
  const { holder, names } = (
    typeof body === 'object' && body !== null ? body : {}
  ) as Record<string, unknown>;
  if (
    !isHolder(holder) ||
    !Array.isArray(names) ||
    names.length === 0 ||
    names.length > MAX_RESERVE_NAMES ||
    !names.every(isLabel) ||
    new Set(names).size !== names.length
  ) {
    return refuse('MALFORMED_REQUEST', ctx.id);
  }
  const sorted = [...names].sort();

  const taken = await ctx.sql.begin(async (tx: SQL) => {
    const conflicts: Taken[] = [];
    for (const name of sorted) {
      await tx`select pg_advisory_xact_lock(${NAME_LOCK}::int, hashtext(${name}))`;
      if ((await ctx.sites.marker(name)) !== null) {
        conflicts.push({ name, by: 'site' });
        continue;
      }
      const [held] = (await tx`
        select holder from reservations where name = ${name} limit 1
      `) as { holder: string }[];
      if (held !== undefined && held.holder !== holder) {
        conflicts.push({ name, by: 'app' });
      }
    }
    if (conflicts.length > 0) return conflicts;
    for (const name of sorted) {
      await tx`
        insert into reservations (name, holder) values (${name}, ${holder})
        on conflict (name) do nothing
      `;
    }
    return conflicts;
  });
  if (taken.length > 0) {
    return ok({ ...problem('TAKEN'), taken }, ctx.id, 409);
  }
  return ok({ holder, names: sorted }, ctx.id);
}

async function release(request: Request, ctx: Ctx): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const holder = query.get('holder');
  const names = query.getAll('name');
  if (!isHolder(holder) || !names.every(isLabel)) {
    return refuse('INVALID_QUERY', ctx.id);
  }
  const rows = (
    names.length > 0
      ? await ctx.sql`
          delete from reservations
          where holder = ${holder}
            and name = any(${ctx.sql.array(names, 'TEXT')})
          returning name
        `
      : await ctx.sql`
          delete from reservations where holder = ${holder} returning name
        `
  ) as { name: string }[];
  return ok({ holder, released: rows.map((row) => row.name).sort() }, ctx.id);
}
