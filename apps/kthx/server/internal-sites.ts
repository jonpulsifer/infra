import { createHmac } from 'node:crypto';
import {
  listGcsObjects,
  openGcsObject,
  writeGcsObject,
} from '@repo/archive/gcs';
import {
  clearSiteObjects,
  FILE_CACHE_CONTROL,
  isPreconditionFailure,
  isPrivateStorage,
  MARKER,
  type Marker,
  readMarker,
  readSiteObject,
  type SiteFile,
  SiteRaced,
  type SiteVisibility,
  writeMarker,
} from './bucket.ts';
import { createGcsFile } from './depot.ts';
import { bodyOf, dbApi, isPlainObject } from './documents.ts';
import { filesApi, legalPath } from './files.ts';
import {
  deleteSiteGrant,
  effectiveSiteRole,
  listAllGrants,
  listSiteGrants,
  listSubjectGrants,
  normalizeSubject,
  parseSiteRole,
  roleSatisfies,
  type SiteRole,
  upsertSiteGrant,
} from './grants.ts';
import {
  bodyWithin,
  internalSiteRequest,
  logCause,
  ok,
  refuse,
  siteUrl,
  timingSafeEquals,
} from './http.ts';
import { householdPersonOf, mintHandoffToken } from './me.ts';
import { contentType } from './mime.ts';
import { nameProblem } from './names.ts';
import { notHere } from './pages.ts';
import {
  isSiteToken,
  mintSiteToken,
  resolveSiteToken,
  revokeSiteToken,
} from './site-tokens.ts';
import {
  type Ctx,
  canBrowsePrivateSite,
  deleteSite,
  ensureSite,
  nameStanding,
  opensZone,
  report,
  siteDirectory,
} from './sites.ts';

const MAX_DEPLOY_FILES = 2000;
const MAX_DEPLOY_BYTES = 32 * 1024 * 1024;
const MAX_READ_BYTES = 2 * 1024 * 1024;
const MAX_INTERNAL_BODY = MAX_DEPLOY_BYTES + 1024 * 1024;
const PRIVATE_PREFIX = 'private-sites';

const ADJECTIVES = [
  'amber',
  'brisk',
  'calm',
  'clear',
  'crisp',
  'dusk',
  'fresh',
  'glow',
  'lunar',
  'mist',
  'neon',
  'quick',
  'solar',
  'swift',
  'vivid',
] as const;

const NOUNS = [
  'anchor',
  'beacon',
  'brook',
  'comet',
  'fjord',
  'harbor',
  'lantern',
  'meadow',
  'orbit',
  'pebble',
  'pulse',
  'raven',
  'ridge',
  'spark',
  'summit',
] as const;

function randomSiteName(): string {
  const adj = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)]!;
  const noun = NOUNS[Math.floor(Math.random() * NOUNS.length)]!;
  const num = 10 + Math.floor(Math.random() * 90);
  return `${adj}-${noun}-${num}`;
}

function bearerFrom(request: Request): string | null {
  const raw =
    request.headers.get('x-kthx-proxy-auth') ??
    request.headers.get('authorization');
  if (!raw) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(raw.trim());
  return match?.[1] ?? null;
}

export async function verifyInternalCaller(
  request: Request,
  ctx: Ctx,
  _segments?: readonly string[],
): Promise<boolean> {
  if (ctx.engine === null) return false;
  const bearer = bearerFrom(request);
  if (bearer === null) return false;
  const subjects = request.headers.has('x-kthx-private-preview')
    ? ctx.config.internalSubjects.filter(
        (subject) => subject === 'system:serviceaccount:mate:mate',
      )
    : ctx.config.internalSubjects;
  const verdict = await ctx.engine.verify(bearer, subjects);
  return verdict.ok;
}

function cleanRelativePath(raw: string): string | null {
  const normalized = raw.replaceAll('\\', '/').replace(/^\/+/, '');
  if (!normalized || normalized.length > 512) return null;
  const parts = normalized.split('/');
  if (
    parts.some(
      (seg) => !seg || seg === '.' || seg === '..' || seg.startsWith('.'),
    )
  ) {
    return null;
  }
  if (
    parts[0] === 'node_modules' ||
    parts[0] === 'api' ||
    parts[0] === 'files'
  ) {
    return null;
  }
  if (normalized === 'kthx.json' || normalized === MARKER) return null;
  return normalized;
}

function parseVisibilityInput(raw: unknown): SiteVisibility | null {
  if (
    raw === 'public' ||
    raw === 'unlisted' ||
    raw === 'household' ||
    raw === 'private'
  ) {
    return raw;
  }
  return null;
}

const LOGIN = /^[^\s@]+@[^\s@]+$/;

function parseOwnerInput(raw: unknown): string | null | 'INVALID' {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') return 'INVALID';
  const login = raw.trim().toLowerCase();
  return LOGIN.test(login) ? login : 'INVALID';
}

interface ParsedFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

function parseFilesInput(raw: unknown): ParsedFile[] | null {
  if (!Array.isArray(raw)) return null;
  if (raw.length > MAX_DEPLOY_FILES) return null;
  const seen = new Set<string>();
  const out: ParsedFile[] = [];
  let total = 0;
  for (const item of raw) {
    if (!isPlainObject(item)) return null;
    if (typeof item.path !== 'string' || typeof item.content !== 'string') {
      return null;
    }
    const path = cleanRelativePath(item.path);
    if (path === null || seen.has(path)) return null;
    seen.add(path);
    const encoding = item.encoding === 'base64' ? 'base64' : 'utf8';
    const bytes =
      encoding === 'base64'
        ? new Uint8Array(Buffer.from(item.content, 'base64'))
        : new TextEncoder().encode(item.content);
    total += bytes.byteLength;
    if (total > MAX_DEPLOY_BYTES) return null;
    out.push({ path, bytes });
  }
  return out;
}

function privateObjectName(site: string, path: string): string {
  return `${PRIVATE_PREFIX}/${site}/${path}`;
}

async function listActiveFiles(
  ctx: Ctx,
  marker: Marker,
  selection?: { paths: Set<string> | null; requireAll?: boolean },
  omit?: (path: string, size: number) => boolean,
): Promise<Map<string, Uint8Array>> {
  let remaining = MAX_DEPLOY_BYTES;
  const files = new Map<string, Uint8Array>();
  if (isPrivateStorage(marker.visibility)) {
    const prefix = `${PRIVATE_PREFIX}/${marker.name}/`;
    const names = (await ctx.depot.list?.(prefix)) ?? [];
    for (const { name: objectName, size } of names) {
      const path = objectName.slice(prefix.length);
      if (selection?.paths && !selection.paths.has(path)) continue;
      if (omit?.(path, size)) continue;
      const stream = await ctx.depot.open(
        objectName,
        selection ? remaining : MAX_READ_BYTES,
      );
      if (stream === null) continue;
      const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
      remaining -= bytes.byteLength;
      files.set(path, bytes);
    }
    return files;
  }

  const prefix = `${marker.name}/`;
  const objects = await listGcsObjects({
    bucketName: ctx.sites.bucket.bucketName,
    auth: ctx.sites.bucket.auth,
    prefix,
  });
  for (const object of objects) {
    const path = object.name.slice(prefix.length);
    if (path === MARKER || (selection?.paths && !selection.paths.has(path)))
      continue;
    if (omit?.(path, object.size)) continue;
    const bytes = await readSiteObject(
      ctx.sites.bucket,
      marker.name,
      path,
      selection ? remaining : MAX_READ_BYTES,
    );
    if (bytes === null && selection?.requireAll) throw new SiteRaced();
    if (bytes !== null) {
      remaining -= bytes.byteLength;
      files.set(path, bytes);
    }
  }
  return files;
}

async function stagePrivateCopy(ctx: Ctx, marker: Marker): Promise<void> {
  const existing = await listActiveFiles(ctx, marker, {
    paths: null,
    requireAll: true,
  });
  const files = Array.from(existing, ([path, bytes]) => ({ path, bytes }));
  await writePrivateFiles(ctx, marker.name, files, true);
  for (const { path, bytes } of files) {
    const stream = await ctx.depot.open(
      privateObjectName(marker.name, path),
      bytes.byteLength,
    );
    if (
      !stream ||
      !Buffer.from(await new Response(stream).arrayBuffer()).equals(bytes)
    )
      throw new Error('Private site copy verification failed');
  }
}

