import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadDeploymentFederation } from '@repo/archive/federation-credential';
import { federatedAuth } from '@repo/archive/gcs';
import {
  LANDING_PATH,
  OG_IMAGE_PATH,
  SDK_PATH,
  SKILL_PATH,
} from '@repo/kthx/assets';
import { FAVICON_PATH } from '@repo/kthx/favicon';
import { AI_IDLE_SECONDS, aiApi } from './ai.ts';
import { isPrivateStorage, type Marker } from './bucket.ts';
import { type Caller, callerOf } from './caller.ts';
import { createClient, migrate } from './db.ts';
import { bucketDepot, type Depot, diskDepot } from './depot.ts';
import { dbApi } from './documents.ts';
import { EngineKeys, engineApi } from './engine.ts';
import { type Config, readConfig } from './env.ts';
import { filesApi, serveFile } from './files.ts';
import { effectiveSiteRole, roleSatisfies } from './grants.ts';
import {
  hostOf,
  logCause,
  ok,
  portOf,
  refuse,
  requestId,
  sameOrigin,
  siteOf,
  siteUrl,
} from './http.ts';
import { looksLikeJwt, verifyIdToken } from './identity.ts';
import {
  cliSitesApi,
  internalSitesApi,
  servePrivateSite,
} from './internal-sites.ts';
import { spendAll, writes } from './limits.ts';
import { Sites } from './markers.ts';
import { mcpApi } from './mcp.ts';
import {
  householdCookie,
  householdPersonOf,
  type Me,
  meOf,
  verifyHandoffToken,
} from './me.ts';
import { decodePath, faviconResponse, notHere } from './pages.ts';
import { Pg } from './pg.ts';
import { type SocketData, socketsFull, websocket } from './realtime.ts';
import {
  type Ctx,
  ensureSite,
  nameStatus,
  siteRoleOf,
  sitesApi,
  sweepSites,
} from './sites.ts';
import { createSkySocketData, skyFull } from './sky.ts';

const RETIRED = 'the /_/ API is retired; use /api/ — https://kthx.dev/skill.md';

const READ_METHODS = new Set(['GET', 'HEAD']);

const MAX_BODY_BYTES = 32 * 1024 * 1024;

function asset(path: string, type: string, cacheControl: string): Response {
  return new Response(Bun.file(path), {
    headers: {
      'content-type': type,
      'cache-control': cacheControl,
      'x-content-type-options': 'nosniff',
    },
  });
}

let landing: Promise<string> | null = null;

async function landingHtml(
  zone: string,
  caller: Caller,
  port: string,
): Promise<string> {
  landing ??= Bun.file(LANDING_PATH).text();
  const origin = siteUrl(zone, undefined, port);
  return (await landing)
    .replace(
      '<html lang="en">',
      `<html lang="en" data-zone="${zone}"${caller.control ? '' : ' data-readonly'}>`,
    )
    .replaceAll('https://kthx.dev', origin);
}

const TARBALL = join(import.meta.dir, '..', 'dist', 'kthx.tgz');
const TARBALL_VERSION = join(import.meta.dir, '..', 'dist', 'version.json');

interface Tarball {
  readonly etag: string;
  readonly build: string | null;
}

let tarballFacts: { key: string; facts: Promise<Tarball> } | null = null;

async function readTarballFacts(): Promise<Tarball | null> {
  const file = Bun.file(TARBALL);
  const stat = await file.stat().catch(() => null);
  if (stat === null) return null;
  const key = `${stat.size}:${stat.mtimeMs}`;
  if (tarballFacts?.key !== key) {
    tarballFacts = {
      key,
      facts: (async () => {
        const etag = `"${new Bun.CryptoHasher('sha256')
          .update(new Uint8Array(await file.arrayBuffer()))
          .digest('hex')}"`;
        const read = (await Bun.file(TARBALL_VERSION)
          .json()
          .catch(() => null)) as { version?: unknown; build?: unknown } | null;
        const build =
          typeof read?.version === 'string' && typeof read.build === 'string'
            ? `${read.version}+${read.build}`
            : null;
        return { etag, build };
      })(),
    };
  }
  return tarballFacts.facts;
}

