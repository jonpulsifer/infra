import { afterAll, describe, expect, test } from 'bun:test';
import { base64urlEncode } from '@repo/archive/bytes';
import { diskDepot } from '../../server/depot.ts';
import type { EngineConfig } from '../../server/env.ts';
import { handler } from '../../server/index.ts';
import { Sites } from '../../server/markers.ts';
import { mintSiteToken } from '../../server/site-tokens.ts';
import { ask, withServer, ZONE } from '../harness/server.ts';

const CONTROL = 'ops.kthx-internal.test';
const ALICE = 'alice@example.test';
const BOB = 'bob@example.test';
const ADMIN = 'admin@example.test';
const ENGINE_SUB = 'system:serviceaccount:kthx-engine:kthx-engine';
const MATE_SUB = 'system:serviceaccount:mate:mate';
const PROXY_SUB = 'system:serviceaccount:kthx-engine:kthx-proxy';

const KID = 'kthx-internal-key';
const PAIR = (await crypto.subtle.generateKey(
  {
    name: 'RSASSA-PKCS1-v1_5',
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: 'SHA-256',
  },
  true,
  ['sign', 'verify'],
)) as CryptoKeyPair;
const JWK = {
  ...(await crypto.subtle.exportKey('jwk', PAIR.publicKey)),
  kid: KID,
  use: 'sig',
  alg: 'RS256',
};

let issuerUrl = '';
const oidcServer = Bun.serve({
  port: 0,
  fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/.well-known/openid-configuration') {
      return Response.json({
        issuer: issuerUrl,
        jwks_uri: `${issuerUrl}/openid/v1/jwks`,
      });
    }
    if (path === '/openid/v1/jwks') {
      return Response.json({ keys: [JWK] });
    }
    return new Response('not found', { status: 404 });
  },
});
issuerUrl = `http://127.0.0.1:${oidcServer.port}`;

afterAll(() => {
  oidcServer.stop(true);
});

const b64 = (value: unknown) =>
  base64urlEncode(new TextEncoder().encode(JSON.stringify(value)));

async function mint(sub: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'RS256', kid: KID, typ: 'JWT' });
  const body = b64({
    iss: issuerUrl,
    aud: ['kthx'],
    sub,
    iat: now,
    nbf: now,
    exp: now + 3600,
  });
  const sig = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    PAIR.privateKey,
    new TextEncoder().encode(`${head}.${body}`),
  );
  return `${head}.${body}.${base64urlEncode(sig)}`;
}

const engineConfig: EngineConfig = {
  issuer: issuerUrl,
  audience: 'kthx',
  subject: ENGINE_SUB,
};

const kthx = withServer({
  controlHost: CONTROL,
  adminLogins: [ADMIN],
  engine: engineConfig,
  internalSubjects: [ENGINE_SUB, MATE_SUB, PROXY_SUB],
});

const MATE_TOKEN = await mint(MATE_SUB);
const PROXY_TOKEN = await mint(PROXY_SUB);

function internalAsk(
  path: string,
  owner: string | null,
  options: {
    method?: string;
    body?: unknown;
    role?: 'admin' | 'member';
    token?: string;
    person?: { id: string; name: string };
  } = {},
): Request {
  const headers: Record<string, string> = {
    'x-kthx-proxy-auth': `Bearer ${options.token ?? MATE_TOKEN}`,
  };
  if (owner !== null) headers['x-kthx-owner-login'] = owner;
  if (options.person) {
    headers['x-kthx-person-id'] = options.person.id;
    headers['x-kthx-person-name'] = options.person.name;
  }
  if (options.role) headers['x-kthx-role'] = options.role;
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
  }
  return ask(path, {
    host: 'kthx.kthx.svc.cluster.local',
    method: options.method ?? 'GET',
    headers,
    ...(options.body !== undefined
      ? { body: JSON.stringify(options.body) }
      : {}),
  });
}

