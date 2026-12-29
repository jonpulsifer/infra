import type { SQL } from 'bun';
import { aiUsage, MAX_AI_REQUESTS_DAY, MAX_AI_TOKENS_DAY } from './ai.ts';
import type { Marker } from './bucket.ts';
import type { Caller } from './caller.ts';
import type { Depot } from './depot.ts';
import type { EngineKeys } from './engine.ts';
import type { Config } from './env.ts';
import {
  dropFiles,
  filesBytes,
  MAX_FILE_BYTES,
  MAX_FILES_BYTES,
} from './files.ts';
import {
  deleteGrantsForSite,
  effectiveSiteRole,
  listSubjectGrants,
  roleSatisfies,
  type SiteRole,
  type SiteTokenLimit,
} from './grants.ts';
import { empty, logCause, ok, refuse, sameOrigin, siteUrl } from './http.ts';
import { DIRECTORY_BUCKET, TokenBucket } from './limits.ts';
import type { Sites } from './markers.ts';
import { nameProblem } from './names.ts';
import type { Pg } from './pg.ts';
import { isSiteToken, resolveSiteToken } from './site-tokens.ts';

export { NAME_PATTERN, nameProblem, RESERVED_NAMES } from './names.ts';

export const NAME_LOCK = 0x6b746878;

export interface Ctx {
  readonly config: Config;
  readonly sql: SQL;
  readonly pg: Pg;
  readonly depot: Depot;
  readonly sites: Sites;
  readonly server: Bun.Server<unknown> | undefined;
  readonly id: string;
  readonly host: string;
  readonly port: string;
  readonly caller: Caller;
  readonly engine: EngineKeys | null;
  readonly identity: () => Promise<string | null>;
}

function retryAfter(seconds: number): Record<string, string> {
  return { 'retry-after': String(seconds) };
}

export interface PrincipalAccess {
  readonly subject: string | null;
  readonly isGlobalAdmin: boolean;
  readonly tokenLimit: SiteTokenLimit | null;
}

const accessCache = new WeakMap<Ctx, Promise<PrincipalAccess>>();

export function accessOf(ctx: Ctx): Promise<PrincipalAccess> {
  const cached = accessCache.get(ctx);
  if (cached !== undefined) return cached;
  const pending = (async (): Promise<PrincipalAccess> => {
    if (isSiteToken(ctx.caller.bearer)) {
      const resolved = await resolveSiteToken(
        ctx.sql,
        ctx.caller.bearer as string,
      );
      if (resolved === null) {
        return { subject: null, isGlobalAdmin: false, tokenLimit: null };
      }
      return {
        subject: resolved.subject,
        isGlobalAdmin: false,
        tokenLimit: resolved.limit,
      };
    }
    const subject = ctx.caller.login ?? (await ctx.identity());
    return {
      subject,
      isGlobalAdmin:
        subject !== null && ctx.config.adminLogins.includes(subject),
      tokenLimit: null,
    };
  })();
  accessCache.set(ctx, pending);
  return pending;
}

export async function canBrowsePrivateSite(
  ctx: Ctx,
  marker: Marker,
  login: string | undefined,
): Promise<boolean> {
  if (!login) return false;
  if (marker.owner === login) return true;
  const rows =
    await ctx.sql`select 1 from site_viewers where site = ${marker.name} and access_epoch = ${marker.accessEpoch} and subject = ${login}`;
  return rows.length > 0;
}

export async function siteRoleOf(
  ctx: Ctx,
  marker: Marker,
): Promise<SiteRole | null> {
  const access = await accessOf(ctx);
  if (access.subject === null) return null;
  return effectiveSiteRole(ctx.sql, marker, access.subject, {
    isGlobalAdmin: access.isGlobalAdmin,
    tokenLimit: access.tokenLimit,
  });
}

export async function opensSite(ctx: Ctx, marker: Marker): Promise<boolean> {
  return roleSatisfies(await siteRoleOf(ctx, marker), 'editor');
}

export async function ensureSite(
  ctx: Pick<Ctx, 'sql' | 'pg' | 'sites'>,
  name: string,
  database: boolean,
): Promise<void> {
  if (ctx.sites.databases.has(name)) return;
  if (!ctx.sites.rows.has(name)) {
    await ctx.sql`insert into sites (name) values (${name}) on conflict do nothing`;
    ctx.sites.rows.add(name);
  }
  if (!database) return;
  const [row] = (await ctx.sql`
    select provisioned_at from sites where name = ${name}
  `) as { provisioned_at: Date | null }[];
  if (row?.provisioned_at === null) await ctx.pg.repair(name);
  ctx.sites.databases.add(name);
}