async function writePrivateFiles(
  ctx: Ctx,
  name: string,
  files: readonly SiteFile[],
  deleteMissing: boolean,
): Promise<{ uploaded: string[]; deleted: string[] }> {
  const prefix = `${PRIVATE_PREFIX}/${name}/`;
  const existing = new Set(
    ((await ctx.depot.list?.(prefix)) ?? []).map((one) =>
      one.name.slice(prefix.length),
    ),
  );
  const uploaded: string[] = [];
  for (const file of files) {
    await ctx.depot.put(privateObjectName(name, file.path), file.bytes);
    uploaded.push(file.path);
  }
  const deleted: string[] = [];
  if (deleteMissing) {
    const wanted = new Set(files.map((one) => one.path));
    for (const path of existing) {
      if (!wanted.has(path)) {
        await ctx.depot.delete(privateObjectName(name, path));
        deleted.push(path);
      }
    }
  }
  return { uploaded, deleted };
}

async function writePublicFiles(
  ctx: Ctx,
  name: string,
  files: readonly SiteFile[],
  deleteMissing: boolean,
  marker: Marker,
): Promise<{ uploaded: string[]; deleted: string[]; marker: Marker }> {
  if (deleteMissing) {
    const synced = await ctx.sites.publish(
      name,
      files,
      marker.owner,
      marker.generation,
      marker.visibility,
    );
    return {
      uploaded: [...synced.uploaded],
      deleted: [...synced.deleted],
      marker: synced.marker,
    };
  }

  const isHtml = (path: string) => /\.html?$/i.test(path);
  const ordered = [
    ...files.filter((file) => !isHtml(file.path)),
    ...files.filter((file) => isHtml(file.path)),
  ];
  for (const file of ordered) {
    await writeGcsObject({
      bucketName: ctx.sites.bucket.bucketName,
      objectName: `${name}/${file.path}`,
      auth: ctx.sites.bucket.auth,
      bytes: file.bytes,
      contentType: contentType(file.path),
      cacheControl: FILE_CACHE_CONTROL,
    });
  }
  const updated = await writeMarker(
    ctx.sites.bucket,
    name,
    marker.owner,
    marker,
    new Date(),
    marker.visibility,
  );
  ctx.sites.forget(name);
  return {
    uploaded: ordered.map((file) => file.path),
    deleted: [],
    marker: updated,
  };
}

function actingOwner(request: Request): string | null {
  return (
    request.headers.get('x-kthx-owner-login')?.trim().toLowerCase() || null
  );
}

function principalKind(request: Request): 'human' | 'agent' {
  return request.headers.get('x-kthx-principal-kind')?.trim().toLowerCase() ===
    'agent'
    ? 'agent'
    : 'human';
}

function isActingAdmin(request: Request, ctx: Ctx, owner: string): boolean {
  if (principalKind(request) === 'agent') return false;
  if (request.headers.get('x-kthx-role')?.trim().toLowerCase() === 'admin') {
    return true;
  }
  if (request.headers.get('x-kthx-crew-session') === '1') return false;
  return ctx.config.adminLogins.includes(owner);
}

async function internalSiteRole(
  request: Request,
  ctx: Ctx,
  marker: Marker,
  login: string,
): Promise<SiteRole | null> {
  return effectiveSiteRole(ctx.sql, marker, login, {
    isGlobalAdmin: isActingAdmin(request, ctx, login),
  });
}

async function grantInitialAdmins(
  request: Request,
  ctx: Ctx,
  site: string,
  owner: string,
): Promise<void> {
  const subjects = new Set<string>([owner]);
  const createdByHeader = request.headers.get('x-kthx-created-by')?.trim();
  const createdBy = createdByHeader ? normalizeSubject(createdByHeader) : null;
  if (createdBy !== null) subjects.add(createdBy);
  for (const adminLogin of ctx.config.adminLogins) {
    const normalized = normalizeSubject(adminLogin);
    if (normalized !== null) subjects.add(normalized);
  }
  for (const subject of subjects) {
    await upsertSiteGrant(ctx.sql, {
      site,
      subject,
      role: 'admin',
      grantedBy: owner,
    });
  }
}

export async function internalSitesApi(
  request: Request,
  ctx: Ctx,
  segments: readonly string[],
): Promise<Response> {
  if (!(await verifyInternalCaller(request, ctx, segments))) {
    return refuse('FORBIDDEN', ctx.id);
  }
  const login = actingOwner(request);
  if (login === null) return refuse('UNAUTHENTICATED', ctx.id);

  const source = request.headers.get('x-kthx-private-preview');
  if (source !== null) {
    const human = normalizeSubject(
      request.headers.get('x-kthx-created-by') ?? '',
    );
    if (
      segments[3] !== 'sites' ||
      principalKind(request) !== 'agent' ||
      !human ||
      human === login ||
      (source !== '-' && nameProblem(source) !== null)
    )
      return refuse('FORBIDDEN', ctx.id);
    const name = segments[4];
    if (
      segments.length === 5 &&
      name === 'preview-create' &&
      request.method === 'POST'
    )
      return createSite(request, ctx, login, source);
    if (
      segments.length === 6 &&
      name &&
      nameProblem(name) === null &&
      segments[5] === 'preview-files'
    ) {
      if (request.method === 'PUT' && name !== source)
        return writeFiles(request, ctx, name, login, true, human);
    }
    return refuse('FORBIDDEN', ctx.id);
  }

  if (segments[3] === 'grants') {
    if (segments.length === 4 && request.method === 'GET') {
      return listGrantsEndpoint(request, ctx, login);
    }
    return refuse('NOT_FOUND', ctx.id);
  }

  if (segments[3] === 'tokens') {
    if (segments.length === 4 && request.method === 'POST') {
      return issueSiteTokenEndpoint(request, ctx, login);
    }
    if (segments.length === 4 && request.method === 'DELETE') {
      return revokeSiteTokenEndpoint(request, ctx, login);
    }
    return refuse('NOT_FOUND', ctx.id);
  }

  if (segments[3] !== 'sites') return refuse('NOT_FOUND', ctx.id);

  if (segments.length === 4 && request.method === 'GET') {
    const scope = new URL(request.url).searchParams.get('scope');
    if (scope === 'all') return everySite(request, ctx, login);
    if (scope !== null) return refuse('INVALID_QUERY', ctx.id);
    return siteDirectory(request, ctx, {
      subject: login,
      isGlobalAdmin:
        request.headers.get('x-kthx-crew-session') === '1'
          ? isActingAdmin(request, ctx, login)
          : principalKind(request) === 'human' &&
            ctx.config.adminLogins.includes(login),
      tokenLimit: null,
    });
  }
  if (segments.length === 4 && request.method === 'POST') {
    return createSite(request, ctx, login);
  }
  if (segments.length < 5) return refuse('NOT_FOUND', ctx.id);

  let name: string;
  try {
    name = decodeURIComponent(segments[4] ?? '')
      .trim()
      .toLowerCase();
  } catch {
    return refuse('NOT_FOUND', ctx.id);
  }
  if (nameProblem(name) !== null) return refuse('NOT_FOUND', ctx.id);

  if (segments.length === 5) {
    if (request.method === 'GET')
      return getInternalSite(request, ctx, name, login);
    if (request.method === 'PATCH')
      return updateSite(request, ctx, name, login);
    if (request.method === 'DELETE') {
      return removeInternalSite(request, ctx, name, login);
    }
    return refuse('METHOD_NOT_ALLOWED', ctx.id);
  }

  const sub = segments[5];
  if (segments.length === 6 && sub === 'viewers') {
    const marker = await ctx.sites.marker(name);
    if (marker?.visibility !== 'private') return refuse('NOT_FOUND', ctx.id);
    if (!ownsInvitations(request, marker, login))
      return refuse('FORBIDDEN', ctx.id);
    if (request.method !== 'PUT') return refuse('METHOD_NOT_ALLOWED', ctx.id);
    const read = await bodyOf(request, 16 * 1024);
    if ('code' in read) return refuse(read.code, ctx.id);
    if (
      !isPlainObject(read.json) ||
      typeof read.json.subject !== 'string' ||
      typeof read.json.invited !== 'boolean'
    )
      return refuse('MALFORMED_REQUEST', ctx.id);
    const subject = normalizeSubject(read.json.subject);
    if (!subject || subject === login)
      return refuse('MALFORMED_REQUEST', ctx.id);
    if (read.json.invited) {
      await ctx.sql`insert into site_viewers (site, access_epoch, subject) values (${name}, ${marker.accessEpoch}, ${subject}) on conflict do nothing`;
    } else {
      await ctx.sql`delete from site_viewers where site = ${name} and access_epoch = ${marker.accessEpoch} and subject = ${subject}`;
    }
    return ok({ subject, invited: read.json.invited }, ctx.id);
  }

  if (
    segments.length === 6 &&
    sub === 'preview-files' &&
    request.method === 'PUT'
  )
    return writeFiles(request, ctx, name, login, true);
  if (segments.length === 6 && sub === 'files') {
    if (request.method === 'GET') return readFiles(request, ctx, name, login);
    if (request.method === 'PUT') return writeFiles(request, ctx, name, login);
    if (request.method === 'POST')
      return importAudio(request, ctx, name, login);
    return refuse('METHOD_NOT_ALLOWED', ctx.id);
  }
  if (
    segments.length === 7 &&
    sub === 'db' &&
    segments[6] === 'query' &&
    request.method === 'POST'
  ) {
    return querySiteDb(request, ctx, name, login);
  }
  if (
    segments.length === 7 &&
    sub === 'db' &&
    segments[6] === 'write' &&
    request.method === 'POST'
  ) {
    return writeSiteDocument(request, ctx, name, login);
  }
  if (segments.length === 6 && sub === 'handoff' && request.method === 'POST') {
    return createHandoff(request, ctx, name, login);
  }
  if (segments.length === 6 && sub === 'uploads' && request.method === 'GET') {
    return listSiteUploads(request, ctx, name, login);
  }
  if (segments.length === 6 && sub === 'grants') {
    if (request.method === 'GET') {
      return listSiteGrantsEndpoint(request, ctx, name, login);
    }
    if (request.method === 'PUT' || request.method === 'POST') {
      return upsertSiteGrantEndpoint(request, ctx, name, login);
    }
    return refuse('METHOD_NOT_ALLOWED', ctx.id);
  }
  if (segments.length === 7 && sub === 'grants') {
    if (request.method === 'DELETE') {
      let subject: string;
      try {
        subject = decodeURIComponent(segments[6] ?? '');
      } catch {
        return refuse('NOT_FOUND', ctx.id);
      }
      return deleteSiteGrantEndpoint(request, ctx, name, login, subject);
    }
    return refuse('METHOD_NOT_ALLOWED', ctx.id);
  }
  return refuse('NOT_FOUND', ctx.id);
}