describe('internal site lifecycle, visibility, handoff, and private serving', () => {
  test('filters directory visibility and creates/updates/deletes sites atomically', async () => {
    const pub = await kthx().fetch(
      internalAsk('/api/internal/sites', ALICE, {
        method: 'POST',
        body: {
          name: 'pub-demo',
          visibility: 'public',
          files: [{ path: 'index.html', content: '<h1>pub</h1>' }],
        },
      }),
    );
    expect(pub.status).toBe(201);

    const unlisted = await kthx().fetch(
      internalAsk('/api/internal/sites', ALICE, {
        method: 'POST',
        body: {
          name: 'unlisted-demo',
          visibility: 'unlisted',
          files: [{ path: 'index.html', content: '<h1>unlisted</h1>' }],
        },
      }),
    );
    expect(unlisted.status).toBe(201);

    const hh = await kthx().fetch(
      internalAsk('/api/internal/sites', ALICE, {
        method: 'POST',
        body: {
          name: 'hh-demo',
          visibility: 'household',
          files: [
            { path: 'index.html', content: '<h1>secret</h1>' },
            { path: 'docs/index.html', content: '<h2>docs</h2>' },
          ],
        },
      }),
    );
    expect(hh.status).toBe(201);

    const personalList = '/api/internal/sites?owner=me';
    const alice = await kthx().fetch(internalAsk(personalList, ALICE));
    expect(alice.status).toBe(200);
    const owned = (await alice.json()) as { items: { name: string }[] };
    expect(owned.items.map((item) => item.name).sort()).toEqual([
      'hh-demo',
      'pub-demo',
      'unlisted-demo',
    ]);
    const bob = await kthx().fetch(internalAsk(personalList, BOB));
    expect(bob.status).toBe(200);
    expect(await bob.json()).toMatchObject({ items: [] });
    const visible = await kthx().fetch(internalAsk('/api/internal/sites', BOB));
    expect(await visible.json()).toMatchObject({
      items: [{ name: 'pub-demo', owner: null }],
    });
    expect(
      (
        await kthx().fetch(
          internalAsk(personalList, ALICE, { token: 'invalid' }),
        )
      ).status,
    ).toBe(403);

    const anonDir = await kthx().fetch(ask('/api/sites', { host: ZONE }));
    expect(anonDir.status).toBe(200);
    const { items: anonSites } = (await anonDir.json()) as {
      items: {
        name: string;
        visibility?: string;
      }[];
    };
    expect(anonSites.map((s) => s.name)).toEqual(['pub-demo']);
    expect(anonSites[0]?.visibility).toBeUndefined();

    expect(kthx().gcs.get(kthx().bucket, 'hh-demo/index.html')).toBeUndefined();
    expect(
      kthx().gcs.get(kthx().bucket, 'hh-demo/.kthx')?.metadata?.[
        'kthx-visibility'
      ],
    ).toBe('household');

    const denied = await kthx().fetch(
      internalAsk('/api/internal/sites/hh-demo/files', BOB),
    );
    expect(denied.status).toBe(403);

    const files = await kthx().fetch(
      internalAsk('/api/internal/sites/hh-demo/files', ALICE),
    );
    expect(files.status).toBe(200);
    expect(
      ((await files.json()) as { files: { path: string }[] }).files.map(
        (f) => f.path,
      ),
    ).toEqual(['docs/index.html', 'index.html']);

    const upsert = await kthx().fetch(
      internalAsk('/api/internal/sites/hh-demo/files', ALICE, {
        method: 'PUT',
        body: {
          files: [{ path: 'app.js', content: 'console.log(1);' }],
          deleteMissing: true,
        },
      }),
    );
    expect(upsert.status).toBe(200);
    const afterUpsert = (await (
      await kthx().fetch(
        internalAsk('/api/internal/sites/hh-demo/files', ALICE),
      )
    ).json()) as { files: { path: string }[] };
    expect(afterUpsert.files.map((f) => f.path)).toEqual(['app.js']);
  });

  test('moves a site to another owner for an admin without touching its files', async () => {
    await kthx().fetch(
      internalAsk('/api/internal/sites', ALICE, {
        method: 'POST',
        body: {
          name: 'handover-site',
          visibility: 'unlisted',
          files: [{ path: 'index.html', content: '<h1>handover</h1>' }],
        },
      }),
    );
    const before = kthx().gcs.get(kthx().bucket, 'handover-site/.kthx')
      ?.metadata?.['kthx-deployed'];

    const asMember = await kthx().fetch(
      internalAsk('/api/internal/sites/handover-site', BOB, {
        method: 'PATCH',
        body: { owner: BOB },
      }),
    );
    expect(asMember.status).toBe(403);

    const byOwner = await kthx().fetch(
      internalAsk('/api/internal/sites/handover-site', ALICE, {
        method: 'PATCH',
        body: { owner: BOB },
      }),
    );
    expect(byOwner.status).toBe(403);

    const staleOwner = await kthx().fetch(
      internalAsk('/api/internal/sites/handover-site', ADMIN, {
        method: 'PATCH',
        body: { owner: BOB, expectedOwner: ADMIN },
        role: 'admin',
      }),
    );
    expect(staleOwner.status).toBe(412);
    const asAdmin = await kthx().fetch(
      internalAsk('/api/internal/sites/handover-site', ADMIN, {
        method: 'PATCH',
        body: { owner: BOB, expectedOwner: ALICE },
        role: 'admin',
      }),
    );
    expect(asAdmin.status).toBe(200);
    expect(await asAdmin.json()).toMatchObject({ owner: BOB });
    const marker = kthx().gcs.get(kthx().bucket, 'handover-site/.kthx');
    expect(marker?.metadata?.['kthx-owner']).toBe(BOB);
    expect(marker?.metadata?.['kthx-deployed']).toBe(before as string);
    expect(
      kthx().gcs.get(kthx().bucket, 'handover-site/index.html'),
    ).toBeDefined();

    const adminList = await kthx().fetch(
      internalAsk('/api/internal/sites?scope=all', ADMIN, { role: 'admin' }),
    );
    expect(adminList.status).toBe(200);
    expect(await adminList.json()).toMatchObject({
      signedInAs: ADMIN,
      items: expect.arrayContaining([
        expect.objectContaining({ name: 'handover-site', owner: BOB }),
      ]),
    });
    const memberList = await kthx().fetch(
      internalAsk('/api/internal/sites?scope=all', ALICE),
    );
    expect(memberList.status).toBe(403);

    const aliceGone = await kthx().fetch(
      internalAsk('/api/internal/sites?owner=me', ALICE),
    );
    expect(await aliceGone.json()).toMatchObject({ items: [] });
    const bobOwns = await kthx().fetch(
      internalAsk('/api/internal/sites?owner=me', BOB),
    );
    expect(await bobOwns.json()).toMatchObject({
      items: [expect.objectContaining({ name: 'handover-site' })],
    });

    const badOwner = await kthx().fetch(
      internalAsk('/api/internal/sites/handover-site', ADMIN, {
        method: 'PATCH',
        body: { owner: 'not a login' },
        role: 'admin',
      }),
    );
    expect(badOwner.status).toBe(400);
  });

  test('moves objects cleanly when switching household <-> unlisted visibility', async () => {
    await kthx().fetch(
      internalAsk('/api/internal/sites', ALICE, {
        method: 'POST',
        body: {
          name: 'flip-site',
          visibility: 'unlisted',
          files: [{ path: 'index.html', content: '<h1>flip</h1>' }],
        },
      }),
    );
    expect(kthx().gcs.get(kthx().bucket, 'flip-site/index.html')).toBeDefined();

    const toHousehold = await kthx().fetch(
      internalAsk('/api/internal/sites/flip-site', ALICE, {
        method: 'PATCH',
        body: { visibility: 'household' },
      }),
    );
    expect(toHousehold.status).toBe(200);
    expect(
      kthx().gcs.get(kthx().bucket, 'flip-site/index.html'),
    ).toBeUndefined();

    const servedPrivate = await kthx().fetch(
      ask('/_internal/private-site/flip-site/', {
        host: CONTROL,
        headers: {
          'x-kthx-proxy-auth': `Bearer ${PROXY_TOKEN}`,
          'x-kthx-person-id': ALICE,
          'x-kthx-person-name': 'Alice',
        },
      }),
    );
    expect(servedPrivate.status).toBe(200);
    expect(await servedPrivate.text()).toBe('<h1>flip</h1>');

    const toPublic = await kthx().fetch(
      internalAsk('/api/internal/sites/flip-site', ALICE, {
        method: 'PATCH',
        body: { visibility: 'public' },
      }),
    );
    expect(toPublic.status).toBe(200);
    expect(kthx().gcs.get(kthx().bucket, 'flip-site/index.html')).toBeDefined();
    const removedPrivate = await kthx().fetch(
      ask('/_internal/private-site/flip-site/', {
        host: CONTROL,
        headers: {
          'x-kthx-proxy-auth': `Bearer ${PROXY_TOKEN}`,
          'x-kthx-person-id': ALICE,
          'x-kthx-person-name': 'Alice',
        },
      }),
    );
    expect(removedPrivate.status).toBe(404);
  });

  test('binds Internal site APIs and content to the private listener without cookies', async () => {
    await kthx().fetch(
      internalAsk('/api/internal/sites', ALICE, {
        method: 'POST',
        body: {
          name: 'vault-app',
          visibility: 'household',
          files: [
            { path: 'index.html', content: '<h1>vault</h1>' },
            { path: 'sub/index.html', content: '<h1>sub</h1>' },
          ],
        },
      }),
    );

    const siteHost = `vault-app.${ZONE}`;
    const internalHost = `vault-app.internal.${ZONE}`;
    const headers = { 'x-kthx-internal-site': '1' };
    for (const path of [
      '/api/db',
      '/api/me',
      '/api/ws',
      '/files/notes.txt',
      '/_internal/private-site/vault-app/sub/',
    ]) {
      for (const init of [
        { host: siteHost },
        { host: siteHost, headers },
        { host: internalHost },
        { host: ZONE, headers },
      ]) {
        expect((await kthx().fetch(ask(path, init))).status).toBe(404);
      }
    }
    const handoffResp = await kthx().fetch(
      internalAsk('/api/internal/sites/vault-app/handoff', BOB, {
        method: 'POST',
        person: { id: BOB, name: Buffer.from('Bob Büller').toString('latin1') },
        body: { personId: 'ignored', personName: 'Ignored', next: '/sub/' },
      }),
    );
    expect(handoffResp.status).toBe(200);
    const url = `https://${internalHost}`;
    expect(await handoffResp.json()).toEqual({ url: `${url}/sub/` });
    const internal = (path: string) =>
      kthx().fetch(ask(path, { host: internalHost, headers }));
    const meResp = await internal('/api/me');
    expect(meResp.status).toBe(200);
    expect(await meResp.json()).toMatchObject({
      site: { name: 'vault-app', url },
    });
    expect((await internal('/api/db')).status).toBe(200);
    const subResp = await internal('/_internal/private-site/vault-app/sub/');
    expect(subResp.status).toBe(200);
    expect(await subResp.text()).toBe('<h1>sub</h1>');

    const dbQuery = await kthx().fetch(
      internalAsk('/api/internal/sites/vault-app/db/query', ALICE, {
        method: 'POST',
        body: {},
      }),
    );
    expect(dbQuery.status).toBe(200);

    const write = (login: string, expectedEtag: unknown, doc: object) =>
      kthx().fetch(
        internalAsk('/api/internal/sites/vault-app/db/write', login, {
          method: 'POST',
          body: { collection: 'notes', id: 'sweep', doc, expectedEtag },
        }),
      );
    const grant = await kthx().fetch(
      internalAsk('/api/internal/sites/vault-app/grants', ALICE, {
        method: 'PUT',
        body: { subject: BOB, role: 'viewer' },
      }),
    );
    expect(grant.ok).toBe(true);
    expect((await write(BOB, null, { status: 'done' })).status).toBe(403);
    expect((await write(ALICE, '*', { status: 'done' })).status).toBe(400);
    const created = await write(ALICE, null, {
      status: 'open',
      annotation: 'keep',
    });
    expect(created.status).toBe(201);
    const { etag } = (await created.json()) as { etag: string };
    expect((await write(ALICE, null, { status: 'done' })).status).toBe(412);
    const updated = await write(ALICE, etag, { status: 'done' });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({
      status: 'done',
      annotation: 'keep',
    });
    expect((await write(ALICE, etag, { status: 'open' })).status).toBe(412);
    const result = await kthx().fetch(
      internalAsk('/api/internal/sites/vault-app/db/query', ALICE, {
        method: 'POST',
        body: { collection: 'notes' },
      }),
    );
    expect(await result.json()).toMatchObject({
      items: [{ id: 'sweep', status: 'done' }],
    });

    const uploads = await kthx().fetch(
      internalAsk('/api/internal/sites/vault-app/uploads', ALICE),
    );
    expect(uploads.status).toBe(200);
    expect(await uploads.json()).toEqual({ items: [] });
  });

  test('sees visibility flips across handlers and revokes previous handoffs', async () => {
    const path = '/api/internal/sites/revoke-site';
    const siteHost = `revoke-site.${ZONE}`;
    const contentPath = '/_internal/private-site/revoke-site/';
    const create = (visibility: string) =>
      kthx().fetch(
        internalAsk('/api/internal/sites', ALICE, {
          method: 'POST',
          body: {
            name: 'revoke-site',
            visibility,
            files: [{ path: 'index.html', content: '<h1>revoke</h1>' }],
          },
        }),
      );
    expect((await create('unlisted')).status).toBe(201);

    const { config, sql, pg, sites, depotDir } = kthx();
    const replica = handler(
      config,
      sql,
      diskDepot(depotDir),
      new Sites(sites.bucket),
      pg,
    );
    const siteRequest = (path: string, init: RequestInit = {}) =>
      replica(ask(path, { host: siteHost, ...init }));
    const mintHandoff = async (login = ALICE) => {
      const response = await kthx().fetch(
        internalAsk(`${path}/handoff`, login, {
          method: 'POST',
          person: { id: login, name: 'Owner' },
          body: {},
        }),
      );
      expect(response.status).toBe(200);
      const url = new URL(((await response.json()) as { url: string }).url);
      return `${url.pathname}${url.search}`;
    };
    const redeem = async (url: string) => {
      const response = await siteRequest(url);
      expect(response?.status).toBe(302);
      return response?.headers.get('set-cookie')?.split(';')[0] ?? '';
    };
    const readContent = (cookie: string) =>
      replica(ask(contentPath, { host: CONTROL, headers: { cookie } }));

    const staleLink = await kthx().fetch(
      internalAsk(path + '/handoff', ALICE, {
        method: 'POST',
        person: { id: 'alice', name: 'Alice' },
        body: { restricted: true },
      }),
    );
    const direct = (await staleLink.json()) as { url: string };
    expect(direct).not.toHaveProperty('token');
    expect(new URL(direct.url).pathname).toBe('/');
    const publicHandoff = await mintHandoff();
    const publicCookie = await redeem(publicHandoff);
    expect(
      (
        await siteRequest('/api/files/notes.txt', {
          method: 'PUT',
          headers: {
            'content-type': 'text/plain',
            origin: `http://${siteHost}`,
          },
          body: 'notes',
        })
      )?.status,
    ).toBe(201);
    const publicFile = await siteRequest('/files/notes.txt');
    expect(publicFile?.status).toBe(200);
    const etag = publicFile?.headers.get('etag') ?? '';
    await publicFile?.text();

    const flip = await kthx().fetch(
      internalAsk(path, ALICE, {
        method: 'PATCH',
        body: { visibility: 'household' },
      }),
    );
    expect(flip.status).toBe(200);
    expect((await siteRequest(publicHandoff))?.status).toBe(404);
    expect(
      (await siteRequest('/api', { headers: { cookie: publicCookie } }))
        ?.status,
    ).toBe(404);
    expect(
      (
        await siteRequest('/files/notes.txt', {
          headers: { cookie: publicCookie, 'if-none-match': etag },
        })
      )?.status,
    ).toBe(404);
    expect((await readContent(publicCookie))?.status).toBe(404);
    expect(
      (
        await siteRequest('/api/ws', {
          headers: { cookie: publicCookie, upgrade: 'websocket' },
        })
      )?.status,
    ).toBe(404);

    const internalRequest = (path: string) =>
      replica(
        ask(path, {
          host: `revoke-site.internal.${ZONE}`,
          headers: { 'x-kthx-internal-site': '1' },
        }),
      );
    const publish = await kthx().fetch(
      internalAsk(`${path}/files`, ALICE, {
        method: 'PUT',
        body: { files: [{ path: 'index.html', content: '<h1>new</h1>' }] },
      }),
    );
    expect(publish.status).toBe(200);
    const transfer = await kthx().fetch(
      internalAsk(path, ADMIN, {
        method: 'PATCH',
        role: 'admin',
        body: { owner: BOB },
      }),
    );
    expect(transfer.status).toBe(200);
    expect((await internalRequest(contentPath))?.status).toBe(200);
    const restrictedFile = await internalRequest('/files/notes.txt');
    expect(restrictedFile?.headers.get('cache-control')).toBe(
      'private, no-store',
    );
    await restrictedFile?.text();

    const { token } = await mintSiteToken(sql, {
      subject: BOB,
      createdBy: BOB,
      maxRole: 'admin',
    });
    const cliFlip = (visibility: string) =>
      kthx().fetch(
        ask('/api/cli/sites/revoke-site', {
          host: CONTROL,
          token,
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ visibility }),
        }),
      );
    expect((await cliFlip('private')).status).toBe(200);
    expect((await internalRequest(contentPath))?.status).toBe(401);
    expect((await internalRequest('/api/me'))?.status).toBe(404);
    const privateHandoff = await mintHandoff(BOB);
    const privateCookie = await redeem(privateHandoff);
    expect((await readContent(privateCookie))?.status).toBe(200);
    expect((await cliFlip('household')).status).toBe(200);
    expect((await readContent(privateCookie))?.status).toBe(404);
    expect((await cliFlip('private')).status).toBe(200);
    expect((await siteRequest(privateHandoff))?.status).toBe(401);
    expect((await readContent(privateCookie))?.status).toBe(401);
    const currentHandoff = await mintHandoff(BOB);
    const currentCookie = await redeem(currentHandoff);
    expect((await readContent(currentCookie))?.status).toBe(200);

    expect(
      (await kthx().fetch(internalAsk(path, BOB, { method: 'DELETE' }))).status,
    ).toBe(200);
    expect((await siteRequest(currentHandoff))?.status).toBe(404);
    expect((await create('private')).status).toBe(201);
    expect((await siteRequest(currentHandoff))?.status).toBe(401);
    expect((await readContent(currentCookie))?.status).toBe(401);
  });

  test('routes internal calls on cluster service host and blocks tunnel headers', async () => {
    const svcHost = 'kthx.kthx.svc.cluster.local:8080';
    const created = await kthx().fetch(
      ask('/api/internal/sites', {
        host: svcHost,
        method: 'POST',
        headers: {
          'x-kthx-proxy-auth': `Bearer ${MATE_TOKEN}`,
          'x-kthx-owner-login': ALICE,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          name: 'svc-site',
          visibility: 'household',
          files: [{ path: 'index.html', content: '<h1>svc</h1>' }],
        }),
      }),
    );
    expect(created.status).toBe(201);

    const served = await kthx().fetch(
      ask('/_internal/private-site/svc-site/', {
        host: svcHost,
        headers: { 'x-kthx-proxy-auth': `Bearer ${PROXY_TOKEN}` },
      }),
    );
    expect(served.status).toBe(200);
    expect(await served.text()).toBe('<h1>svc</h1>');

    const blockedApi = await kthx().fetch(
      ask('/api/internal/sites', {
        host: svcHost,
        method: 'POST',
        address: '203.0.113.9',
        headers: {
          'x-kthx-proxy-auth': `Bearer ${MATE_TOKEN}`,
          'x-kthx-owner-login': ALICE,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ name: 'blocked-svc' }),
      }),
    );
    expect(blockedApi.status).toBe(404);

    const blockedPrivate = await kthx().fetch(
      ask('/_internal/private-site/svc-site/', {
        host: svcHost,
        address: '203.0.113.9',
        headers: { 'x-kthx-proxy-auth': `Bearer ${PROXY_TOKEN}` },
      }),
    );
    expect(blockedPrivate.status).toBe(404);
  });
});