async function tarball(request: Request, id: string): Promise<Response> {
  const facts = await readTarballFacts();
  if (facts === null) return refuse('NOT_FOUND', id);
  const headers: Record<string, string> = {
    'content-type': 'application/gzip',
    'cache-control': 'public, max-age=300',
    'x-content-type-options': 'nosniff',
    etag: facts.etag,
  };
  if (facts.build !== null) headers['x-kthx-build'] = facts.build;
  if (request.headers.get('if-none-match') === facts.etag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(Bun.file(TARBALL), { headers });
}

async function apex(
  request: Request,
  ctx: Ctx,
  path: string,
): Promise<Response | undefined> {
  if (!ctx.caller.control && !READ_METHODS.has(request.method)) {
    return refuse('METHOD_NOT_ALLOWED', ctx.id);
  }
  if (path === '/api/sky') {
    if (request.method !== 'GET') return refuse('METHOD_NOT_ALLOWED', ctx.id);
    if (!sameOrigin(request, ctx.host, ctx.port)) {
      return refuse('FORBIDDEN', ctx.id);
    }
    if (skyFull(ctx.caller.bucket)) {
      return refuse('RATE_LIMITED', ctx.id, { 'retry-after': '15' });
    }
    const upgraded =
      ctx.server?.upgrade(request, {
        data: createSkySocketData(ctx.caller.bucket),
      }) ?? false;
    return upgraded ? undefined : refuse('MALFORMED_REQUEST', ctx.id);
  }
  const segments = path.split('/');
  if (segments[1] === 'api' && segments[2] === 'sites') {
    return (
      (await sitesApi(request, ctx, segments)) ?? refuse('NOT_FOUND', ctx.id)
    );
  }
  if (segments[1] === 'api' && segments[2] === 'names') {
    if (!READ_METHODS.has(request.method)) {
      return refuse('METHOD_NOT_ALLOWED', ctx.id);
    }
    const asked = segments.length === 4 ? (segments[3] ?? '') : '';
    if (asked === '') return refuse('NOT_FOUND', ctx.id);
    return nameStatus(ctx, asked);
  }
  if (path === '/api/whoami') {
    if (!READ_METHODS.has(request.method)) {
      return refuse('METHOD_NOT_ALLOWED', ctx.id);
    }
    const login = ctx.caller.login ?? (await ctx.identity());
    return login === null
      ? refuse('UNAUTHENTICATED', ctx.id)
      : ok({ login }, ctx.id);
  }
  if (path === '/kthx' || path.startsWith('/kthx/')) {
    return refuse('GONE', ctx.id);
  }
  if (path === '/healthz') {
    return new Response('ok\n', {
      headers: {
        'content-type': 'text/plain',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'x-request-id': ctx.id,
      },
    });
  }
  if (path === '/api' && READ_METHODS.has(request.method)) {
    const url = siteUrl(ctx.config.zone, undefined, ctx.port);
    return ok({ zone: ctx.config.zone, url, docs: `${url}/skill.md` }, ctx.id);
  }
  if (segments[1] === 'api' && segments[2] === 'engine') {
    return engineApi(request, ctx, segments);
  }
  if (path === '/api' || path.startsWith('/api/')) {
    return refuse('NOT_FOUND', ctx.id);
  }

  if (!READ_METHODS.has(request.method)) {
    return refuse('METHOD_NOT_ALLOWED', ctx.id);
  }
  if (path === '/') {
    const page = await landingHtml(ctx.config.zone, ctx.caller, ctx.port);
    return new Response(page, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-cache',
        'x-content-type-options': 'nosniff',
      },
    });
  }
  if (path === '/og.png') {
    return asset(OG_IMAGE_PATH, 'image/png', 'public, max-age=3600');
  }
  if (path === '/sdk.js') {
    return asset(
      SDK_PATH,
      'text/javascript; charset=utf-8',
      'public, max-age=300',
    );
  }
  if (path === '/skill.md') {
    return asset(
      SKILL_PATH,
      'text/markdown; charset=utf-8',
      'public, max-age=300',
    );
  }
  if (path === FAVICON_PATH) return faviconResponse(request);
  if (path === '/cli/kthx.tgz') return tarball(request, ctx.id);
  return notHere(ctx.host, ctx.config.zone, 404, ctx.id, ctx.port);
}

async function site(
  request: Request,
  ctx: Ctx,
  name: string,
  path: string,
): Promise<Response | undefined> {
  if (path === '/_' || path.startsWith('/_/')) {
    return Response.json(
      { code: 'GONE', message: RETIRED },
      {
        status: 410,
        headers: {
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'x-request-id': ctx.id,
        },
      },
    );
  }

  const reserved =
    path === '/api' ||
    path.startsWith('/api/') ||
    path === '/files' ||
    path.startsWith('/files/');
  if (!reserved) {
    return notHere(ctx.host, ctx.config.zone, 404, ctx.id, ctx.port);
  }

  let marker: Marker | null;
  try {
    marker = await ctx.sites.marker(name);
  } catch (cause) {
    logCause(ctx.id, 'reading the site marker', cause);
    return refuse('BUSY', ctx.id);
  }
  if (marker === null) return refuse('NOT_FOUND', ctx.id);
  return siteApi(request, ctx, name, path, marker);
}

