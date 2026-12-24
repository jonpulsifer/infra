import type { SQL } from 'bun';
import { bodyWithin, empty, logCause, ok, refuse, siteUrl } from './http.ts';
import type { Me } from './me.ts';
import type { Ctx } from './sites.ts';

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_FILES_BYTES = 256 * 1024 * 1024;
export const MAX_FILES = 1000;

const MAX_PUTS = 8;
const DELETE_WIDTH = 16;
const BODY_TIMEOUT_MS = 120_000;

const PATH = /^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;
const MAX_PATH_CHARS = 256;
const MAX_SEGMENT_BYTES = 128;

const MEDIA_TYPE = /^[a-z0-9!#$&^_.+-]{1,64}\/[a-z0-9!#$&^_.+-]{1,64}$/;

const ALLOWED_TYPES: ReadonlySet<string> = new Set([
  'application/pdf',
  'application/json',
  'text/plain',
  'text/csv',
  'text/markdown',
]);

const ALLOWED_FAMILIES: ReadonlySet<string> = new Set([
  'image',
  'audio',
  'video',
]);

function inline(type: string): boolean {
  const family = type.split('/')[0] ?? '';
  return (
    ALLOWED_FAMILIES.has(family) ||
    family === 'text' ||
    type === 'application/pdf'
  );
}

export function allowedType(header: string | null): string | null {
  const media = (header ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (!MEDIA_TYPE.test(media)) return null;
  const [family = '', subtype = ''] = media.split('/');
  if (subtype.includes('svg') || subtype.endsWith('+xml')) return null;
  if (ALLOWED_TYPES.has(media)) return media;
  return ALLOWED_FAMILIES.has(family) ? media : null;
}

export function legalPath(path: string): boolean {
  if (path.length === 0 || path.length > MAX_PATH_CHARS) return false;
  if (!PATH.test(path)) return false;
  const encoder = new TextEncoder();
  return path
    .split('/')
    .every(
      (segment) => encoder.encode(segment).byteLength <= MAX_SEGMENT_BYTES,
    );
}

interface FileRow {
  readonly path: string;
  readonly owner: string;
  readonly size: string | number;
  readonly type: string;
  readonly sha256: string;
  readonly updated_at: Date;
}

type Listed = Omit<FileRow, 'owner' | 'sha256'>;

type Existing = Omit<FileRow, 'path'>;

function objectName(site: string, path: string): string {
  return `files/${site}/${path}`;
}

export async function filesBytes(sql: SQL, site: string): Promise<number> {
  const [row] = (await sql`
    select coalesce(sum(size), 0)::bigint as bytes from files where site = ${site}
  `) as { bytes: string | number }[];
  return Number(row?.bytes ?? 0);
}

export async function dropFiles(
  ctx: Pick<Ctx, 'sql' | 'depot' | 'id'>,
  site: string,
): Promise<void> {
  const rows = (await ctx.sql`
    select path from files where site = ${site}
  `) as { path: string }[];
  await ctx.sql`delete from files where site = ${site}`;
  for (let at = 0; at < rows.length; at += DELETE_WIDTH) {
    await Promise.all(
      rows.slice(at, at + DELETE_WIDTH).map((row) =>
        ctx.depot.delete(objectName(site, row.path)).catch((cause: unknown) => {
          logCause(ctx.id, `deleting ${objectName(site, row.path)}`, cause);
        }),
      ),
    );
  }
}

let putting = 0;

function takePut(): (() => void) | null {
  if (putting >= MAX_PUTS) return null;
  putting += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    putting -= 1;
  };
}

const pending = new Map<string, number>();

function reserve(site: string, size: number): () => void {
  pending.set(site, (pending.get(site) ?? 0) + size);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (pending.get(site) ?? 0) - size;
    if (left > 0) pending.set(site, left);
    else pending.delete(site);
  };
}

const held = new Map<string, Promise<unknown>>();

async function underLock<T>(key: string, act: () => Promise<T>): Promise<T> {
  const before = held.get(key);
  const mine = (async () => {
    await before?.catch(() => undefined);
    return act();
  })();
  held.set(key, mine);
  try {
    return await mine;
  } finally {
    if (held.get(key) === mine) held.delete(key);
  }
}