test('preview writes require current generation, private visibility and original owner', async () => {
  for (const visibility of ['private', 'public']) {
    const name = `preview-${visibility}`;
    const create = internalAsk('/api/internal/sites', BOB, {
      method: 'POST',
      body: {
        name,
        visibility,
        files: [{ path: 'index.html', content: 'original' }],
      },
    });
    create.headers.set('x-kthx-principal-kind', 'agent');
    create.headers.set('x-kthx-created-by', ALICE);
    const res = await kthx().fetch(create);
    expect(res.status).toBe(201);
    const { generation } = (await res.json()) as { generation: string };
    const write = async (owner: string, version: string) => {
      const req = internalAsk(
        `/api/internal/sites/${name}/preview-files`,
        BOB,
        {
          method: 'PUT',
          body: {
            generation: version,
            files: [{ path: 'index.html', content: 'new' }],
          },
        },
      );
      req.headers.set('x-kthx-principal-kind', 'agent');
      req.headers.set('x-kthx-created-by', owner);
      return (await kthx().fetch(req)).status;
    };
    expect(await write(ALICE, 'stale')).toBe(403);
    expect(await write(BOB, generation)).toBe(403);
    expect(await write(ALICE, generation)).toBe(
      visibility === 'private' ? 200 : 403,
    );
  }
});