export async function sitesApi(
  request: Request,
  ctx: Ctx,
  segments: readonly string[],
): Promise<Response | null> {
  if (segments.length === 3) {
    if (request.method === 'GET') return siteDirectory(request, ctx);
    if (request.method === 'DELETE') return nuke(request, ctx);
    return refuse('METHOD_NOT_ALLOWED', ctx.id);
  }
  if (segments.length !== 4) return null;

  let name: string;
  try {
    name = decodeURIComponent(segments[3] ?? '');
  } catch {
    return refuse('NOT_FOUND', ctx.id);
  }
  if (nameProblem(name) !== null) return refuse('NOT_FOUND', ctx.id);

  const method = request.method;
  if (method !== 'GET' && method !== 'DELETE') {
    return refuse('METHOD_NOT_ALLOWED', ctx.id);
  }
  if (method !== 'GET' && !sameOrigin(request, ctx.host, ctx.port)) {
    return refuse('FORBIDDEN', ctx.id);
  }

  const marker = await ctx.sites.marker(name);
  if (marker === null) return refuse('NOT_FOUND', ctx.id);
  const role = await siteRoleOf(ctx, marker);
  if (method === 'DELETE') {
    const login =
      role === 'admin' ? null : (ctx.caller.login ?? (await ctx.identity()));
    if (role === 'admin' || opensZone(ctx.caller, ctx.config, login)) {
      await deleteSite(ctx, name);
      return empty(ctx.id);
    }
  }
  if (method === 'GET' && roleSatisfies(role, 'viewer')) {
    return ok(await report(ctx, marker), ctx.id);
  }
  return refuse(
    ctx.caller.authorization === null ? 'UNAUTHENTICATED' : 'FORBIDDEN',
    ctx.id,
  );
}

const DIRECTORY_PAGE = 200;
const MAX_DIRECTORY_PAGE = 500;

const directoryReads = new TokenBucket(DIRECTORY_BUCKET);

function newestFirst(markers: readonly Marker[]): Marker[] {
  return [...markers].sort(
    (a, b) =>
      (b.deployed ?? '').localeCompare(a.deployed ?? '') ||
      a.name.localeCompare(b.name),
  );
}

function pageOf(
  sorted: readonly Marker[],
  limit: number,
  after: string | null,
): { rows: Marker[]; next: string | null } {
  const from =
    after === null ? 0 : sorted.findIndex((one) => one.name === after) + 1;
  if (after !== null && from === 0) return { rows: [], next: null };
  const rows = sorted.slice(from, from + limit);
  const next =
    from + limit < sorted.length ? (rows.at(-1)?.name ?? null) : null;
  return { rows, next };
}

function limitOf(raw: string | null, fallback: number, most: number): number {
  const asked = raw ? Number(raw) : fallback;
  return Number.isFinite(asked)
    ? Math.min(Math.max(Math.trunc(asked), 1), most)
    : fallback;
}