async function everySite(
  request: Request,
  ctx: Ctx,
  login: string,
): Promise<Response> {
  if (!isActingAdmin(request, ctx, login)) return refuse('FORBIDDEN', ctx.id);
  const markers = await ctx.sites.all();
  const sorted = [...markers].sort(
    (a, b) =>
      (b.deployed ?? '').localeCompare(a.deployed ?? '') ||
      a.name.localeCompare(b.name),
  );
  return ok(
    {
      signedInAs: login,
      items: sorted.map((marker) => ({
        name: marker.name,
        url: siteUrl(ctx.config.zone, marker.name, ctx.port, marker.visibility),
        owner: marker.owner,
        deployed: marker.deployed,
        visibility: marker.visibility,
      })),
      next: null,
    },
    ctx.id,
  );
}

function previewProof(
  ctx: Ctx,
  marker: Marker,
  login: string,
  source: string,
): string {
  return createHmac('sha256', ctx.config.meKey)
    .update(
      'private-preview:' +
        JSON.stringify([
          marker.name,
          marker.accessEpoch,
          marker.owner,
          login,
          source,
        ]),
    )
    .digest('base64url');
}

async function createSite(
  request: Request,
  ctx: Ctx,
  login: string,
  previewSource?: string,
): Promise<Response> {
  const read = await bodyOf(request, MAX_INTERNAL_BODY);
  if ('code' in read) return refuse(read.code, ctx.id);
  if (!isPlainObject(read.json)) return refuse('MALFORMED_REQUEST', ctx.id);

  const visibility =
    read.json.visibility === undefined
      ? 'unlisted'
      : parseVisibilityInput(read.json.visibility);
  if (visibility === null) return refuse('MALFORMED_REQUEST', ctx.id);

  const files =
    read.json.files === undefined ? [] : parseFilesInput(read.json.files);
  if (files === null) return refuse('MALFORMED_REQUEST', ctx.id);

  if (
    previewSource !== undefined &&
    (visibility !== 'private' || read.json.name !== undefined)
  )
    return refuse('FORBIDDEN', ctx.id);
  if (read.json.copyAudioPaths !== undefined) {
    const paths = read.json.copyAudioPaths;
    if (
      !previewSource ||
      previewSource === '-' ||
      !Array.isArray(paths) ||
      !paths.length ||
      paths.length + files.length > MAX_DEPLOY_FILES
    )
      return refuse('MALFORMED_REQUEST', ctx.id);
    const selected = new Set<string>();
    const inline = new Set(files.map((f) => f.path));
    for (const path of paths) {
      if (
        typeof path !== 'string' ||
        cleanRelativePath(path) !== path ||
        !contentType(path).startsWith('audio/') ||
        inline.has(path) ||
        selected.has(path)
      )
        return refuse('MALFORMED_REQUEST', ctx.id);
      selected.add(path);
    }
    const marker = await readMarker(ctx.sites.bucket, previewSource);
    if (
      !marker ||
      !roleSatisfies(
        await internalSiteRole(request, ctx, marker, login),
        'viewer',
      )
    )
      return refuse('FORBIDDEN', ctx.id);
    if (marker.generation !== read.json.sourceGeneration)
      return refuse('PRECONDITION_FAILED', ctx.id);
    const audio = await listActiveFiles(ctx, marker, { paths: selected });
    if (
      (await readMarker(ctx.sites.bucket, previewSource))?.generation !==
      marker.generation
    )
      return refuse('PRECONDITION_FAILED', ctx.id);
    let total = files.reduce((sum, file) => sum + file.bytes.byteLength, 0);
    for (const path of selected) {
      const bytes = audio.get(path);
      if (!bytes) return refuse('NOT_FOUND', ctx.id);
      total += bytes.byteLength;
      if (total > MAX_DEPLOY_BYTES) return refuse('MALFORMED_REQUEST', ctx.id);
      files.push({ path, bytes });
    }
  }
  let chosenName: string | null = null;
  if (read.json.name !== undefined) {
    if (typeof read.json.name !== 'string') {
      return refuse('INVALID_NAME', ctx.id);
    }
    const candidate = read.json.name.trim().toLowerCase();
    const prob = nameProblem(candidate);
    if (prob !== null) return refuse(prob, ctx.id);
    const standing = await nameStanding(ctx, candidate);
    if (!standing.available) return refuse('TAKEN', ctx.id);
    chosenName = candidate;
  } else {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const candidate = randomSiteName();
      if (
        candidate !== previewSource &&
        (await nameStanding(ctx, candidate)).available
      ) {
        chosenName = candidate;
        break;
      }
    }
    if (chosenName === null) return refuse('BUSY', ctx.id);
  }

  const creator = normalizeSubject(
    request.headers.get('x-kthx-created-by') ?? '',
  );
  const owner =
    visibility === 'private' && principalKind(request) === 'agent' && creator
      ? creator
      : login;
  let marker = await ctx.sites.claim(chosenName, owner, visibility);
  if (marker === null) return refuse('TAKEN', ctx.id);

  if (files.length > 0) {
    if (isPrivateStorage(visibility)) {
      await writePrivateFiles(ctx, chosenName, files, false);
      marker = await writeMarker(
        ctx.sites.bucket,
        chosenName,
        owner,
        marker,
        new Date(),
        visibility,
      );
      ctx.sites.forget(chosenName);
    } else {
      const res = await writePublicFiles(ctx, chosenName, files, false, marker);
      marker = res.marker;
    }
  }
  if (previewSource === undefined)
    await grantInitialAdmins(request, ctx, chosenName, login);

  return ok(
    {
      ...(previewSource !== undefined
        ? { previewProof: previewProof(ctx, marker, login, previewSource) }
        : {}),
      name: chosenName,
      url: siteUrl(ctx.config.zone, chosenName, ctx.port, marker.visibility),
      owner,
      visibility: marker.visibility,
      generation: marker.generation,
    },
    ctx.id,
    201,
  );
}