test('site roles govern agent reads, writes and preview copies without delegating owner rights', async () => {
  const source = 'radio-source';
  const bytes = Buffer.alloc(8 * 1024 * 1024, 0xff);
  const audio = {
    path: 'clip.mp3',
    encoding: 'base64',
    content: bytes.toString('base64'),
  };
  const created = await kthx().fetch(
    internalAsk('/api/internal/sites', ALICE, {
      method: 'POST',
      body: { name: source, visibility: 'private', files: [audio] },
    }),
  );
  expect(created.status).toBe(201);
  const scoped = (
    name: string,
    method = 'GET',
    body?: unknown,
    human = ALICE,
    token = MATE_TOKEN,
  ) => {
    const req = internalAsk(`/api/internal/sites/${name}`, BOB, {
      method,
      body,
      token,
    });
    req.headers.set('x-kthx-principal-kind', 'agent');
    req.headers.set('x-kthx-created-by', human);
    req.headers.set('x-kthx-private-preview', source);
    return kthx().fetch(req);
  };
  const path = `${source}/preview-files`;
  expect((await scoped(path, 'GET', undefined, ADMIN)).status).toBe(403);
  expect(
    (await scoped(path, 'GET', undefined, ALICE, PROXY_TOKEN)).status,
  ).toBe(403);
  expect((await scoped(path, 'PUT', {})).status).toBe(403);
  const base = `/api/internal/sites/${source}`;
  const files = (write = false) => {
    const req = internalAsk(
      `${base}/files?textOnly=1`,
      BOB,
      write
        ? {
            method: 'PUT',
            body: { files: [{ path: 'index.html', content: 'updated' }] },
          }
        : {},
    );
    req.headers.set('x-kthx-principal-kind', 'agent');
    req.headers.set('x-kthx-created-by', ALICE);
    return kthx().fetch(req);
  };
  const grant = async (role: 'viewer' | 'editor') => {
    expect(
      (
        await kthx().fetch(
          internalAsk(`${base}/grants`, ALICE, {
            method: 'PUT',
            body: { subject: BOB, role },
          }),
        )
      ).ok,
    ).toBe(true);
  };
  expect((await scoped(path)).status).toBe(403);
  expect((await files()).status).toBe(403);
  expect((await files(true)).status).toBe(403);
  await grant('viewer');
  expect((await files(true)).status).toBe(403);
  const read = await files();
  expect(read.status).toBe(200);
  const responseText = await read.text();
  expect(responseText.length).toBeLessThan(1024);
  const manifest = JSON.parse(responseText) as {
    generation: string;
    files: unknown[];
  };
  expect(manifest.files).toEqual([
    {
      path: audio.path,
      encoding: 'base64',
      size: bytes.length,
      contentType: 'audio/mpeg',
      omitted: true,
    },
  ]);
  expect(manifest).toMatchObject({ name: source, canWrite: false });
  const payload = {
    visibility: 'private',
    files: [],
    copyAudioPaths: [audio.path],
    sourceGeneration: manifest.generation,
  };
  const revoke = async () =>
    expect(
      (
        await kthx().fetch(
          internalAsk(`${base}/grants/${encodeURIComponent(BOB)}`, ALICE, {
            method: 'DELETE',
          }),
        )
      ).ok,
    ).toBe(true);
  await revoke();
  expect((await scoped('preview-create', 'POST', payload, ADMIN)).status).toBe(
    403,
  );
  expect((await scoped('preview-create', 'POST', payload)).status).toBe(403);
  await grant('viewer');
  for (const invalid of ['../clip.mp3', 'index.html'])
    expect(
      (
        await scoped('preview-create', 'POST', {
          ...payload,
          copyAudioPaths: [invalid],
        })
      ).status,
    ).toBe(400);
  expect(
    (
      await scoped('preview-create', 'POST', {
        ...payload,
        sourceGeneration: 'stale',
      })
    ).ok,
  ).toBe(false);
  expect(
    (await scoped('preview-create', 'POST', { ...payload, name: 'chosen' }))
      .status,
  ).toBe(403);
  const preview = await scoped('preview-create', 'POST', payload);
  expect(preview.status).toBe(201);
  const result = (await preview.json()) as {
    name: string;
    generation: string;
    previewProof: string;
  };
  expect({ ...result }).toMatchObject({
    owner: ALICE,
    visibility: 'private',
    url: expect.any(String),
    generation: expect.any(String),
  });
  const copied = await Bun.file(
    `${kthx().depotDir}/private-sites/${result.name}/${audio.path}`,
  ).arrayBuffer();
  expect(bytes.equals(Buffer.from(copied))).toBe(true);
  const target = `${result.name}/preview-files`;
  expect((await scoped(target)).status).toBe(403);
  const update = {
    generation: result.generation,
    files: [{ path: 'index.html', content: 'new' }],
  };
  expect((await scoped(target, 'PUT', update)).status).toBe(403);
  const authorized = { ...update, previewProof: result.previewProof };
  const write = await scoped(target, 'PUT', authorized);
  expect(write.status).toBe(200);
  const next = (await write.json()) as { generation: string };
  expect({ ...next }).toMatchObject({
    name: result.name,
    visibility: 'private',
    generation: expect.any(String),
  });
  expect(next.generation).not.toBe(result.generation);
  expect((await scoped(target, 'PUT', authorized)).status).toBe(403);
  await grant('editor');
  expect(await (await files()).json()).toMatchObject({ canWrite: true });
  expect((await files(true)).status).toBe(200);
  expect(await (await files()).json()).toMatchObject({
    files: [
      { path: 'clip.mp3', omitted: true },
      { path: 'index.html', content: 'updated' },
    ],
  });
  await revoke();
  expect((await files(true)).status).toBe(403);
  for (const name of [source, result.name])
    expect(
      (
        await kthx().fetch(
          internalAsk(`/api/internal/sites/${name}/files`, BOB),
        )
      ).status,
    ).toBe(403);
  expect((await scoped(path, 'GET', undefined, ADMIN)).status).toBe(403);
});