export async function filesApi(
  request: Request,
  ctx: Ctx,
  site: string,
  path: string,
  me: Me,
  owner: boolean,
  visibility: string,
): Promise<Response> {
  const method = request.method;
  if (path === '/api/files' || path === '/api/files/') {
    if (method !== 'GET') return refuse('METHOD_NOT_ALLOWED', ctx.id);
    return list(ctx, site, visibility);
  }
  const file = path.slice('/api/files/'.length);
  if (method === 'PUT')
    return put(request, ctx, site, file, me, owner, visibility);
  if (method === 'DELETE') return remove(ctx, site, file, me, owner);
  return refuse('METHOD_NOT_ALLOWED', ctx.id);
}

async function list(
  ctx: Ctx,
  site: string,
  visibility: string,
): Promise<Response> {
  const rows = (await ctx.sql`
    select path, size, type, updated_at from files
    where site = ${site} order by path
  `) as Listed[];
  return ok(
    {
      items: rows.map((row) => ({
        path: row.path,
        url: fileUrl(ctx, site, row.path, visibility),
        size: Number(row.size),
        type: row.type,
        updated_at: row.updated_at.toISOString(),
      })),
    },
    ctx.id,
  );
}

function fileUrl(
  ctx: Ctx,
  site: string,
  path: string,
  visibility: string,
): string {
  return `${siteUrl(ctx.config.zone, site, ctx.port, visibility)}/files/${path}`;
}

async function put(
  request: Request,
  ctx: Ctx,
  site: string,
  path: string,
  me: Me,
  owner: boolean,
  visibility: string,
): Promise<Response> {
  if (!legalPath(path)) return refuse('INVALID_PATH', ctx.id);
  const type = allowedType(request.headers.get('content-type'));
  if (type === null) return refuse('UNSUPPORTED_TYPE', ctx.id);
  if (Number(request.headers.get('content-length') ?? 0) > MAX_FILE_BYTES) {
    return refuse('TOO_LARGE', ctx.id);
  }

  const slot = takePut();
  if (slot === null) return refuse('BUSY', ctx.id);
  try {
    ctx.server?.timeout(request, BODY_TIMEOUT_MS / 1000 + 10);
    let bytes: Uint8Array | null;
    try {
      bytes = await bodyWithin(request, BODY_TIMEOUT_MS, MAX_FILE_BYTES);
    } catch (cause) {
      logCause(ctx.id, 'reading a file body', cause);
      return refuse('TIMEOUT', ctx.id);
    }
    if (bytes === null) return refuse('TOO_LARGE', ctx.id);
    const body = bytes;
    return await underLock(`${site}/${path}`, () =>
      store(ctx, site, path, me, owner, body, type, visibility),
    );
  } finally {
    slot();
  }
}

async function store(
  ctx: Ctx,
  site: string,
  path: string,
  me: Me,
  owner: boolean,
  bytes: Uint8Array,
  type: string,
  visibility: string,
): Promise<Response> {
  const [existing] = (await ctx.sql`
    select owner, size, type, sha256, updated_at from files
    where site = ${site} and path = ${path} limit 1
  `) as Existing[];
  if (existing !== undefined && existing.owner !== me.id && !owner) {
    return refuse('FORBIDDEN', ctx.id);
  }

  const [usage] = (await ctx.sql`
    select coalesce(sum(size), 0)::bigint as bytes, count(*)::int as files
    from files where site = ${site} and path <> ${path}
  `) as { bytes: string | number; files: number }[];
  const stored = Number(usage?.bytes ?? 0) + (pending.get(site) ?? 0);
  if (stored + bytes.byteLength > MAX_FILES_BYTES) {
    return refuse('SITE_FULL', ctx.id);
  }
  if ((usage?.files ?? 0) >= MAX_FILES) return refuse('SITE_FULL', ctx.id);

  const sha256 = new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
  const release = reserve(site, bytes.byteLength);
  try {
    await ctx.sql`
      insert into files (site, path, owner, size, type, sha256, updated_at)
      values (${site}, ${path}, ${existing?.owner ?? me.id}, ${bytes.byteLength},
              ${type}, ${sha256}, now())
      on conflict (site, path) do update
        set size = excluded.size, type = excluded.type,
            sha256 = excluded.sha256, updated_at = excluded.updated_at
    `;
    await ctx.depot.put(objectName(site, path), bytes);
  } catch (cause) {
    await undo(ctx, site, path, existing);
    logCause(ctx.id, `storing files/${site}/${path}`, cause);
    return refuse('STORAGE_FAILURE', ctx.id);
  } finally {
    release();
  }

  return ok(
    {
      path,
      url: fileUrl(ctx, site, path, visibility),
      size: bytes.byteLength,
      type,
    },
    ctx.id,
    existing === undefined ? 201 : 200,
  );
}