async function getInternalSite(
  request: Request,
  ctx: Ctx,
  name: string,
  login: string,
): Promise<Response> {
  const marker = await ctx.sites.marker(name);
  if (marker === null) return refuse('NOT_FOUND', ctx.id);
  const role = await internalSiteRole(request, ctx, marker, login);
  if (!roleSatisfies(role, 'viewer')) return refuse('FORBIDDEN', ctx.id);
  return ok(
    {
      ...(await report(ctx, marker)),
      role,
    },
    ctx.id,
  );
}

async function readFiles(
  request: Request,
  ctx: Ctx,
  name: string,
  login: string,
): Promise<Response> {
  const marker = await ctx.sites.marker(name);
  if (marker === null) return refuse('NOT_FOUND', ctx.id);
  const role = await internalSiteRole(request, ctx, marker, login);
  if (!roleSatisfies(role, 'viewer')) return refuse('FORBIDDEN', ctx.id);

  const params = new URL(request.url).searchParams;
  const textOnly = params.get('textOnly') === '1';
  const pathsParam = params.get('paths');
  const wanted = pathsParam
    ? new Set(
        pathsParam
          .split(',')
          .map((p) => cleanRelativePath(p))
          .filter((p): p is string => p !== null),
      )
    : null;

  // Only the station publisher needs one full recording per request.
  const recording =
    !textOnly &&
    wanted?.size === 1 &&
    principalKind(request) === 'agent' &&
    login === 'disco-studio-agent@kthx.dev' &&
    name === 'radio-folly' &&
    marker.visibility === 'household' &&
    /^(?:audio\/|vol2\/)?[a-z0-9-]+\.(mp3|wav)$/.test([...wanted][0] ?? '');
  let textBudget = 64 * 1024;
  const items: Array<{
    path: string;
    content?: string;
    omitted?: boolean;
    encoding: 'utf8' | 'base64';
    size: number;
    contentType: string;
  }> = [];
  const all = await listActiveFiles(
    ctx,
    marker,
    textOnly || recording ? { paths: wanted } : undefined,
    (path, size) => {
      if (wanted && !wanted.has(path)) return true;
      const type = contentType(path);
      if (
        (!textOnly &&
          size <= (recording ? MAX_DEPLOY_BYTES : MAX_READ_BYTES)) ||
        !type.startsWith('audio/')
      )
        return false;
      items.push({
        path,
        size,
        contentType: type,
        omitted: true,
        encoding: 'base64',
      });
      return true;
    },
  );
  for (const [path, bytes] of [...all.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const type = contentType(path);
    const isText =
      type.startsWith('text/') ||
      type === 'application/json' ||
      type === 'application/xml' ||
      type === 'image/svg+xml' ||
      type === 'application/manifest+json';
    if (textOnly && (!isText || bytes.byteLength > textBudget)) {
      items.push({
        path,
        omitted: true,
        encoding: isText ? 'utf8' : 'base64',
        size: bytes.byteLength,
        contentType: type,
      });
      continue;
    }
    textBudget -= bytes.byteLength;
    items.push({
      path,
      content: isText
        ? new TextDecoder().decode(bytes)
        : Buffer.from(bytes).toString('base64'),
      encoding: isText ? 'utf8' : 'base64',
      size: bytes.byteLength,
      contentType: type,
    });
  }
  if (
    (textOnly || recording) &&
    (await readMarker(ctx.sites.bucket, name))?.generation !== marker.generation
  )
    return refuse('PRECONDITION_FAILED', ctx.id);
  return ok(
    {
      name,
      visibility: marker.visibility,
      generation: marker.generation,
      canWrite: roleSatisfies(role, 'editor'),
      files: items.sort((a, b) => a.path.localeCompare(b.path)),
    },
    ctx.id,
  );
}

async function importAudio(
  request: Request,
  ctx: Ctx,
  name: string,
  login: string,
): Promise<Response> {
  const marker = await ctx.sites.marker(name);
  if (!marker) return refuse('NOT_FOUND', ctx.id);
  const role = await internalSiteRole(request, ctx, marker, login);
  if (!roleSatisfies(role, 'editor')) return refuse('FORBIDDEN', ctx.id);

  const expected = request.headers.get('if-match');
  if (expected !== null && expected !== `"${marker.generation}"`)
    return refuse('PRECONDITION_FAILED', ctx.id);
  const paths = new URL(request.url).searchParams.getAll('path');
  const path = paths[0];
  if (
    paths.length !== 1 ||
    !path ||
    !legalPath(path) ||
    cleanRelativePath(path) !== path ||
    !/\.(mp3|wav|ogg)$/i.test(path)
  )
    return refuse('INVALID_PATH', ctx.id);
  if (
    request.headers.get('content-type')?.toLowerCase() !==
    'application/octet-stream'
  )
    return refuse('MALFORMED_REQUEST', ctx.id);
  if (Number(request.headers.get('content-length')) > MAX_DEPLOY_BYTES)
    return refuse('TOO_LARGE', ctx.id);
  ctx.server?.timeout(request, 130);
  let bytes: Uint8Array | null;
  try {
    bytes = await bodyWithin(request, 120_000, MAX_DEPLOY_BYTES);
  } catch {
    return refuse('TIMEOUT', ctx.id);
  }
  if (!bytes) return refuse('TOO_LARGE', ctx.id);
  if (!bytes.length) return refuse('MALFORMED_REQUEST', ctx.id);
  if (
    (await readMarker(ctx.sites.bucket, name))?.generation !== marker.generation
  )
    return refuse('PRECONDITION_FAILED', ctx.id);
  if (
    !roleSatisfies(
      await internalSiteRole(request, ctx, marker, login),
      'editor',
    )
  )
    return refuse('FORBIDDEN', ctx.id);

  const { visibility } = marker;
  const restricted = isPrivateStorage(visibility);
  const objectName = restricted
    ? privateObjectName(name, path)
    : `${name}/${path}`;
  const created = restricted
    ? await ctx.depot.create(objectName, bytes)
    : await createGcsFile(ctx.sites.bucket, objectName, bytes);
  if (!created) return refuse('EXISTS', ctx.id);
  const stream = restricted
    ? await ctx.depot.open(objectName, bytes.length)
    : await openGcsObject({
        ...ctx.sites.bucket,
        objectName,
        maxBytes: bytes.length,
      });
  if (!stream) return refuse('STORAGE_FAILURE', ctx.id);
  const stored = Buffer.from(await new Response(stream).arrayBuffer());
  if (!stored.equals(bytes)) return refuse('STORAGE_FAILURE', ctx.id);
  const sha256 = new Bun.CryptoHasher('sha256').update(stored).digest('hex');
  try {
    const { generation } = await writeMarker(
      ctx.sites.bucket,
      name,
      marker.owner,
      marker,
      new Date(),
      visibility,
    );
    ctx.sites.forget(name);
    return ok(
      { name, path, visibility, generation, bytes: stored.length, sha256 },
      ctx.id,
      201,
    );
  } catch (cause) {
    if (isPreconditionFailure(cause))
      return refuse('PRECONDITION_FAILED', ctx.id);
    throw cause;
  }
}

async function writeFiles(
  request: Request,
  ctx: Ctx,
  name: string,
  login: string,
  preview = false,
  previewHuman?: string,
): Promise<Response> {
  const marker = await ctx.sites.marker(name);
  if (marker === null) return refuse('NOT_FOUND', ctx.id);
  if (
    marker.owner !== previewHuman &&
    !roleSatisfies(
      await internalSiteRole(request, ctx, marker, login),
      'editor',
    )
  ) {
    return refuse('FORBIDDEN', ctx.id);
  }

  const read = await bodyOf(request, MAX_INTERNAL_BODY);
  if ('code' in read) return refuse(read.code, ctx.id);
  if (!isPlainObject(read.json)) return refuse('MALFORMED_REQUEST', ctx.id);

  const files = parseFilesInput(read.json.files);
  if (files === null) return refuse('MALFORMED_REQUEST', ctx.id);
  if (
    previewHuman &&
    (typeof read.json.previewProof !== 'string' ||
      !timingSafeEquals(
        read.json.previewProof,
        previewProof(
          ctx,
          marker,
          login,
          request.headers.get('x-kthx-private-preview') ?? '',
        ),
      ))
  )
    return refuse('FORBIDDEN', ctx.id);
  const deleteMissing = read.json.deleteMissing === true;
  if (
    preview &&
    (deleteMissing ||
      marker.visibility !== 'private' ||
      marker.owner !==
        normalizeSubject(request.headers.get('x-kthx-created-by') ?? '') ||
      principalKind(request) !== 'agent' ||
      marker.generation !== read.json.generation ||
      (await readMarker(ctx.sites.bucket, name))?.generation !==
        marker.generation)
  )
    return refuse('FORBIDDEN', ctx.id);

  try {
    if (isPrivateStorage(marker.visibility)) {
      const written = await writePrivateFiles(ctx, name, files, deleteMissing);
      const nextMarker = await writeMarker(
        ctx.sites.bucket,
        name,
        marker.owner,
        marker,
        new Date(),
        marker.visibility,
      );
      ctx.sites.forget(name);
      return ok(
        {
          name,
          url: siteUrl(ctx.config.zone, name, ctx.port, nextMarker.visibility),
          visibility: nextMarker.visibility,
          generation: nextMarker.generation,
          uploaded: written.uploaded,
          deleted: written.deleted,
        },
        ctx.id,
      );
    }

    const written = await writePublicFiles(
      ctx,
      name,
      files,
      deleteMissing,
      marker,
    );
    return ok(
      {
        name,
        url: siteUrl(
          ctx.config.zone,
          name,
          ctx.port,
          written.marker.visibility,
        ),
        visibility: written.marker.visibility,
        generation: written.marker.generation,
        uploaded: written.uploaded,
        deleted: written.deleted,
      },
      ctx.id,
    );
  } catch (cause) {
    if (cause instanceof SiteRaced) {
      return refuse('PRECONDITION_FAILED', ctx.id);
    }
    logCause(ctx.id, `internal writeFiles ${name}`, cause);
    return refuse('STORAGE_FAILURE', ctx.id);
  }
}

async function updateSite(
  request: Request,
  ctx: Ctx,
  name: string,
  login: string,
): Promise<Response> {
  const marker = await ctx.sites.marker(name);
  if (marker === null) return refuse('NOT_FOUND', ctx.id);
  const role = await internalSiteRole(request, ctx, marker, login);
  if (!roleSatisfies(role, 'admin')) {
    return refuse('FORBIDDEN', ctx.id);
  }

  const read = await bodyOf(request, 64 * 1024);
  if ('code' in read) return refuse(read.code, ctx.id);
  if (!isPlainObject(read.json)) return refuse('MALFORMED_REQUEST', ctx.id);

  const nextVisibility =
    read.json.visibility === undefined
      ? marker.visibility
      : parseVisibilityInput(read.json.visibility);
  if (nextVisibility === null) return refuse('MALFORMED_REQUEST', ctx.id);

  if (read.json.expectedOwner !== undefined) {
    const expected = parseOwnerInput(read.json.expectedOwner);
    if (expected === null || expected === 'INVALID')
      return refuse('MALFORMED_REQUEST', ctx.id);
    if (expected !== marker.owner) return refuse('PRECONDITION_FAILED', ctx.id);
  }
  const askedOwner = parseOwnerInput(read.json.owner);
  if (askedOwner === 'INVALID') return refuse('MALFORMED_REQUEST', ctx.id);
  if (askedOwner !== null && !isActingAdmin(request, ctx, login)) {
    return refuse('FORBIDDEN', ctx.id);
  }
  const nextOwner = askedOwner ?? marker.owner;

  if (nextVisibility === marker.visibility && nextOwner === marker.owner) {
    return ok(
      {
        name,
        url: siteUrl(ctx.config.zone, name, ctx.port, marker.visibility),
        owner: marker.owner,
        visibility: marker.visibility,
        generation: marker.generation,
      },
      ctx.id,
    );
  }

  const stamp =
    nextVisibility === marker.visibility && marker.deployed !== null
      ? new Date(marker.deployed)
      : new Date();

  const wasPrivate = isPrivateStorage(marker.visibility);
  const willBePrivate = isPrivateStorage(nextVisibility);
  const crossingToPrivate = !wasPrivate && willBePrivate;
  const crossingToPublic = wasPrivate && !willBePrivate;

  let updatedMarker = marker;
  if (crossingToPrivate) {
    await stagePrivateCopy(ctx, marker);
    updatedMarker = await writeMarker(
      ctx.sites.bucket,
      name,
      nextOwner,
      marker,
      stamp,
      nextVisibility,
    );
    await clearSiteObjects(ctx.sites.bucket, name);
  } else if (crossingToPublic) {
    const existing = await listActiveFiles(ctx, marker);
    const files: SiteFile[] = [...existing.entries()].map(([path, bytes]) => ({
      path,
      bytes,
    }));
    const synced = await ctx.sites.publish(
      name,
      files,
      nextOwner,
      marker.generation,
      nextVisibility,
    );
    updatedMarker = synced.marker;
    await ctx.depot.removePrefix?.(`${PRIVATE_PREFIX}/${name}/`);
  } else {
    updatedMarker = await writeMarker(
      ctx.sites.bucket,
      name,
      nextOwner,
      marker,
      stamp,
      nextVisibility,
    );
  }
  ctx.sites.forget(name);
  if (nextOwner !== marker.owner && nextOwner !== '') {
    await upsertSiteGrant(ctx.sql, {
      site: name,
      subject: nextOwner,
      role: 'admin',
      grantedBy: login,
    });
  }

  return ok(
    {
      name,
      url: siteUrl(ctx.config.zone, name, ctx.port, updatedMarker.visibility),
      owner: updatedMarker.owner,
      visibility: updatedMarker.visibility,
      generation: updatedMarker.generation,
    },
    ctx.id,
  );
}

async function removeInternalSite(
  request: Request,
  ctx: Ctx,
  name: string,
  login: string,
): Promise<Response> {
  const marker = await ctx.sites.marker(name);
  if (marker === null) return refuse('NOT_FOUND', ctx.id);
  const role = await internalSiteRole(request, ctx, marker, login);
  if (
    !roleSatisfies(role, 'admin') &&
    !opensZone(ctx.caller, ctx.config, login)
  ) {
    return refuse('FORBIDDEN', ctx.id);
  }
  await deleteSite(ctx, name);
  return ok({ deleted: true, name }, ctx.id);
}

async function querySiteDb(
  request: Request,
  ctx: Ctx,
  name: string,
  login: string,
): Promise<Response> {
  const marker = await ctx.sites.marker(name);
  if (marker === null) return refuse('NOT_FOUND', ctx.id);
  if (
    !roleSatisfies(
      await internalSiteRole(request, ctx, marker, login),
      'viewer',
    )
  ) {
    return refuse('FORBIDDEN', ctx.id);
  }

  const read = await bodyOf(request, 128 * 1024);
  if ('code' in read) return refuse(read.code, ctx.id);
  if (!isPlainObject(read.json)) return refuse('MALFORMED_REQUEST', ctx.id);

  await ensureSite(ctx, name, true);

  const collection =
    typeof read.json.collection === 'string' ? read.json.collection.trim() : '';
  if (collection === '') {
    return dbApi(
      new Request(request.url, { method: 'GET' }),
      ctx,
      name,
      ['', 'api', 'db'],
      true,
    );
  }

  const payload = JSON.stringify({
    ...(read.json.where !== undefined ? { where: read.json.where } : {}),
    ...(read.json.orderBy !== undefined ? { orderBy: read.json.orderBy } : {}),
    ...(read.json.limit !== undefined ? { limit: read.json.limit } : {}),
    ...(read.json.offset !== undefined ? { offset: read.json.offset } : {}),
    ...(read.json.count !== undefined ? { count: read.json.count } : {}),
  });
  return dbApi(
    new Request(request.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: payload,
    }),
    ctx,
    name,
    ['', 'api', 'db', encodeURIComponent(collection), 'query'],
    true,
  );
}