test('a corrupt private copy leaves the original marker and objects intact', async () => {
  const name = 'copy-check';
  const { config, sql, pg, sites, depotDir, gcs, bucket } = kthx();
  const created = await kthx().fetch(
    internalAsk('/api/internal/sites', ALICE, {
      method: 'POST',
      body: {
        name,
        visibility: 'unlisted',
        files: [{ path: 'index.html', content: 'before' }],
      },
    }),
  );
  expect(created.status).toBe(201);
  const original = gcs.get(bucket, `${name}/index.html`);
  expect(original).toBeDefined();
  const replica = handler(
    config,
    sql,
    { ...diskDepot(depotDir), open: async () => new Response('broken').body },
    new Sites(sites.bucket),
    pg,
  );
  const result = await replica(
    internalAsk(`/api/internal/sites/${name}`, ALICE, {
      method: 'PATCH',
      body: { visibility: 'private' },
    }),
  );
  expect(result?.status).toBeGreaterThanOrEqual(500);
  expect((await new Sites(sites.bucket).marker(name))?.visibility).toBe(
    'unlisted',
  );
  expect(gcs.get(bucket, `${name}/index.html`)).toEqual(original);
});

function audioRequest(
  name: string,
  path: string,
  bytes = Buffer.of(0xff),
  login = ALICE,
): Request {
  const url = `/api/internal/sites/${name}/files?path=${encodeURIComponent(path)}`;
  const req = internalAsk(url, login, { method: 'POST' });
  req.headers.set('content-type', 'application/octet-stream');
  req.headers.set('x-kthx-principal-kind', 'agent');
  req.headers.set('x-kthx-created-by', ALICE);
  return new Request(req, { body: bytes });
}