function householdSiteRole(
  ctx: Ctx,
  marker: Marker,
  login: string | undefined,
) {
  return effectiveSiteRole(ctx.sql, marker, login ?? null, {
    isGlobalAdmin:
      login !== undefined && ctx.config.adminLogins.includes(login),
  });
}

async function siteApi(
  request: Request,
  ctx: Ctx,
  name: string,
  path: string,
  marker: Marker,
): Promise<Response | undefined> {
  const read = READ_METHODS.has(request.method);
  if (path === '/api/sdk.js' && read) {
    return asset(
      SDK_PATH,
      'text/javascript; charset=utf-8',
      'public, max-age=300',
    );
  }
  if (path === '/api/auth/handoff') {
    if (!read) return refuse('METHOD_NOT_ALLOWED', ctx.id);
    const url = new URL(request.url);
    const token = url.searchParams.get('token')?.trim() ?? '';
    const person = verifyHandoffToken(
      ctx.config.meKey,
      name,
      marker.accessEpoch,
      token,
      Date.now(),
      ctx.config.mePreviousKey,
    );
    if (person === null) return refuse('UNAUTHENTICATED', ctx.id);
    if (
      marker.visibility === 'private' &&
      !roleSatisfies(
        await householdSiteRole(ctx, marker, person.login),
        'viewer',
      )
    ) {
      return refuse('FORBIDDEN', ctx.id);
    }
    const rawNext = url.searchParams.get('next') ?? '/';
    const next =
      rawNext.startsWith('/') &&
      !rawNext.startsWith('//') &&
      !rawNext.includes('\\')
        ? rawNext
        : '/';
    return new Response(null, {
      status: 302,
      headers: {
        location: next,
        'set-cookie': householdCookie(
          ctx.config.meKey,
          name,
          marker.accessEpoch,
          person,
        ),
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'x-request-id': ctx.id,
      },
    });
  }

  const role = await siteRoleOf(ctx, marker);
  const owner = roleSatisfies(role, 'editor');
  const householdPerson = householdPersonOf(
    request,
    name,
    marker.accessEpoch,
    ctx.config.meKey,
    ctx.config.mePreviousKey,
  );
  const canReadPrivate =
    marker.visibility === 'household'
      ? householdPerson !== null
      : roleSatisfies(role, 'viewer') ||
        (marker.visibility === 'private' &&
          roleSatisfies(
            await householdSiteRole(ctx, marker, householdPerson?.login),
            'viewer',
          ));

  if (path === '/files' || path.startsWith('/files/')) {
    if (isPrivateStorage(marker.visibility) && !canReadPrivate) {
      return refuse('UNAUTHENTICATED', ctx.id);
    }
    return serveFile(
      request,
      ctx,
      name,
      path,
      isPrivateStorage(marker.visibility),
    );
  }

  if (
    isPrivateStorage(marker.visibility) &&
    path !== '/api/me' &&
    !canReadPrivate
  ) {
    return refuse('UNAUTHENTICATED', ctx.id);
  }
  const guarded = request.method !== 'GET' || path === '/api/ws';
  if (guarded && !owner && !sameOrigin(request, ctx.host, ctx.port)) {
    return refuse('FORBIDDEN', ctx.id);
  }

  const me = meOf(request, name, ctx.config.meKey, ctx.config.mePreviousKey);
  const address = ctx.caller.bucket;
  const segments = path.split('/');
  const database =
    path === '/api/ws' || path === '/api/mcp' || segments[2] === 'db';
  try {
    await ensureSite(ctx, name, database);
  } catch (cause) {
    logCause(ctx.id, `preparing ${name}`, cause);
    return refuse('BUSY', ctx.id);
  }

  if (path === '/api/files' || path.startsWith('/api/files/')) {
    const refusal = charge(
      ctx,
      name,
      me,
      owner,
      address,
      request.method === 'PUT' || request.method === 'DELETE',
    );
    if (refusal !== null) return refusal;
    return cookied(await filesApi(request, ctx, name, path, me, owner), me);
  }

  if (path === '/api' && read) {
    return ok(
      {
        name,
        url: siteUrl(ctx.config.zone, name, ctx.port),
        docs: `${siteUrl(ctx.config.zone, undefined, ctx.port)}/skill.md`,
      },
      ctx.id,
    );
  }

  if (path === '/api/me') {
    if (!read) return refuse('METHOD_NOT_ALLOWED', ctx.id);
    return cookied(
      ok(
        {
          id: me.id,
          site: { name, url: siteUrl(ctx.config.zone, name, ctx.port) },
          ...(householdPerson === null
            ? {}
            : {
                person: { id: householdPerson.id, name: householdPerson.name },
              }),
        },
        ctx.id,
      ),
      me,
    );
  }

  if (path === '/api/ws') {
    if (!read) return refuse('METHOD_NOT_ALLOWED', ctx.id);
    return upgrade(request, ctx, name, me, householdPerson);
  }

  if (path === '/api/mcp') {
    if (request.method !== 'POST') return refuse('METHOD_NOT_ALLOWED', ctx.id);
    if (!owner) {
      return refuse(
        request.headers.get('authorization') === null
          ? 'UNAUTHENTICATED'
          : 'FORBIDDEN',
        ctx.id,
      );
    }
    return mcpApi(request, ctx, name);
  }

  if (segments[2] === 'db') {
    const metered =
      !READ_METHODS.has(request.method) && segments[4] !== 'query';
    const refusal = charge(ctx, name, me, owner, address, metered);
    if (refusal !== null) return refusal;
    return cookied(await dbApi(request, ctx, name, segments, owner), me);
  }
  if (segments[2] === 'ai') {
    const refusal = read ? null : charge(ctx, name, me, owner, address, true);
    if (refusal !== null) return refusal;
    ctx.server?.timeout(request, AI_IDLE_SECONDS);
    return cookied(await aiApi(request, ctx, name, segments, address), me);
  }
  return refuse('NOT_FOUND', ctx.id);
}