async function writeSiteDocument(
  request: Request,
  ctx: Ctx,
  name: string,
  login: string,
): Promise<Response> {
  const marker = await ctx.sites.marker(name);
  if (marker === null) return refuse('NOT_FOUND', ctx.id);
  if (
    !roleSatisfies(
      await internalSiteRole(request, ctx, marker, login),
      'editor',
    )
  ) {
    return refuse('FORBIDDEN', ctx.id);
  }
  const read = await bodyOf(request, 128 * 1024);
  if ('code' in read) return refuse(read.code, ctx.id);
  if (!isPlainObject(read.json)) return refuse('MALFORMED_REQUEST', ctx.id);
  const { collection, id, doc, expectedEtag } = read.json;
  if (
    typeof collection !== 'string' ||
    typeof id !== 'string' ||
    !isPlainObject(doc) ||
    !(
      expectedEtag === null ||
      (typeof expectedEtag === 'string' && /^[a-f0-9]{64}$/.test(expectedEtag))
    )
  ) {
    return refuse('MALFORMED_REQUEST', ctx.id);
  }
  await ensureSite(ctx, name, true);
  return dbApi(
    new Request(new URL('/api/db', request.url), {
      method: expectedEtag === null ? 'PUT' : 'PATCH',
      headers: {
        'content-type': 'application/json',
        ...(expectedEtag === null
          ? { 'if-none-match': '*' }
          : { 'if-match': expectedEtag }),
      },
      body: JSON.stringify(doc),
    }),
    ctx,
    name,
    ['', 'api', 'db', encodeURIComponent(collection), encodeURIComponent(id)],
    false,
  );
}