test('only editors can import audio; a large household file is served intact', async () => {
  const name = 'radio-folly';
  const path = 'vol2/song.mp3';
  const bytes = Buffer.alloc(3 * 1024 * 1024, 0xa5);
  const { fetch, sites } = kthx();
  const created = await fetch(
    internalAsk('/api/internal/sites', ALICE, {
      method: 'POST',
      body: {
        name,
        visibility: 'household',
        files: [{ path: 'index.html', content: 'keep' }],
      },
    }),
  );
  const before = (await created.json()) as { generation: string };
  const grant = async (role: string) => {
    const res = await fetch(
      internalAsk(`/api/internal/sites/${name}/grants`, ALICE, {
        method: 'PUT',
        body: { subject: BOB, role },
      }),
    );
    expect(res.ok).toBe(true);
  };
  await grant('viewer');
  expect((await fetch(audioRequest(name, path, undefined, BOB))).status).toBe(
    403,
  );
  await grant('editor');
  const preview = audioRequest(name, path, undefined, BOB);
  preview.headers.set('x-kthx-private-preview', 'source');
  expect((await fetch(preview)).status).toBe(403);

  const stale = audioRequest(name, path, bytes, BOB);
  stale.headers.set('if-match', '"stale"');
  expect((await fetch(stale)).status).toBe(412);
  const upload = audioRequest(name, path, bytes, BOB);
  upload.headers.set('if-match', `"${before.generation}"`);
  const res = await fetch(upload);
  expect(res.status).toBe(201);
  const marker = await sites.marker(name);
  expect(marker?.generation).not.toBe(before.generation);
  expect(await res.json()).toEqual({
    name,
    path,
    visibility: 'household',
    generation: marker?.generation,
    bytes: bytes.length,
    sha256: new Bun.CryptoHasher('sha256').update(bytes).digest('hex'),
  });
  expect((await fetch(audioRequest(name, path))).status).toBe(409);
  expect(await sites.marker(name)).toEqual(marker);
  const read = (file: string) =>
    fetch(internalAsk(`/_internal/private-site/${name}/${file}`, ALICE));
  for (const query of ['', '?textOnly=1']) {
    const listing = await fetch(
      internalAsk(`/api/internal/sites/${name}/files${query}`, BOB),
    );
    expect(await listing.json()).toMatchObject({
      files: [
        { path: 'index.html', content: 'keep' },
        { path, size: bytes.length, omitted: true },
      ],
    });
  }
  const studio = 'disco-studio-agent@kthx.dev';
  const recording = () => {
    const request = internalAsk(
      `/api/internal/sites/${name}/files?paths=${path}`,
      studio,
    );
    request.headers.set('x-kthx-principal-kind', 'agent');
    return fetch(request);
  };
  expect((await recording()).status).toBe(403);
  await fetch(
    internalAsk(`/api/internal/sites/${name}/grants`, ALICE, {
      method: 'PUT',
      body: { subject: studio, role: 'viewer' },
    }),
  );
  const result = (await (await recording()).json()) as {
    files: { content: string }[];
  };
  expect(Buffer.from(result.files[0]!.content, 'base64').equals(bytes)).toBe(
    true,
  );
  const served = await read(path);
  expect(served.headers.get('content-type')).toBe('audio/mpeg');
  expect(Buffer.from(await served.arrayBuffer()).equals(bytes)).toBe(true);
  expect(await (await read('index.html')).text()).toBe('keep');
});