function cookied(response: Response, me: Me): Response {
  if (me.setCookie === null) return response;
  response.headers.append('set-cookie', me.setCookie);
  response.headers.set('cache-control', 'no-store');
  return response;
}

function charge(
  ctx: Ctx,
  name: string,
  me: Me,
  owner: boolean,
  address: string | null,
  metered: boolean,
): Response | null {
  if (!metered) return null;
  const spent = spendAll([
    [
      writes.visitor,
      owner || me.setCookie !== null ? null : `${name}:${me.id}`,
    ],
    [writes.address, owner || address === null ? null : `${name}:${address}`],
    [writes.site, name],
  ]);
  return spent ? refuse('RATE_LIMITED', ctx.id, { 'retry-after': '60' }) : null;
}

function upgrade(
  request: Request,
  ctx: Ctx,
  name: string,
  me: Me,
  householdPerson: { id: string; name: string } | null = null,
): Response | undefined {
  const address = ctx.caller.bucket;
  if (socketsFull(name, me.id, address)) {
    return refuse('RATE_LIMITED', ctx.id, { 'retry-after': '60' });
  }
  const data: SocketData = {
    kind: 'kthx',
    site: name,
    me: me.id,
    ...(householdPerson === null
      ? {}
      : { person: { id: householdPerson.id, name: householdPerson.name } }),
    address,
    rooms: new Set(),
    subscriptions: new Set(),
    budget: { tokens: 20, at: Date.now() },
  };
  const headers = new Headers();
  if (me.setCookie !== null) headers.append('set-cookie', me.setCookie);
  const upgraded = ctx.server?.upgrade(request, { data, headers }) ?? false;
  return upgraded ? undefined : refuse('MALFORMED_REQUEST', ctx.id);
}

export interface Kthx {
  (
    request: Request,
    server?: Bun.Server<unknown>,
  ): Promise<Response | undefined>;
  close(): Promise<void>;
}

