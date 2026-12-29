import { afterAll, expect, spyOn, test } from 'bun:test';
import { writeMarker } from '../../server/bucket.ts';
import { upsertSiteGrant } from '../../server/grants.ts';
import { AUDIENCE, idToken, JWKS_URL } from '../harness/identity.ts';
import { ask, OWNER, withServer, ZONE } from '../harness/server.ts';

const issuerServer = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  fetch(request) {
    const { origin, pathname } = new URL(request.url);
    return pathname === '/keys'
      ? fetch(JWKS_URL)
      : Response.json({ issuer: origin, jwks_uri: `${origin}/keys` });
  },
});
afterAll(() => issuerServer.stop(true));
const issuer = issuerServer.url.origin;
const mate = 'system:serviceaccount:mate:mate';
const proxy = 'system:serviceaccount:kthx-engine:kthx-proxy';
const globalAdmin = 'admin@example.test';
const kthx = withServer({
  engine: { issuer, audience: AUDIENCE, subject: proxy },
  internalSubjects: [mate, proxy],
  adminLogins: [globalAdmin],
});
const token = await idToken(OWNER, { claims: { iss: issuer, sub: mate } });
const proxyToken = await idToken(OWNER, {
  claims: { iss: issuer, sub: proxy },
});
const site = 'radio-folly';
const api = `/api/internal/sites/${site}/radio`;
const host = `${site}.internal.${ZONE}`;
const agent = 'disco-studio-agent@kthx.dev';
const headers = {
  'x-kthx-owner-login': agent,
  'x-kthx-principal-kind': 'agent',
  'x-kthx-created-by': OWNER,
  'content-type': 'application/json',
};

function internal(
  body?: unknown,
  extra: Record<string, string> = {},
  path = api,
) {
  return kthx().fetch(
    ask(path, {
      host: 'kthx.kthx.svc.cluster.local',
      token,
      headers: { ...headers, ...extra },
      ...(body === undefined
        ? {}
        : { method: 'PUT', body: JSON.stringify(body) }),
    }),
  );
}

function listen(
  path = 'program.json',
  extra: Record<string, string> = {},
  hostname = host,
  method = 'GET',
) {
  return kthx().fetch(
    ask(`/api/radio/${path}`, {
      host: hostname,
      method,
      headers: { 'x-kthx-internal-site': '1', ...extra },
    }),
  );
}

async function claim() {
  const marker = await kthx().sites.claim(site, OWNER, 'household');
  if (!marker) throw Error('missing household marker');
  return marker;
}

function plan(
  generation: string,
  expected = '0',
  audio = Buffer.from([0xff, 0xfb, 0, 1, 2, 3, 4, 5]),
) {
  const sha256 = new Bun.CryptoHasher('sha256').update(audio).digest('hex');
  const asset = {
    id: 'one',
    kind: 'music',
    title: 'One',
    bytes: audio.length,
    sha256,
  };
  const program = {
    version: 1,
    assets: [asset],
    stations: [['one'], [], []],
    ads: [],
    links: {},
    dayOnly: [],
    songsPerBreak: 3,
    ui: { headline: 'Test', accent: 'mint' },
  };
  const blobs = { [sha256]: audio.toString('base64') };
  return {
    asset,
    audio,
    program,
    path: `${sha256}.mp3`,
    body: { generation, expected, program, blobs },
  };
}

test('only mate attesting the exact studio agent and a human site admin can read or publish', async () => {
  const { generation } = await claim();
  const { body } = plan(generation);
  const editor = 'editor@example.test';
  for (const subject of [editor, agent, 'other-agent@kthx.dev']) {
    await upsertSiteGrant(kthx().sql, {
      site,
      subject,
      role: subject === editor ? 'editor' : 'admin',
      grantedBy: OWNER,
    });
  }
  const denied: Record<string, string>[] = [
    { 'x-kthx-proxy-auth': `Bearer ${proxyToken}` },
    { 'x-kthx-proxy-auth': 'Bearer bad' },
    { 'x-kthx-owner-login': agent.toUpperCase() },
    { 'x-kthx-owner-login': 'other-agent@kthx.dev' },
    { 'x-kthx-principal-kind': 'human' },
    { 'x-kthx-principal-kind': '' },
    { 'x-kthx-created-by': '' },
    { 'x-kthx-created-by': agent },
    { 'x-kthx-created-by': 'other-agent@kthx.dev' },
    { 'x-kthx-created-by': globalAdmin, 'x-kthx-role': 'admin' },
    { 'x-kthx-created-by': editor },
    { 'x-kthx-private-preview': site },
  ];
  for (const extra of denied) {
    expect((await internal(undefined, extra)).status).toBe(403);
    expect((await internal(body, extra)).status).toBe(403);
  }
  expect((await kthx().fetch(ask(api, { headers }))).status).toBe(403);
  expect(
    (await kthx().fetch(ask(api, { headers, token, method: 'POST' }))).status,
  ).toBe(405);
  expect(
    (await internal(undefined, {}, '/api/internal/sites/another/radio')).status,
  ).toBe(404);
  await upsertSiteGrant(kthx().sql, {
    site,
    subject: editor,
    role: 'admin',
    grantedBy: OWNER,
  });
  expect((await internal(body, { 'x-kthx-created-by': editor })).status).toBe(
    200,
  );
});