async function undo(
  ctx: Ctx,
  site: string,
  path: string,
  existing: Existing | undefined,
): Promise<void> {
  try {
    if (existing === undefined) {
      await ctx.sql`delete from files where site = ${site} and path = ${path}`;
      return;
    }
    await ctx.sql`
      update files set size = ${Number(existing.size)}, type = ${existing.type},
        sha256 = ${existing.sha256}, updated_at = ${existing.updated_at}
      where site = ${site} and path = ${path}
    `;
  } catch (cause) {
    logCause(ctx.id, `undoing files/${site}/${path}`, cause);
  }
}

async function remove(
  ctx: Ctx,
  site: string,
  path: string,
  me: Me,
  owner: boolean,
): Promise<Response> {
  if (!legalPath(path)) return refuse('INVALID_PATH', ctx.id);
  return underLock(`${site}/${path}`, async () => {
    const [row] = (await ctx.sql`
      select owner from files where site = ${site} and path = ${path} limit 1
    `) as { owner: string }[];
    if (row === undefined) return empty(ctx.id);
    if (row.owner !== me.id && !owner) return refuse('FORBIDDEN', ctx.id);

    await ctx.sql`delete from files where site = ${site} and path = ${path}`;
    await ctx.depot.delete(objectName(site, path)).catch((cause: unknown) => {
      logCause(ctx.id, `deleting ${objectName(site, path)}`, cause);
    });
    return empty(ctx.id);
  });
}

export async function serveFile(
  request: Request,
  ctx: Ctx,
  site: string,
  path: string,
  restricted: boolean,
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return refuse('METHOD_NOT_ALLOWED', ctx.id);
  }
  const file = path.slice('/files/'.length);
  if (!legalPath(file)) return refuse('NOT_FOUND', ctx.id);

  const [row] = (await ctx.sql`
    select path, owner, size, type, sha256, updated_at from files
    where site = ${site} and path = ${file} limit 1
  `) as FileRow[];
  if (row === undefined) return refuse('NOT_FOUND', ctx.id);

  const etag = `"${row.sha256}"`;
  const headers: Record<string, string> = {
    etag,
    'content-type': row.type.startsWith('text/')
      ? `${row.type}; charset=utf-8`
      : row.type,
    'cache-control': restricted ? 'private, no-store' : 'no-cache',
    'x-content-type-options': 'nosniff',
    'content-disposition': inline(row.type)
      ? 'inline'
      : `attachment; filename="${file.slice(file.lastIndexOf('/') + 1)}"`,
  };
  if (request.headers.get('if-none-match') === etag) {
    return new Response(null, { status: 304, headers });
  }

  const body = await ctx.depot.open(objectName(site, file), MAX_FILE_BYTES);
  if (body === null) {
    logCause(
      ctx.id,
      `reading files/${site}/${file}`,
      'the depot has no object',
    );
    return refuse('NOT_FOUND', ctx.id);
  }
  if (request.method === 'HEAD') {
    await body.cancel();
    return new Response(null, {
      headers: { ...headers, 'content-length': String(Number(row.size)) },
    });
  }
  return new Response(body, {
    headers: { ...headers, 'content-length': String(Number(row.size)) },
  });
}