async function listSiteUploads(
  request: Request,
  ctx: Ctx,
  name: string,
  login: string,
): Promise<Response> {
  const marker = await ctx.sites.marker(name);
  if (marker === null) return refuse('NOT_FOUND', ctx.id);
  if (
    !roleSatisfies(
      await internalSiteRole(request, ctx, marker, login),
      'viewer',
    )
  ) {
    return refuse('FORBIDDEN', ctx.id);
  }
  return filesApi(
    new Request(request.url, { method: 'GET' }),
    ctx,
    name,
    '/api/files',
    { id: 'internal', setCookie: null },
    true,
    marker.visibility,
  );
}

async function listGrantsEndpoint(
  request: Request,
  ctx: Ctx,
  login: string,
): Promise<Response> {
  const rawSubject = new URL(request.url).searchParams.get('subject');
  const admin = isActingAdmin(request, ctx, login);
  let targetSubject: string | undefined;
  if (rawSubject !== null && rawSubject.trim() !== '') {
    const normalized = normalizeSubject(rawSubject);
    if (normalized === null) return refuse('INVALID_QUERY', ctx.id);
    if (normalized !== login && !admin) return refuse('FORBIDDEN', ctx.id);
    targetSubject = normalized;
  } else if (!admin) {
    targetSubject = login;
  }
  const items = await listAllGrants(ctx.sql, targetSubject);
  return ok({ items }, ctx.id);
}

function ownsInvitations(request: Request, marker: Marker, login: string) {
  return (
    marker.owner === login &&
    request.headers.get('x-kthx-principal-kind') === 'human' &&
    normalizeSubject(request.headers.get('x-kthx-person-login') ?? '') === login
  );
}

async function listSiteGrantsEndpoint(
  request: Request,
  ctx: Ctx,
  name: string,
  login: string,
): Promise<Response> {
  const marker = await ctx.sites.marker(name);
  if (marker === null) return refuse('NOT_FOUND', ctx.id);
  const role = await internalSiteRole(request, ctx, marker, login);
  if (!roleSatisfies(role, 'viewer')) return refuse('FORBIDDEN', ctx.id);
  const items = await listSiteGrants(ctx.sql, name);
  const viewers =
    marker.visibility === 'private' && ownsInvitations(request, marker, login)
      ? (
          await ctx.sql`select subject from site_viewers where site = ${name} and access_epoch = ${marker.accessEpoch} order by subject`
        ).map((row: { subject: string }) => row.subject)
      : undefined;
  return ok(
    {
      viewers,
      site: name,
      owner: marker.owner,
      visibility: marker.visibility,
      items,
    },
    ctx.id,
  );
}

async function upsertSiteGrantEndpoint(
  request: Request,
  ctx: Ctx,
  name: string,
  login: string,
): Promise<Response> {
  const marker = await ctx.sites.marker(name);
  if (marker === null) return refuse('NOT_FOUND', ctx.id);
  const callerRole = await internalSiteRole(request, ctx, marker, login);
  if (!roleSatisfies(callerRole, 'admin')) return refuse('FORBIDDEN', ctx.id);

  const read = await bodyOf(request, 16 * 1024);
  if ('code' in read) return refuse(read.code, ctx.id);
  if (!isPlainObject(read.json)) return refuse('MALFORMED_REQUEST', ctx.id);

  const subjectRaw =
    typeof read.json.subject === 'string' ? read.json.subject : '';
  const subject = normalizeSubject(subjectRaw);
  const role = parseSiteRole(read.json.role);
  if (subject === null || role === null) {
    return refuse('MALFORMED_REQUEST', ctx.id);
  }
  const grant = await upsertSiteGrant(ctx.sql, {
    site: name,
    subject,
    role,
    grantedBy: login,
  });
  return ok({ grant }, ctx.id);
}

async function deleteSiteGrantEndpoint(
  request: Request,
  ctx: Ctx,
  name: string,
  login: string,
  rawSubject: string,
): Promise<Response> {
  const marker = await ctx.sites.marker(name);
  if (marker === null) return refuse('NOT_FOUND', ctx.id);
  const callerRole = await internalSiteRole(request, ctx, marker, login);
  if (!roleSatisfies(callerRole, 'admin')) return refuse('FORBIDDEN', ctx.id);

  const subject = normalizeSubject(rawSubject);
  if (subject === null) return refuse('MALFORMED_REQUEST', ctx.id);
  if (subject === marker.owner) return refuse('FORBIDDEN', ctx.id);

  const deleted = await deleteSiteGrant(ctx.sql, name, subject);
  if (!deleted) return refuse('NOT_FOUND', ctx.id);
  return ok({ deleted: true, site: name, subject }, ctx.id);
}

async function issueSiteTokenEndpoint(
  request: Request,
  ctx: Ctx,
  login: string,
): Promise<Response> {
  const read = await bodyOf(request, 32 * 1024);
  if ('code' in read) return refuse(read.code, ctx.id);
  if (!isPlainObject(read.json)) return refuse('MALFORMED_REQUEST', ctx.id);

  const rawSubject =
    typeof read.json.subject === 'string' ? read.json.subject : login;
  const subject = normalizeSubject(rawSubject);
  if (subject === null) return refuse('MALFORMED_REQUEST', ctx.id);
  if (subject !== login && !isActingAdmin(request, ctx, login)) {
    return refuse('FORBIDDEN', ctx.id);
  }

  let allowedSites: readonly string[] | null = null;
  if (read.json.allowedSites !== undefined && read.json.allowedSites !== null) {
    if (!Array.isArray(read.json.allowedSites)) {
      return refuse('MALFORMED_REQUEST', ctx.id);
    }
    const list: string[] = [];
    for (const item of read.json.allowedSites) {
      if (typeof item !== 'string') return refuse('MALFORMED_REQUEST', ctx.id);
      const site = item.trim().toLowerCase();
      if (nameProblem(site) !== null) {
        return refuse('MALFORMED_REQUEST', ctx.id);
      }
      list.push(site);
    }
    allowedSites = list;
  }

  const maxRole =
    read.json.maxRole === undefined
      ? 'editor'
      : parseSiteRole(read.json.maxRole);
  if (maxRole === null) return refuse('MALFORMED_REQUEST', ctx.id);

  let ttlSeconds: number | undefined;
  if (read.json.ttlSeconds !== undefined) {
    if (
      typeof read.json.ttlSeconds !== 'number' ||
      !Number.isFinite(read.json.ttlSeconds)
    ) {
      return refuse('MALFORMED_REQUEST', ctx.id);
    }
    ttlSeconds = read.json.ttlSeconds;
  }

  const issued = await mintSiteToken(ctx.sql, {
    subject,
    allowedSites,
    maxRole,
    createdBy: login,
    ttlSeconds,
  });
  return ok(issued, ctx.id, 201);
}

async function revokeSiteTokenEndpoint(
  request: Request,
  ctx: Ctx,
  login: string,
): Promise<Response> {
  const url = new URL(request.url);
  const queryId = url.searchParams.get('id')?.trim();
  const querySubject = url.searchParams.get('subject')?.trim();
  let body: Record<string, unknown> = {};
  if (request.headers.get('content-type')?.includes('application/json')) {
    const read = await bodyOf(request, 16 * 1024);
    if ('code' in read) return refuse(read.code, ctx.id);
    if (isPlainObject(read.json)) body = read.json;
  }
  const id = typeof body.id === 'string' ? body.id.trim() : queryId;
  const token = typeof body.token === 'string' ? body.token.trim() : undefined;
  const rawSubject =
    typeof body.subject === 'string' ? body.subject.trim() : querySubject;
  if (
    rawSubject &&
    rawSubject.toLowerCase() !== login &&
    !isActingAdmin(request, ctx, login)
  ) {
    return refuse('FORBIDDEN', ctx.id);
  }
  if (!id && !token && !rawSubject) {
    return refuse('MALFORMED_REQUEST', ctx.id);
  }
  const revoked = await revokeSiteToken(ctx.sql, {
    id,
    token,
    subject: rawSubject,
  });
  return ok({ revoked }, ctx.id);
}