test('serialized first publication, generation CAS and immutable rollback reuse', async () => {
  const marker = await claim();
  const { generation } = marker;
  const first = plan(generation);
  const second = plan(generation, '0', Buffer.from([0xff, 0xfb, 1, 1]));
  expect(await (await internal()).json()).toEqual({
    generation,
    revision: '0',
    program: null,
    history: [],
  });
  expect((await listen()).status).toBe(404);
  const results = await Promise.all([
    internal(first.body),
    internal(second.body),
  ]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 412]);
  const [a, b] = results[0]!.ok ? [first, second] : [second, first];
  expect(
    (await kthx().sql`select digest from radio_folly_blobs`).map(
      (r: { digest: string }) => r.digest,
    ),
  ).toEqual([a.asset.sha256]);
  const updated = await writeMarker(
    kthx().sites.bucket,
    site,
    OWNER,
    marker,
    new Date(),
    'household',
  );
  expect((await internal({ ...b.body, expected: '1' })).status).toBe(412);
  const put = { ...b.body, generation: updated.generation, expected: '1' };
  expect(await (await internal(put)).json()).toEqual({ revision: '2' });
  expect((await listen(a.path)).status).toBe(404);
  expect(await (await listen('program.json?revision=1')).json()).toEqual(
    b.program,
  );
  const old = await internal(undefined, {}, `${api}?revision=1`);
  expect(await old.json()).toEqual({
    generation: updated.generation,
    revision: '2',
    program: a.program,
    history: [
      { revision: '2', at: expect.any(String) },
      { revision: '1', at: expect.any(String) },
    ],
  });
  expect((await internal(undefined, {}, `${api}?revision=3`)).status).toBe(404);
  expect((await internal(undefined, {}, `${api}?revision=-1`)).status).toBe(
    400,
  );
  const rollback = {
    ...a.body,
    generation: updated.generation,
    expected: '2',
    blobs: {},
  };
  expect(await (await internal(rollback)).json()).toEqual({ revision: '3' });
  expect(await (await listen()).json()).toEqual(a.program);
  expect((await listen(b.path)).status).toBe(404);
  expect((await listen(a.path)).status).toBe(200);
  expect(
    (await internal({ ...rollback, expected: '3', blobs: a.body.blobs }))
      .status,
  ).toBe(200);
  expect(await kthx().sql`select digest from radio_folly_blobs`).toHaveLength(
    2,
  );
  expect(
    await kthx().sql`select revision from radio_folly_revisions`,
  ).toHaveLength(4);
  await expect(
    Promise.resolve(kthx().sql`delete from radio_folly_revisions`),
  ).rejects.toThrow('append-only');
  await expect(
    Promise.resolve(kthx().sql`update radio_folly_blobs set digest=digest`),
  ).rejects.toThrow('append-only');
});

test('a marker change during publication rolls back staged media and revision', async () => {
  const marker = await claim();
  const { body } = plan(marker.generation);
  const { sites, sql } = kthx();
  const read = spyOn(sites, 'marker')
    .mockResolvedValueOnce(marker)
    .mockImplementationOnce(() =>
      writeMarker(sites.bucket, site, OWNER, marker, new Date(), 'household'),
    );
  try {
    expect((await internal(body)).status).toBe(412);
    expect(await sql`select digest from radio_folly_blobs`).toHaveLength(0);
    expect(await sql`select revision from radio_folly_revisions`).toHaveLength(
      0,
    );
  } finally {
    read.mockRestore();
  }
});