export async function siteDirectory(
  request: Request,
  ctx: Ctx,
  verifiedAccess?: PrincipalAccess,
): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const owner = query.get('owner');
  if (owner !== null && owner !== 'me' && owner !== 'accessible') {
    return refuse('INVALID_QUERY', ctx.id);
  }
  const after = query.get('after');
  if (after !== null && nameProblem(after) === 'INVALID_NAME') {
    return refuse('INVALID_QUERY', ctx.id);
  }
  const limit = limitOf(query.get('limit'), DIRECTORY_PAGE, MAX_DIRECTORY_PAGE);
  if (directoryReads.spend(ctx.caller.bucket)) {
    return refuse('RATE_LIMITED', ctx.id, retryAfter(60));
  }
  const access = verifiedAccess ?? (await accessOf(ctx));
  const me = access.subject;
  if ((owner === 'me' || owner === 'accessible') && me === null) {
    return refuse('UNAUTHENTICATED', ctx.id);
  }

  const grantsBySite = new Map<string, SiteRole>();
  if (owner === 'accessible' && me !== null) {
    for (const grant of await listSubjectGrants(ctx.sql, me)) {
      grantsBySite.set(grant.site, grant.role);
    }
  }

  const markers = await ctx.sites.all();
  const chosen =
    owner === 'me'
      ? markers.filter((one) => one.owner === me)
      : owner === 'accessible' && me !== null
        ? markers.filter((one) => {
            if (
              access.tokenLimit?.allowedSites !== null &&
              access.tokenLimit?.allowedSites !== undefined &&
              !access.tokenLimit.allowedSites.includes(one.name)
            ) {
              return false;
            }
            return (
              access.isGlobalAdmin ||
              one.owner === me ||
              grantsBySite.has(one.name)
            );
          })
        : markers.filter((one) => one.visibility === 'public');
  const page = pageOf(newestFirst(chosen), limit, after);
  const previews = await Promise.all(
    page.rows.map((one) => ctx.sites.preview(one)),
  );
  return ok(
    {
      items: page.rows.map((one, i) => {
        const preview = previews[i];
        const grantedRole =
          me !== null
            ? one.owner === me ||
              (owner === 'accessible' && access.isGlobalAdmin)
              ? 'admin'
              : (grantsBySite.get(one.name) ?? null)
            : null;
        return {
          name: one.name,
          url: siteUrl(ctx.config.zone, one.name, ctx.port, one.visibility),
          owner:
            me !== null && (one.owner === me || owner === 'accessible')
              ? one.owner
              : null,
          deployed: one.deployed,
          ...(preview?.title !== null && preview?.title !== undefined
            ? { title: preview.title }
            : {}),
          ...(preview?.description !== null &&
          preview?.description !== undefined
            ? { description: preview.description }
            : {}),
          ...(owner === 'me' || owner === 'accessible'
            ? {
                visibility: one.visibility,
                ...(grantedRole !== null ? { role: grantedRole } : {}),
              }
            : {}),
        };
      }),
      next: page.next,
    },
    ctx.id,
  );
}

export interface EngineSite {
  readonly visibility: Marker['visibility'];
  readonly name: string;
  readonly owner: string;
  readonly deployed: string | null;
  readonly provisioned: boolean;
}

async function provisioned(ctx: Ctx, names: readonly string[]) {
  if (names.length === 0) return new Set<string>();
  const rows = (await ctx.sql`
    select name from sites
    where provisioned_at is not null
      and name = any(${ctx.sql.array([...names], 'TEXT')})
  `) as { name: string }[];
  return new Set(rows.map((row) => row.name));
}

export async function listSitesForEngine(
  ctx: Ctx,
  limit: number,
  after: string | null,
): Promise<{
  total: number;
  rows: readonly EngineSite[];
  next: string | null;
}> {
  const markers = await ctx.sites.all();
  const page = pageOf(newestFirst(markers), limit, after);
  const ready = await provisioned(
    ctx,
    page.rows.map((one) => one.name),
  );
  return {
    total: markers.length,
    rows: page.rows.map((one) => ({
      name: one.name,
      owner: one.owner,
      deployed: one.deployed,
      visibility: one.visibility,
      provisioned: ready.has(one.name),
    })),
    next: page.next,
  };
}

export async function siteForEngine(
  ctx: Ctx,
  name: string,
): Promise<{ site: EngineSite; marker: Marker } | undefined> {
  const marker = await ctx.sites.marker(name);
  if (marker === null) return undefined;
  const ready = await provisioned(ctx, [name]);
  return {
    marker,
    site: {
      name,
      owner: marker.owner,
      deployed: marker.deployed,
      visibility: marker.visibility,
      provisioned: ready.has(name),
    },
  };
}

export interface Standing {
  readonly available: boolean;
  readonly why: 'INVALID_NAME' | 'RESERVED' | 'TAKEN' | null;
  readonly yours: 'live' | null;
}

export async function nameStanding(ctx: Ctx, name: string): Promise<Standing> {
  const why = nameProblem(name);
  if (why !== null) return { available: false, why, yours: null };
  const marker = await ctx.sites.marker(name);
  if (marker !== null) {
    const mine = roleSatisfies(await siteRoleOf(ctx, marker), 'viewer');
    return { available: false, why: 'TAKEN', yours: mine ? 'live' : null };
  }
  const [held] = (await ctx.sql`
    select 1 as held from reservations where name = ${name} limit 1
  `) as { held: number }[];
  return held === undefined
    ? { available: true, why: null, yours: null }
    : { available: false, why: 'TAKEN', yours: null };
}

export async function nameStatus(ctx: Ctx, segment: string): Promise<Response> {
  if (directoryReads.spend(ctx.caller.bucket)) {
    return refuse('RATE_LIMITED', ctx.id, retryAfter(60));
  }
  let name: string;
  try {
    name = decodeURIComponent(segment).trim().toLowerCase();
  } catch {
    return refuse('NOT_FOUND', ctx.id);
  }
  return ok({ name, ...(await nameStanding(ctx, name)) }, ctx.id);
}