async function createHandoff(
  request: Request,
  ctx: Ctx,
  name: string,
  login: string,
): Promise<Response> {
  const marker = await ctx.sites.marker(name);
  if (marker === null) return refuse('NOT_FOUND', ctx.id);

  const read = await bodyOf(request, 16 * 1024);
  if ('code' in read) return refuse(read.code, ctx.id);
  if (!isPlainObject(read.json)) return refuse('MALFORMED_REQUEST', ctx.id);

  const personId = request.headers.get('x-kthx-person-id')?.trim();
  const personName = Buffer.from(
    request.headers.get('x-kthx-person-name') ?? '',
    'latin1',
  )
    .toString('utf8')
    .trim();
  if (!personId || !personName) return refuse('MALFORMED_REQUEST', ctx.id);

  const rawPersonLogin =
    request.headers.get('x-kthx-person-login')?.trim() || login;
  const personLogin = normalizeSubject(rawPersonLogin) ?? undefined;

  if (
    principalKind(request) !== 'human' ||
    personLogin !== login ||
    (marker.visibility === 'private' &&
      !(await canBrowsePrivateSite(ctx, marker, personLogin)))
  ) {
    return refuse('FORBIDDEN', ctx.id);
  }

  const next =
    typeof read.json.next === 'string' &&
    read.json.next.startsWith('/') &&
    !read.json.next.startsWith('//')
      ? read.json.next
      : '/';

  const base = siteUrl(ctx.config.zone, name, ctx.port, marker.visibility);
  if (marker.visibility === 'household')
    return ok({ url: base + next }, ctx.id);
  if (read.json.restricted === true && !isPrivateStorage(marker.visibility)) {
    return ok({ url: base }, ctx.id);
  }
  const token = mintHandoffToken(ctx.config.meKey, name, marker.accessEpoch, {
    id: personId,
    name: personName,
    ...(personLogin ? { login: personLogin } : {}),
  });
  const url = `${base}/api/auth/handoff?token=${encodeURIComponent(token)}&next=${encodeURIComponent(next)}`;
  return ok({ token, url }, ctx.id);
}

function privateAccessDeniedPage(title: string, message: string): Response {
  return new Response(
    `<!doctype html><meta charset=utf-8><title>${title} | kthx</title><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#150b22;color:#f7f0fc;font:16px/1.5 system-ui,sans-serif"><main style="text-align:center;padding:2rem"><h1>${title}</h1><p>${message}</p></main></body>`,
    {
      status: 401,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    },
  );
}