export function handler(
  config: Config,
  sql: ReturnType<typeof createClient>,
  depot: Depot,
  sites: Sites,
  pg: Pg = new Pg(config, sql),
): Kthx {
  const engine = config.engine === null ? null : new EngineKeys(config.engine);
  engine?.warm();
  const answer = async (
    request: Request,
    server?: Bun.Server<unknown>,
  ): Promise<Response | undefined> => {
    const id = requestId();
    const host = hostOf(request);
    const caller = callerOf(request, server, config, host);
    const path = decodePath(request.url);
    const isInternalSites =
      path !== null &&
      (path === '/api/internal/sites' ||
        path.startsWith('/api/internal/sites/') ||
        path === '/api/internal/grants' ||
        path.startsWith('/api/internal/grants/') ||
        path === '/api/internal/tokens' ||
        path.startsWith('/api/internal/tokens/'));
    const isCliSites =
      path !== null &&
      (path === '/api/cli/sites' || path.startsWith('/api/cli/sites/'));
    const isPrivateSite = path?.startsWith('/_internal/private-site/') ?? false;
    const name =
      isInternalSites || isCliSites || isPrivateSite
        ? ''
        : caller.door === 'public'
          ? siteOf(host, config.zone)
          : '';
    if (name === null) return refuse('NOT_FOUND', id);
    if (
      (caller.door !== 'public' ||
        isInternalSites ||
        isCliSites ||
        isPrivateSite) &&
      request.headers.has('cf-connecting-ip')
    ) {
      return refuse('NOT_FOUND', id);
    }

    let verified: Promise<string | null> | null = null;
    const identity = (): Promise<string | null> => {
      const token = caller.bearer;
      if (token === null || !looksLikeJwt(token)) return Promise.resolve(null);
      verified ??= verifyIdToken(token, config).catch((cause: unknown) => {
        logCause(id, 'verifying an id token', cause);
        return null;
      });
      return verified;
    };
    const ctx: Ctx = {
      config,
      sql,
      pg,
      depot,
      sites,
      server,
      id,
      host,
      port: portOf(request),
      caller,
      engine,
      identity,
    };
    if (path === null) {
      return name === ''
        ? refuse('NOT_FOUND', id)
        : notHere(host, config.zone, 404, id, portOf(request));
    }

    try {
      if (isInternalSites) {
        return await internalSitesApi(request, ctx, path.split('/'));
      }
      if (isCliSites) {
        return await cliSitesApi(request, ctx, path.split('/'));
      }
      if (isPrivateSite) {
        return await servePrivateSite(request, ctx, path.split('/'));
      }
      return name === ''
        ? await apex(request, ctx, path)
        : await site(request, ctx, name, path);
    } catch (cause) {
      logCause(id, `${request.method} ${path}`, cause);
      return refuse('STORAGE_FAILURE', id);
    }
  };
  const kthx = answer as Kthx;
  kthx.close = () => pg.close();
  return kthx;
}

const SWEEP_MS = 24 * 60 * 60 * 1000;
const SITE_SWEEP_MS = 10 * 60 * 1000;

export async function start(): Promise<Bun.Server<unknown>> {
  const config = readConfig();
  const sql = createClient(config.databaseUrl);
  const ran = await migrate(sql);
  if (ran.length > 0) console.log(`migrated: ${ran.join(', ')}`);

  const pg = new Pg(config, sql);
  await pg.bootstrap();

  const depot =
    config.bucket === null
      ? diskDepot(join(tmpdir(), 'kthx-depot'))
      : bucketDepot(config.bucket);
  const federation = await loadDeploymentFederation();
  if (federation === null && !Bun.env.STORAGE_EMULATOR_HOST) {
    throw new Error(
      'KTHX_SITES_BUCKET needs GOOGLE_APPLICATION_CREDENTIALS, or STORAGE_EMULATOR_HOST for a local run',
    );
  }
  const sites = new Sites({
    bucketName: config.sitesBucket,
    auth:
      federation === null
        ? { token: () => 'emulator' }
        : federatedAuth(federation),
  });
  const fetch = handler(config, sql, depot, sites, pg);

  const server = Bun.serve({
    port: config.port,
    idleTimeout: 30,
    maxRequestBodySize: MAX_BODY_BYTES,
    fetch,
    websocket,
  });
  console.log(`kthx serving ${config.zone} on :${server.port}`);

  void pg
    .repairAll()
    .then((failed) => {
      if (failed.length > 0) {
        console.error(`sites still to repair: ${failed.join(', ')}`);
      }
    })
    .catch((cause: unknown) => logCause('boot', 'repairing sites', cause));

  const sweep = setInterval(() => {
    void pg
      .sweep()
      .then((dropped) => {
        if (dropped.length > 0) console.log(`swept: ${dropped.join(', ')}`);
      })
      .catch((cause: unknown) => logCause('sweep', 'dropping orphans', cause));
  }, SWEEP_MS);
  sweep.unref();

  const siteSweep = setInterval(() => {
    void sweepSites({ sql, pg, depot, sites, id: 'sweep' })
      .then((erased) => {
        if (erased.length > 0) console.log(`erased: ${erased.join(', ')}`);
      })
      .catch((cause: unknown) => logCause('sweep', 'erasing sites', cause));
  }, SITE_SWEEP_MS);
  siteSweep.unref();
  return server;
}

if (import.meta.main) await start();