test('public imports use conditional GCS creation and never replace a file', async () => {
  const { fetch, site, gcs, bucket } = kthx();
  const { name } = await site('audio', ALICE);
  const path = 'music/song.ogg';
  const key = `${name}/${path}`;
  expect((await fetch(audioRequest(name, path))).status).toBe(201);
  expect(gcs.calls).toContainEqual(
    expect.objectContaining({
      bucket,
      name: key,
      kind: 'write',
      ifGenerationMatch: '0',
    }),
  );
  expect(gcs.calls).toContainEqual(
    expect.objectContaining({ bucket, name: key, kind: 'read' }),
  );
  expect((await fetch(audioRequest(name, path, Buffer.of(2)))).status).toBe(
    409,
  );
  expect(gcs.get(bucket, key)?.bytes).toEqual(Uint8Array.of(0xff));
});

test('imports reject unsafe paths, non-audio extensions and invalid bodies', async () => {
  const { fetch, site } = kthx();
  const { name } = await site('format', ALICE);
  for (const path of [
    '',
    '../song.mp3',
    '/song.mp3',
    'a\\song.mp3',
    'a//song.ogg',
    '.hidden/song.wav',
    'api/song.mp3',
    'song.mp3.js',
  ]) {
    expect((await fetch(audioRequest(name, path))).status).toBe(400);
  }
  const wrong = audioRequest(name, 'song.mp3');
  wrong.headers.set('content-type', 'audio/mpeg');
  expect((await fetch(wrong)).status).toBe(400);
  expect(
    (await fetch(audioRequest(name, 'song.wav', Buffer.alloc(0)))).status,
  ).toBe(400);
  const large = audioRequest(
    name,
    'song.wav',
    Buffer.alloc(32 * 1024 * 1024 + 1),
  );
  expect((await fetch(large)).status).toBe(413);
});

test('corrupt private import readback fails without advancing the marker', async () => {
  const { config, sql, pg, sites, depotDir } = kthx();
  const name = 'audio-check';
  const marker = await sites.claim(name, ALICE, 'private');
  const replica = handler(
    config,
    sql,
    {
      ...diskDepot(depotDir),
      open: async () => new Response('x').body,
    },
    sites,
    pg,
  );
  expect((await replica(audioRequest(name, 'song.wav')))?.status).toBe(500);
  expect(await sites.marker(name)).toEqual(marker);
  expect((await kthx().fetch(audioRequest(name, 'song.wav'))).status).toBe(409);
});