export async function servePrivateSite(
  request: Request,
  ctx: Ctx,
  segments: readonly string[],
): Promise<Response> {
  let name: string;
  try {
    name = decodeURIComponent(segments[3] ?? '')
      .trim()
      .toLowerCase();
  } catch {
    return refuse('NOT_FOUND', ctx.id);
  }
  if (nameProblem(name) !== null) return refuse('NOT_FOUND', ctx.id);

  const marker = await ctx.sites.marker(name);
  if (marker === null || !isPrivateStorage(marker.visibility)) {
    return notHere(
      `${name}.${ctx.config.zone}`,
      ctx.config.zone,
      404,
      ctx.id,
      ctx.port,
    );
  }

  const person = householdPersonOf(
    request,
    name,
    marker.accessEpoch,
    ctx.config.meKey,
    ctx.config.mePreviousKey,
  );
  if (marker.visibility === 'household') {
    if (
      !internalSiteRequest(request, name, ctx.config.zone) &&
      !(await verifyInternalCaller(request, ctx))
    )
      return refuse('NOT_FOUND', ctx.id);
  } else if (!(await canBrowsePrivateSite(ctx, marker, person?.login))) {
    return privateAccessDeniedPage(
      'Private site',
      'Sign in as the site owner or an invited viewer.',
    );
  }

  const rawSubpath = segments.slice(4).join('/').replace(/\/+$/, '');
  const candidates: string[] = [];
  if (rawSubpath === '') {
    candidates.push('index.html');
  } else {
    const clean = cleanRelativePath(rawSubpath);
    if (clean === null) {
      return notHere(
        `${name}.${ctx.config.zone}`,
        ctx.config.zone,
        404,
        ctx.id,
        ctx.port,
      );
    }
    candidates.push(clean, `${clean}/index.html`);
  }

  for (const candidate of candidates) {
    const stream = await ctx.depot.open(
      privateObjectName(name, candidate),
      MAX_DEPLOY_BYTES,
    );
    if (stream !== null) {
      return new Response(stream, {
        headers: {
          'content-type': contentType(candidate),
          'cache-control': 'private, no-store',
          'x-content-type-options': 'nosniff',
        },
      });
    }
  }

  const notFoundPage = await ctx.depot.open(
    privateObjectName(name, '404.html'),
    MAX_DEPLOY_BYTES,
  );
  if (notFoundPage !== null) {
    return new Response(notFoundPage, {
      status: 404,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  }
  return notHere(
    `${name}.${ctx.config.zone}`,
    ctx.config.zone,
    404,
    ctx.id,
    ctx.port,
  );
}

export async function cliSitesApi(
  request: Request,
  ctx: Ctx,
  segments: readonly string[],
): Promise<Response> {
  const bearer = ctx.caller.bearer;
  if (!isSiteToken(bearer)) {
    return refuse(
      ctx.caller.authorization === null ? 'UNAUTHENTICATED' : 'FORBIDDEN',
      ctx.id,
    );
  }
  const resolved = await resolveSiteToken(ctx.sql, bearer as string);
  if (resolved === null) return refuse('UNAUTHENTICATED', ctx.id);

  const subject = resolved.subject;
  const tokenLimit = resolved.limit;

  if (segments.length === 4 && request.method === 'GET') {
    const grantsBySite = new Map<string, SiteRole>();
    for (const grant of await listSubjectGrants(ctx.sql, subject)) {
      grantsBySite.set(grant.site, grant.role);
    }
    const markers = await ctx.sites.all();
    const accessible = markers
      .filter((one) => {
        if (
          tokenLimit.allowedSites !== null &&
          !tokenLimit.allowedSites.includes(one.name)
        ) {
          return false;
        }
        return one.owner === subject || grantsBySite.has(one.name);
      })
      .sort(
        (a, b) =>
          (b.deployed ?? '').localeCompare(a.deployed ?? '') ||
          a.name.localeCompare(b.name),
      );
    return ok(
      {
        subject,
        items: accessible.map((one) => {
          const rawRole: SiteRole =
            one.owner === subject
              ? 'admin'
              : (grantsBySite.get(one.name) ?? 'viewer');
          return {
            name: one.name,
            url: siteUrl(ctx.config.zone, one.name, ctx.port, one.visibility),
            owner: one.owner,
            visibility: one.visibility,
            deployed: one.deployed,
            role: roleSatisfies(rawRole, tokenLimit.maxRole)
              ? tokenLimit.maxRole
              : rawRole,
          };
        }),
      },
      ctx.id,
    );
  }

  if (segments.length === 4 && request.method === 'POST') {
    if (!roleSatisfies(tokenLimit.maxRole, 'admin')) {
      return refuse('FORBIDDEN', ctx.id);
    }
    const read = await bodyOf(request, MAX_INTERNAL_BODY);
    if ('code' in read) return refuse(read.code, ctx.id);
    if (!isPlainObject(read.json)) return refuse('MALFORMED_REQUEST', ctx.id);

    const visibility =
      read.json.visibility === undefined
        ? 'unlisted'
        : parseVisibilityInput(read.json.visibility);
    if (visibility === null) return refuse('MALFORMED_REQUEST', ctx.id);

    const files =
      read.json.files === undefined ? [] : parseFilesInput(read.json.files);
    if (files === null) return refuse('MALFORMED_REQUEST', ctx.id);

    let chosenName: string | null = null;
    if (read.json.name !== undefined) {
      if (typeof read.json.name !== 'string') {
        return refuse('INVALID_NAME', ctx.id);
      }
      const candidate = read.json.name.trim().toLowerCase();
      const prob = nameProblem(candidate);
      if (prob !== null) return refuse(prob, ctx.id);
      if (
        tokenLimit.allowedSites !== null &&
        !tokenLimit.allowedSites.includes(candidate)
      ) {
        return refuse('FORBIDDEN', ctx.id);
      }
      const standing = await nameStanding(ctx, candidate);
      if (!standing.available) return refuse('TAKEN', ctx.id);
      chosenName = candidate;
    } else {
      if (tokenLimit.allowedSites !== null) {
        return refuse('FORBIDDEN', ctx.id);
      }
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const candidate = randomSiteName();
        if ((await nameStanding(ctx, candidate)).available) {
          chosenName = candidate;
          break;
        }
      }
      if (chosenName === null) return refuse('BUSY', ctx.id);
    }

    let marker = await ctx.sites.claim(chosenName, subject, visibility);
    if (marker === null) return refuse('TAKEN', ctx.id);

    if (files.length > 0) {
      if (isPrivateStorage(visibility)) {
        await writePrivateFiles(ctx, chosenName, files, false);
        marker = await writeMarker(
          ctx.sites.bucket,
          chosenName,
          subject,
          marker,
          new Date(),
          visibility,
        );
        ctx.sites.forget(chosenName);
      } else {
        const res = await writePublicFiles(
          ctx,
          chosenName,
          files,
          false,
          marker,
        );
        marker = res.marker;
      }
    }
    await upsertSiteGrant(ctx.sql, {
      site: chosenName,
      subject,
      role: 'admin',
      grantedBy: subject,
    });
    for (const adminLogin of ctx.config.adminLogins) {
      const normalized = normalizeSubject(adminLogin);
      if (normalized !== null) {
        await upsertSiteGrant(ctx.sql, {
          site: chosenName,
          subject: normalized,
          role: 'admin',
          grantedBy: subject,
        });
      }
    }

    return ok(
      {
        name: chosenName,
        url: siteUrl(ctx.config.zone, chosenName, ctx.port, marker.visibility),
        owner: subject,
        visibility: marker.visibility,
        generation: marker.generation,
      },
      ctx.id,
      201,
    );
  }

  if (segments.length < 5) return refuse('NOT_FOUND', ctx.id);

  let name: string;
  try {
    name = decodeURIComponent(segments[4] ?? '')
      .trim()
      .toLowerCase();
  } catch {
    return refuse('NOT_FOUND', ctx.id);
  }
  if (nameProblem(name) !== null) return refuse('NOT_FOUND', ctx.id);

  const marker = await ctx.sites.marker(name);
  if (marker === null) return refuse('NOT_FOUND', ctx.id);
  const role = await effectiveSiteRole(ctx.sql, marker, subject, {
    isGlobalAdmin: false,
    tokenLimit,
  });

  if (segments.length === 5) {
    if (request.method === 'GET') {
      if (!roleSatisfies(role, 'viewer')) return refuse('FORBIDDEN', ctx.id);
      return ok({ ...(await report(ctx, marker)), role }, ctx.id);
    }
    if (request.method === 'DELETE') {
      if (!roleSatisfies(role, 'admin')) return refuse('FORBIDDEN', ctx.id);
      await deleteSite(ctx, name);
      return ok({ deleted: true, name }, ctx.id);
    }
    if (request.method === 'PATCH') {
      if (!roleSatisfies(role, 'admin')) return refuse('FORBIDDEN', ctx.id);
      const read = await bodyOf(request, 64 * 1024);
      if ('code' in read) return refuse(read.code, ctx.id);
      if (!isPlainObject(read.json)) return refuse('MALFORMED_REQUEST', ctx.id);
      if (read.json.owner !== undefined) return refuse('FORBIDDEN', ctx.id);
      const nextVisibility =
        read.json.visibility === undefined
          ? marker.visibility
          : parseVisibilityInput(read.json.visibility);
      if (nextVisibility === null) return refuse('MALFORMED_REQUEST', ctx.id);
      if (nextVisibility === marker.visibility) {
        return ok(
          {
            name,
            url: siteUrl(ctx.config.zone, name, ctx.port, marker.visibility),
            owner: marker.owner,
            visibility: marker.visibility,
            generation: marker.generation,
          },
          ctx.id,
        );
      }
      const wasPrivate = isPrivateStorage(marker.visibility);
      const willBePrivate = isPrivateStorage(nextVisibility);
      let updatedMarker = marker;
      if (!wasPrivate && willBePrivate) {
        await stagePrivateCopy(ctx, marker);
        updatedMarker = await writeMarker(
          ctx.sites.bucket,
          name,
          marker.owner,
          marker,
          new Date(),
          nextVisibility,
        );
        await clearSiteObjects(ctx.sites.bucket, name);
      } else if (wasPrivate && !willBePrivate) {
        const existing = await listActiveFiles(ctx, marker);
        const files: SiteFile[] = [...existing.entries()].map(
          ([path, bytes]) => ({ path, bytes }),
        );
        const synced = await ctx.sites.publish(
          name,
          files,
          marker.owner,
          marker.generation,
          nextVisibility,
        );
        updatedMarker = synced.marker;
        await ctx.depot.removePrefix?.(`${PRIVATE_PREFIX}/${name}/`);
      } else {
        updatedMarker = await writeMarker(
          ctx.sites.bucket,
          name,
          marker.owner,
          marker,
          new Date(),
          nextVisibility,
        );
      }
      ctx.sites.forget(name);
      return ok(
        {
          name,
          url: siteUrl(
            ctx.config.zone,
            name,
            ctx.port,
            updatedMarker.visibility,
          ),
          owner: updatedMarker.owner,
          visibility: updatedMarker.visibility,
          generation: updatedMarker.generation,
        },
        ctx.id,
      );
    }
    return refuse('METHOD_NOT_ALLOWED', ctx.id);
  }

  if (segments.length === 6 && segments[5] === 'files') {
    if (request.method === 'GET') {
      if (!roleSatisfies(role, 'viewer')) return refuse('FORBIDDEN', ctx.id);
      return readFiles(request, ctx, name, subject);
    }
    if (request.method === 'PUT') {
      if (!roleSatisfies(role, 'editor')) return refuse('FORBIDDEN', ctx.id);
      const read = await bodyOf(request, MAX_INTERNAL_BODY);
      if ('code' in read) return refuse(read.code, ctx.id);
      if (!isPlainObject(read.json)) return refuse('MALFORMED_REQUEST', ctx.id);
      const files = parseFilesInput(read.json.files);
      if (files === null) return refuse('MALFORMED_REQUEST', ctx.id);
      const deleteMissing = read.json.deleteMissing === true;
      try {
        if (isPrivateStorage(marker.visibility)) {
          const written = await writePrivateFiles(
            ctx,
            name,
            files,
            deleteMissing,
          );
          const nextMarker = await writeMarker(
            ctx.sites.bucket,
            name,
            marker.owner,
            marker,
            new Date(),
            marker.visibility,
          );
          ctx.sites.forget(name);
          return ok(
            {
              name,
              url: siteUrl(
                ctx.config.zone,
                name,
                ctx.port,
                nextMarker.visibility,
              ),
              visibility: nextMarker.visibility,
              generation: nextMarker.generation,
              uploaded: written.uploaded,
              deleted: written.deleted,
            },
            ctx.id,
          );
        }
        const written = await writePublicFiles(
          ctx,
          name,
          files,
          deleteMissing,
          marker,
        );
        return ok(
          {
            name,
            url: siteUrl(
              ctx.config.zone,
              name,
              ctx.port,
              written.marker.visibility,
            ),
            visibility: written.marker.visibility,
            generation: written.marker.generation,
            uploaded: written.uploaded,
            deleted: written.deleted,
          },
          ctx.id,
        );
      } catch (cause) {
        if (cause instanceof SiteRaced) {
          return refuse('PRECONDITION_FAILED', ctx.id);
        }
        logCause(ctx.id, `cli writeFiles ${name}`, cause);
        return refuse('STORAGE_FAILURE', ctx.id);
      }
    }
    return refuse('METHOD_NOT_ALLOWED', ctx.id);
  }

  return refuse('NOT_FOUND', ctx.id);
}