test('household origin serves only the active program and seekable MP3s', async () => {
  const { generation } = await claim();
  const { body, program, path, audio } = plan(generation);
  expect((await internal(body)).status).toBe(200);
  const manifest = await listen();
  expect(manifest.headers.get('cache-control')).toBe('no-store');
  expect(await manifest.json()).toEqual(program);
  const full = await listen(path, { origin: `https://${host}` });
  expect(full.status).toBe(200);
  expect(full.headers.get('cache-control')).toBe('no-store');
  expect(full.headers.get('content-type')).toBe('audio/mpeg');
  expect(full.headers.get('accept-ranges')).toBe('bytes');
  expect(full.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  expect(await full.bytes()).toEqual(new Uint8Array(audio));
  for (const [range, start, end] of [
    ['1-3', 1, 3],
    ['-3', 5, 7],
    ['2-', 2, 7],
    ['4-100', 4, 7],
  ] as const) {
    const slice = await listen(path, { range: `bytes=${range}` });
    expect(slice.status).toBe(206);
    expect(slice.headers.get('content-range')).toBe(`bytes ${start}-${end}/8`);
    expect(slice.headers.get('content-length')).toBe(String(end - start + 1));
    expect(await slice.bytes()).toEqual(
      new Uint8Array(audio.subarray(start, end + 1)),
    );
  }
  for (const range of ['8-', '-0', '3-2', '1-2,5-6', '-']) {
    const invalid = await listen(path, { range: `bytes=${range}` });
    expect(invalid.status).toBe(416);
    expect(invalid.headers.get('content-range')).toBe('bytes */8');
  }
  await kthx().sites.claim('other', OWNER, 'household');
  for (const item of ['program.json', path]) {
    expect((await listen(item, {}, host, 'PUT')).status).toBe(405);
    expect((await listen(item, {}, host, 'HEAD')).status).toBe(405);
    expect(
      (await listen(item, { origin: `https://other.internal.${ZONE}` })).status,
    ).toBe(403);
    expect((await listen(item, { 'sec-fetch-site': 'same-site' })).status).toBe(
      403,
    );
    expect((await listen(item, {}, `other.internal.${ZONE}`)).status).toBe(404);
    expect(
      (await listen(item, { 'x-kthx-private-preview': site })).status,
    ).toBe(404);
    expect(
      (await listen(item, { 'x-kthx-internal-site': '0' }, `${site}.${ZONE}`))
        .status,
    ).toBe(404);
    expect(
      (await listen(item, { 'cf-connecting-ip': '192.0.2.1' })).status,
    ).toBe(404);
    expect(
      (await kthx().fetch(ask(`/api/radio/${item}`, { host }))).status,
    ).toBe(404);
  }
  const files = `/api/internal/sites/${site}/files`;
  const ownerFiles = await internal(
    undefined,
    { 'x-kthx-owner-login': OWNER, 'x-kthx-principal-kind': 'human' },
    files,
  );
  expect(await ownerFiles.json()).toMatchObject({ files: [] });
  const preview = await internal(
    undefined,
    { 'x-kthx-private-preview': site },
    `/api/internal/sites/${site}/preview-files`,
  );
  expect(await preview.json()).toMatchObject({ files: [] });
  expect((await internal(undefined, {}, `${api}/files`)).status).toBe(404);
  expect(
    (await internal(undefined, {}, `/api/cli/sites/${site}/radio`)).ok,
  ).toBe(false);
});

test('visibility changes seal the old epoch, including blob reuse and history', async () => {
  const original = await claim();
  const { body, path } = plan(original.generation);
  expect((await internal(body)).status).toBe(200);
  const bucket = kthx().sites.bucket;
  const hidden = await writeMarker(
    bucket,
    site,
    OWNER,
    original,
    new Date(),
    'private',
  );
  expect((await internal()).status).toBe(404);
  expect((await internal(body)).status).toBe(404);
  expect((await listen(path)).status).toBe(404);
  const visible = await writeMarker(
    bucket,
    site,
    OWNER,
    hidden,
    new Date(),
    'public',
  );
  expect((await internal()).status).toBe(404);
  expect(
    (
      await listen(
        'program.json',
        { 'x-kthx-internal-site': '0' },
        `${site}.${ZONE}`,
      )
    ).status,
  ).toBe(404);
  const { generation } = await writeMarker(
    bucket,
    site,
    OWNER,
    visible,
    new Date(),
    'household',
  );
  expect(await (await internal()).json()).toEqual({
    generation,
    revision: '0',
    program: null,
    history: [],
  });
  expect((await listen(path)).status).toBe(404);
  expect((await internal({ ...body, generation, blobs: {} })).status).toBe(400);
  expect((await internal({ ...body, generation })).status).toBe(200);
  expect(await kthx().sql`select digest from radio_folly_blobs`).toHaveLength(
    2,
  );
});

test('storage rejects smuggled fields, extraneous blobs, incorrect lengths and digests', async () => {
  const { generation } = await claim();
  const { body, asset, program } = plan(generation);
  const invalid = [
    { ...body, extra: true },
    { ...body, blobs: {} },
    { ...body, blobs: { ...body.blobs, ['0'.repeat(64)]: 'AQ==' } },
    {
      ...body,
      blobs: { [asset.sha256]: Buffer.alloc(asset.bytes).toString('base64') },
    },
    {
      ...body,
      blobs: { [asset.sha256]: body.blobs[asset.sha256]!.replace('=', '!') },
    },
    ...[
      { ...program, extra: 'unrelated' },
      { ...program, ui: { ...program.ui, extra: true } },
      { ...program, ui: { ...program.ui, accent: 'blue' } },
      { ...program, stations: [[{}]] },
      { ...program, assets: [{ ...asset, bytes: asset.bytes - 1 }] },
      { ...program, assets: [{ ...asset, src: 'elsewhere' }] },
      { ...program, assets: [{ ...asset, kind: 'other' }] },
      { ...program, assets: [{ ...asset, bytes: 2 * 1024 * 1024 + 1 }] },
      { ...program, assets: Array(65).fill(asset) },
      { ...program, links: { one: {} } },
      { ...program, ui: { ...program.ui, headline: 'x'.repeat(65536) } },
    ].map((program) => ({ ...body, program })),
  ];
  for (const input of invalid) expect((await internal(input)).status).toBe(400);
  expect(await kthx().sql`select digest from radio_folly_blobs`).toHaveLength(
    0,
  );
  expect((await internal(body)).status).toBe(200);
  const badReuse = {
    ...body,
    expected: '1',
    blobs: {},
    program: { ...program, assets: [{ ...asset, bytes: 1 }] },
  };
  expect((await internal(badReuse)).status).toBe(400);
  expect(
    (
      await internal({
        ...badReuse,
        program: {
          ...program,
          assets: [asset, { ...asset, id: 'two', bytes: 1 }],
        },
      })
    ).status,
  ).toBe(400);
  expect(
    await kthx().sql`select revision from radio_folly_revisions`,
  ).toHaveLength(1);
});

test('program byte cap counts references even when the same 2 MiB blob is reused', async () => {
  const { generation } = await claim();
  const { asset, body, program } = plan(
    generation,
    '0',
    Buffer.alloc(2 * 1024 * 1024, 0x55),
  );
  const assets = Array.from({ length: 10 }, (_, n) => ({
    ...asset,
    id: `item-${n}`,
  }));
  expect(
    (await internal({ ...body, program: { ...program, assets } })).status,
  ).toBe(200);
  expect(
    (
      await internal({
        ...body,
        expected: '1',
        blobs: {},
        program: { ...program, assets: [...assets, asset] },
      })
    ).status,
  ).toBe(400);
  expect(await kthx().sql`select digest from radio_folly_blobs`).toHaveLength(
    1,
  );
});

test('history is newest 50 and the retention ceiling never evicts an old revision', async () => {
  const { generation, accessEpoch } = await claim();
  const { body, program } = plan(generation);
  const empty = { ...program, assets: [], stations: [[], [], []] };
  expect((await internal({ ...body, program: empty, blobs: {} })).status).toBe(
    200,
  );
  await kthx()
    .sql`insert into radio_folly_revisions (access_epoch,revision,program)
    select ${accessEpoch},n,${JSON.stringify(empty)}::text::json from generate_series(2,4096) n`;
  const old = await internal(undefined, {}, `${api}?revision=1`);
  expect(await old.json()).toMatchObject({
    revision: '4096',
    program: empty,
    history: Array.from({ length: 50 }, (_, n) => ({
      revision: String(4096 - n),
      at: expect.any(String),
    })),
  });
  expect((await internal({ ...body, expected: '4096' })).status).toBe(507);
  expect(await kthx().sql`select digest from radio_folly_blobs`).toHaveLength(
    0,
  );
});
