import type { SQL } from 'bun';
import { type Marker, SiteRaced } from './bucket.ts';
import { bodyOf, isPlainObject } from './documents.ts';
import { effectiveSiteRole, normalizeSubject } from './grants.ts';
import { isJson, ok, refuse, sameOrigin } from './http.ts';
import type { Ctx } from './sites.ts';

export const RADIO_SITE = 'radio-folly';
const AGENT = 'disco-studio-agent@kthx.dev';
const MIB = 1024 * 1024;
const MAX_ASSETS = 64;
const MAX_ASSET_BYTES = 2 * MIB;
const MAX_PROGRAM_BYTES = 20 * MIB;
const MAX_RETAINED_AUDIO = 256 * MIB;
const MAX_REVISIONS = 4096;
const DIGEST = /^[a-f0-9]{64}$/;
const REVISION = /^(0|[1-9]\d{0,8})$/;

function fields(
  value: unknown,
  keys: string[],
): value is Record<string, unknown> {
  return (
    isPlainObject(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function text(value: unknown): value is string {
  return (
    typeof value === 'string' && !value.includes('\0') && !/\p{Cs}/u.test(value)
  );
}

function names(value: unknown) {
  return (
    Array.isArray(value) && value.length <= MAX_ASSETS && value.every(text)
  );
}

function publication(body: unknown) {
  if (!fields(body, ['generation', 'expected', 'program', 'blobs']))
    return null;
  const { generation, expected, program, blobs } = body;
  if (
    !text(generation) ||
    !text(expected) ||
    !REVISION.test(expected) ||
    !isPlainObject(blobs) ||
    !fields(program, [
      'version',
      'assets',
      'stations',
      'ads',
      'links',
      'dayOnly',
      'songsPerBreak',
      'ui',
    ])
  )
    return null;
  const { version, assets, stations, ads, links, dayOnly, songsPerBreak, ui } =
    program;
  if (
    version !== 1 ||
    !Array.isArray(assets) ||
    assets.length > MAX_ASSETS ||
    !Array.isArray(stations) ||
    stations.length > MAX_ASSETS ||
    !stations.every(names) ||
    !names(ads) ||
    !names(dayOnly) ||
    !Number.isSafeInteger(songsPerBreak) ||
    !isPlainObject(links) ||
    Object.keys(links).length > MAX_ASSETS ||
    !Object.entries(links).every(([k, v]) => text(k) && text(v)) ||
    !fields(ui, ['headline', 'accent']) ||
    !text(ui.headline) ||
    (ui.accent !== 'mint' && ui.accent !== 'peach' && ui.accent !== 'gold')
  )
    return null;
  const sizes = new Map<string, number>();
  let total = 0;
  for (const asset of assets) {
    if (!fields(asset, ['id', 'kind', 'title', 'bytes', 'sha256'])) return null;
    const { id, kind, title, bytes, sha256 } = asset;
    if (
      !text(id) ||
      !text(title) ||
      (kind !== 'music' && kind !== 'dj' && kind !== 'ad') ||
      !text(sha256) ||
      !DIGEST.test(sha256) ||
      typeof bytes !== 'number' ||
      !Number.isSafeInteger(bytes) ||
      bytes < 1 ||
      bytes > MAX_ASSET_BYTES ||
      (sizes.has(sha256) && sizes.get(sha256) !== bytes)
    )
      return null;
    total += bytes;
    if (total > MAX_PROGRAM_BYTES) return null;
    sizes.set(sha256, bytes);
  }
  const manifest = JSON.stringify(program);
  if (Buffer.byteLength(manifest) > 65536) return null;
  const audio = new Map<string, Buffer>();
  for (const [digest, encoded] of Object.entries(blobs)) {
    const size = sizes.get(digest);
    if (
      size === undefined ||
      typeof encoded !== 'string' ||
      encoded.length !== 4 * Math.ceil(size / 3)
    )
      return null;
    const bytes = Buffer.from(encoded, 'base64');
    if (
      bytes.length !== size ||
      bytes.toString('base64') !== encoded ||
      new Bun.CryptoHasher('sha256').update(bytes).digest('hex') !== digest
    )
      return null;
    audio.set(digest, bytes);
  }
  return { generation, expected, manifest, sizes, audio };
}

async function publish(
  ctx: Ctx,
  marker: Marker,
  human: string,
  input: NonNullable<ReturnType<typeof publication>>,
) {
  return ctx.sql.begin(async (tx: SQL) => {
    await tx`lock table radio_folly_revisions in share row exclusive mode`;
    if (
      (await effectiveSiteRole(tx, marker, human, { isGlobalAdmin: false })) !==
      'admin'
    )
      return refuse('FORBIDDEN', ctx.id);
    const epoch = marker.accessEpoch;
    const [state] = (await tx`
      select coalesce(max(revision) filter (where access_epoch = ${epoch}), 0) as latest,
        count(*)::int as retained,
        (select coalesce(sum(octet_length(audio)),0)::int from radio_folly_blobs) as bytes
      from radio_folly_revisions`) as [
      { latest: number; retained: number; bytes: number },
    ];
    if (String(state.latest) !== input.expected)
      return refuse('PRECONDITION_FAILED', ctx.id);
    const needed = new Map(input.sizes);
    const stored = (await tx`
      select digest, octet_length(audio) as size from radio_folly_blobs
      where access_epoch = ${epoch} and digest = any(${tx.array([...needed.keys()], 'TEXT')})`) as {
      digest: string;
      size: number;
    }[];
    for (const { digest, size } of stored) {
      if (needed.get(digest) !== size)
        return refuse('MALFORMED_REQUEST', ctx.id);
      needed.delete(digest);
    }
    let retained = state.bytes;
    for (const [digest, size] of needed) {
      if (!input.audio.has(digest)) return refuse('MALFORMED_REQUEST', ctx.id);
      retained += size;
    }
    if (state.retained >= MAX_REVISIONS || retained > MAX_RETAINED_AUDIO)
      return refuse('SITE_FULL', ctx.id);
    for (const digest of needed.keys()) {
      await tx`insert into radio_folly_blobs (access_epoch, digest, audio)
        values (${epoch}, ${digest}, ${input.audio.get(digest)!})`;
    }
    const revision = state.latest + 1;
    await tx`insert into radio_folly_revisions (access_epoch, revision, program)
      values (${epoch}, ${revision}, ${input.manifest}::text::json)`;
    const current = await ctx.sites.marker(RADIO_SITE);
    if (
      current?.visibility !== 'household' ||
      current.accessEpoch !== epoch ||
      current.generation !== input.generation
    )
      throw new SiteRaced();
    return ok({ revision: String(revision) }, ctx.id);
  });
}

async function readProgram(ctx: Ctx, marker: Marker, requested: string | null) {
  if (requested !== null && !REVISION.test(requested))
    return refuse('INVALID_QUERY', ctx.id);
  const history = await ctx.sql`
    select revision::text as revision, at from radio_folly_revisions
    where access_epoch = ${marker.accessEpoch} order by radio_folly_revisions.revision desc limit 50`;
  const revision = history[0]?.revision ?? '0';
  const selected = requested ?? revision;
  if (Number(selected) > Number(revision)) return refuse('NOT_FOUND', ctx.id);
  const [row] = await ctx.sql`
    select program from radio_folly_revisions where access_epoch = ${marker.accessEpoch} and revision = ${selected}::int`;
  if (!row && requested !== null) return refuse('NOT_FOUND', ctx.id);
  return ok(
    {
      generation: marker.generation,
      revision,
      program: row?.program ?? null,
      history,
    },
    ctx.id,
  );
}

export async function radioApi(request: Request, ctx: Ctx): Promise<Response> {
  const human = normalizeSubject(
    request.headers.get('x-kthx-created-by') ?? '',
  );
  if (
    request.headers.has('x-kthx-private-preview') ||
    request.headers.get('x-kthx-owner-login') !== AGENT ||
    request.headers.get('x-kthx-principal-kind') !== 'agent' ||
    !human ||
    human.endsWith('-agent@kthx.dev')
  )
    return refuse('FORBIDDEN', ctx.id);
  const marker = await ctx.sites.marker(RADIO_SITE);
  if (marker?.visibility !== 'household') return refuse('NOT_FOUND', ctx.id);
  if (
    (await effectiveSiteRole(ctx.sql, marker, human, {
      isGlobalAdmin: false,
    })) !== 'admin'
  )
    return refuse('FORBIDDEN', ctx.id);
  if (request.method === 'GET')
    return readProgram(
      ctx,
      marker,
      new URL(request.url).searchParams.get('revision'),
    );
  if (request.method !== 'PUT') return refuse('METHOD_NOT_ALLOWED', ctx.id);
  if (!isJson(request)) return refuse('MALFORMED_REQUEST', ctx.id);
  const body = await bodyOf(request, 28 * MIB);
  if ('code' in body) return refuse(body.code, ctx.id);
  const input = publication(body.json);
  if (!input) return refuse('MALFORMED_REQUEST', ctx.id);
  if (marker.generation !== input.generation)
    return refuse('PRECONDITION_FAILED', ctx.id);
  try {
    return await publish(ctx, marker, human, input);
  } catch (cause) {
    if (cause instanceof SiteRaced)
      return refuse('PRECONDITION_FAILED', ctx.id);
    throw cause;
  }
}

const SAME_ORIGIN = { 'cross-origin-resource-policy': 'same-origin' };

function mp3(audio: Uint8Array<ArrayBuffer>, range: string | null, id: string) {
  const size = audio.byteLength;
  const headers = new Headers({
    ...SAME_ORIGIN,
    'accept-ranges': 'bytes',
    'content-type': 'audio/mpeg',
    'cache-control': 'no-store',
    'x-request-id': id,
    'x-content-type-options': 'nosniff',
  });
  let start = 0;
  let end = size - 1;
  if (range !== null) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
    if (match?.[1]) {
      start = Number(match[1]);
      if (match[2]) end = Math.min(end, Number(match[2]));
    } else if (match?.[2]) {
      start = Math.max(0, size - Number(match[2]));
    } else start = size;
    if (start > end) {
      headers.set('content-range', `bytes */${size}`);
      return new Response(null, { status: 416, headers });
    }
    headers.set('content-range', `bytes ${start}-${end}/${size}`);
  }
  headers.set('content-length', String(end - start + 1));
  return new Response(audio.subarray(start, end + 1), {
    status: range === null ? 200 : 206,
    headers,
  });
}

export async function serveRadio(
  request: Request,
  ctx: Ctx,
  marker: Marker,
  path: string,
): Promise<Response> {
  if (
    marker.name !== RADIO_SITE ||
    marker.visibility !== 'household' ||
    request.headers.has('cf-connecting-ip') ||
    request.headers.has('x-kthx-private-preview')
  )
    return refuse('NOT_FOUND', ctx.id);
  if (request.method !== 'GET') return refuse('METHOD_NOT_ALLOWED', ctx.id);
  const site = request.headers.get('sec-fetch-site');
  if (
    (site && site !== 'none' && site !== 'same-origin') ||
    !sameOrigin(request, ctx.host, ctx.port)
  )
    return refuse('FORBIDDEN', ctx.id);
  if (path === '/api/radio/program.json') {
    const [row] =
      await ctx.sql`select program from radio_folly_revisions where access_epoch = ${marker.accessEpoch} order by revision desc limit 1`;
    return row
      ? ok(row.program, ctx.id, 200, 'no-store', SAME_ORIGIN)
      : refuse('NOT_FOUND', ctx.id);
  }
  const digest = /^\/api\/radio\/([a-f0-9]{64})\.mp3$/.exec(path)?.[1];
  if (!digest) return refuse('NOT_FOUND', ctx.id);
  const [blob] = await ctx.sql`
    with latest as (
      select program from radio_folly_revisions where access_epoch = ${marker.accessEpoch} order by revision desc limit 1
    )
    select audio from radio_folly_blobs where access_epoch = ${marker.accessEpoch} and digest = ${digest}
    and exists (select 1 from latest, json_array_elements(program->'assets') asset where asset->>'sha256' = digest)`;
  return blob
    ? mp3(blob.audio, request.headers.get('range'), ctx.id)
    : refuse('NOT_FOUND', ctx.id);
}