export function opensZone(
  caller: Caller,
  config: Config,
  login: string | null = caller.login,
): boolean {
  const normalized = login?.trim().toLowerCase() ?? null;
  return (
    config.adminLogins.length > 0 &&
    normalized !== null &&
    config.adminLogins.includes(normalized)
  );
}

async function nuke(request: Request, ctx: Ctx): Promise<Response> {
  if (ctx.config.adminLogins.length === 0) return refuse('NOT_FOUND', ctx.id);
  if (!ctx.caller.control) return refuse('METHOD_NOT_ALLOWED', ctx.id);
  if (!sameOrigin(request, ctx.host, ctx.port)) {
    return refuse('FORBIDDEN', ctx.id);
  }
  const login = ctx.caller.login ?? (await ctx.identity());
  if (!opensZone(ctx.caller, ctx.config, login)) {
    logCause(
      ctx.id,
      'the nuke',
      new Error(`${login ?? 'nobody'} does not open the zone`),
    );
    return refuse(login === null ? 'UNAUTHENTICATED' : 'FORBIDDEN', ctx.id);
  }

  const markers = await ctx.sites.all();
  const rows = (await ctx.sql`select name from sites`) as { name: string }[];
  const names = [
    ...new Set([...markers.map((one) => one.name), ...rows.map((r) => r.name)]),
  ].sort();
  let deleted = 0;
  let failed = 0;
  for (const name of names) {
    try {
      await deleteSite(ctx, name);
      deleted += 1;
    } catch (cause) {
      logCause(ctx.id, `nuking ${name}`, cause);
      failed += 1;
    }
  }
  return ok({ deleted, failed }, ctx.id);
}

export async function deleteSite(ctx: Ctx, name: string): Promise<void> {
  await ctx.depot.removePrefix?.(`private-sites/${name}/`);
  await ctx.sites.remove(name);
  await erase(ctx, name);
}

export async function erase(
  ctx: Pick<Ctx, 'sql' | 'pg' | 'depot' | 'sites' | 'id'>,
  name: string,
): Promise<void> {
  await dropFiles(ctx, name);
  await ctx.sql`delete from site_viewers where site = ${name}`;
  await deleteGrantsForSite(ctx.sql, name);
  await ctx.sql`delete from sites where name = ${name}`;
  ctx.sites.dropped(name);
  await ctx.pg.drop(name);
}

export async function sweepSites(
  ctx: Pick<Ctx, 'sql' | 'pg' | 'depot' | 'sites' | 'id'>,
): Promise<string[]> {
  const live = new Set((await ctx.sites.all()).map((one) => one.name));
  const rows = (await ctx.sql`
    select name, marker_seen_at from sites
  `) as { name: string; marker_seen_at: Date | null }[];
  const seen = rows
    .filter((row) => live.has(row.name) && row.marker_seen_at === null)
    .map((row) => row.name);
  if (seen.length > 0) {
    await ctx.sql`
      update sites set marker_seen_at = now()
      where name = any(${ctx.sql.array(seen, 'TEXT')})
    `;
  }
  const gone = rows
    .filter((row) => !live.has(row.name) && row.marker_seen_at !== null)
    .map((row) => row.name);
  const erased: string[] = [];
  for (const name of gone) {
    try {
      await erase(ctx, name);
      erased.push(name);
    } catch (cause) {
      logCause(ctx.id, `sweeping ${name}`, cause);
    }
  }
  return erased;
}

const QUOTAS = {
  doc_bytes: 1024 * 1024,
  db_bytes: 256 * 1024 * 1024,
  file_bytes: MAX_FILE_BYTES,
  files_bytes: MAX_FILES_BYTES,
  ai_requests_day: MAX_AI_REQUESTS_DAY,
  ai_tokens_day: MAX_AI_TOKENS_DAY,
} as const;

export async function report(
  ctx: Ctx,
  marker: Marker,
): Promise<Record<string, unknown>> {
  const spent = await aiUsage(ctx, marker.name);
  return {
    name: marker.name,
    url: siteUrl(ctx.config.zone, marker.name, ctx.port, marker.visibility),
    owner: marker.owner,
    visibility: marker.visibility,
    deployed: marker.deployed,
    usage: {
      db_bytes: await ctx.pg.bytes(marker.name),
      files_bytes: await filesBytes(ctx.sql, marker.name),
      ai_requests_today: spent.requests,
      ai_tokens_today: spent.tokens,
    },
    quotas: QUOTAS,
  };
}
