import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import { base64urlEncode } from '@repo/archive/bytes';
import {
  ENGINE_PAGE,
  EngineKeys,
  FAILED_RELOAD_MS,
  KEYS_STALE_MS,
  KEYS_TTL_MS,
  MAX_ENGINE_PAGE,
  RELOAD_WAIT_MS,
} from '../../server/engine.ts';
import {
  ConfigError,
  type EngineConfig,
  readConfig,
} from '../../server/env.ts';
import { ask, OWNER, withServer, ZONE } from '../harness/server.ts';

const CONTROL = 'ops.kthx-engine.test';
const IDENTITY = 'ops.kthx-tailnet.test';
const PROXY = '10.42.0.7';
const OPERATOR = 'operator@example.test';
const AUDIENCE = 'kthx';
const SUBJECT = 'system:serviceaccount:spindrift:spindrift';

type Pair = CryptoKeyPair & {
  readonly kid: string;
  readonly alg: 'RS256' | 'ES384';
  readonly jwk: JsonWebKey;
};

async function pair(
  kid: string,
  alg: 'RS256' | 'ES384' = 'RS256',
): Promise<Pair> {
  const params =
    alg === 'ES384'
      ? ({ name: 'ECDSA', namedCurve: 'P-384' } as const)
      : ({
          name: 'RSASSA-PKCS1-v1_5',
          modulusLength: 2048,
          publicExponent: new Uint8Array([1, 0, 1]),
          hash: 'SHA-256',
        } as const);
  const keys = (await crypto.subtle.generateKey(params, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey('jwk', keys.publicKey);
  return {
    ...keys,
    kid,
    alg,
    jwk: { ...jwk, kid, use: 'sig', alg } as JsonWebKey,
  };
}

const SIGNER = await pair('signer');
const OTHER = await pair('other');
const EC_SIGNER = await pair('ec-signer', 'ES384');

interface Issuer {
  keys: JsonWebKey[];
  jwksUri?: string;
  down?: boolean;
  discovery: number;
  jwks: number;
}

const issuers = new Map<string, Issuer>();

const server: Bun.Server<unknown> = Bun.serve({
  port: 0,
  fetch(request): Response {
    const { pathname } = new URL(request.url);
    const [, path = '', ...rest] = pathname.split('/');
    const issuer = issuers.get(path);
    if (issuer === undefined || issuer.down) {
      return new Response('down', { status: 503 });
    }
    const base = new URL(`/${path}`, request.url).href;
    const tail = rest.join('/');
    if (tail === '.well-known/openid-configuration') {
      issuer.discovery += 1;
      return Response.json({
        issuer: base,
        jwks_uri: issuer.jwksUri ?? `${base}/openid/v1/jwks`,
      });
    }
    if (tail === 'openid/v1/jwks') {
      issuer.jwks += 1;
      return Response.json({ keys: issuer.keys });
    }
    return new Response('not here', { status: 404 });
  },
});

afterAll(() => {
  server.stop(true);
});

function issue(
  keys: readonly Pair[] = [SIGNER],
  extra: Partial<Issuer> = {},
): EngineConfig & { readonly served: Issuer } {
  const path = `i${crypto.randomUUID().replaceAll('-', '')}`;
  const served: Issuer = {
    keys: keys.map((key) => key.jwk),
    discovery: 0,
    jwks: 0,
    ...extra,
  };
  issuers.set(path, served);
  return {
    issuer: `http://127.0.0.1:${server.port}/${path}`,
    audience: AUDIENCE,
    subject: SUBJECT,
    served,
  };
}

const json = (value: unknown): string =>
  base64urlEncode(new TextEncoder().encode(JSON.stringify(value)));

async function mint(
  engine: EngineConfig,
  claims: Record<string, unknown> = {},
  key: Pair = SIGNER,
  now = Date.now(),
): Promise<string> {
  const seconds = Math.floor(now / 1000);
  const head = json({ alg: key.alg, kid: key.kid, typ: 'JWT' });
  const body = json({
    iss: engine.issuer,
    aud: [engine.audience],
    sub: engine.subject,
    iat: seconds,
    nbf: seconds,
    exp: seconds + 3600,
    ...claims,
  });
  const signature = await crypto.subtle.sign(
    key.alg === 'ES384'
      ? { name: 'ECDSA', hash: 'SHA-384' }
      : 'RSASSA-PKCS1-v1_5',
    key.privateKey,
    new TextEncoder().encode(`${head}.${body}`),
  );
  return `${head}.${body}.${base64urlEncode(signature)}`;
}

const ENGINE = issue();

const kthx = withServer({
  controlHost: CONTROL,
  identityHost: IDENTITY,
  tailnetProxies: ['10.42.0.0/16'],
  adminLogins: [OPERATOR],
  engine: { issuer: ENGINE.issuer, audience: AUDIENCE, subject: SUBJECT },
});

const TOKEN = await mint(ENGINE);

async function engine(
  path: string,
  init: Parameters<typeof ask>[1] = {},
  use: () => ReturnType<typeof kthx> = kthx,
) {
  const response = await use().fetch(
    ask(`/api/engine${path}`, { host: CONTROL, token: TOKEN, ...init }),
  );
  return { status: response.status, body: await response.json() };
}

function reserve(holder: unknown, names: unknown) {
  return engine('/reservations', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ holder, names }),
  });
}

async function reserved(): Promise<{ name: string; holder: string }[]> {
  return (await kthx().sql`
    select name, holder from reservations order by name
  `) as { name: string; holder: string }[];
}

async function remove(name: string, token: string): Promise<void> {
  const response = await kthx().fetch(
    ask(`/api/sites/${name}`, { method: 'DELETE', host: CONTROL, token }),
  );
  expect(response.status).toBe(204);
}

describe('the engine credential', () => {
  test('opens the surface with a token from the named issuer', async () => {
    expect(await engine('/sites')).toEqual({
      status: 200,
      body: { total: 0, items: [], next: null },
    });
  });

  test('refuses every other token as 401, and never logs one', async () => {
    const now = Math.floor(Date.now() / 1000);
    const forged = await mint(ENGINE, {}, { ...OTHER, kid: SIGNER.kid });
    const refused: Record<string, string | undefined> = {
      none: undefined,
      signature: forged,
      audience: await mint(ENGINE, { aud: ['https://kubernetes.default.svc'] }),
      issuer: await mint(ENGINE, { iss: 'https://oidc.example.test/folly' }),
      subject: await mint(ENGINE, {
        sub: 'system:serviceaccount:kthx:kthx',
      }),
      expired: await mint(ENGINE, { exp: now - 120 }),
      early: await mint(ENGINE, { nbf: now + 600 }),
      garbage: 'not.a.jwt',
    };
    const errors = spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      for (const [why, token] of Object.entries(refused)) {
        const answer = await engine('/sites', { token });
        expect({ why, ...answer }).toEqual({
          why,
          status: 401,
          body: {
            code: 'NOT_ENGINE',
            message: "this path answers the engine's service token only",
          },
        });
      }
      const logged = errors.mock.calls.flat().map(String).join('\n');
      expect(logged).toContain('the engine credential');
      expect(logged).toContain('signature failed');
      for (const token of Object.values(refused)) {
        if (token === undefined) continue;
        expect(logged).not.toContain(token);
        expect(logged).not.toContain(token.split('.')[2] ?? token);
      }
      expect(logged).not.toContain(TOKEN);
    } finally {
      errors.mockRestore();
    }
  });

  test('refuses a request from a browser, token or not', async () => {
    expect(
      await engine('/sites', { headers: { origin: `https://${CONTROL}` } }),
    ).toMatchObject({ status: 403, body: { code: 'FORBIDDEN' } });
  });

  test('answers an unknown path 404 and a known one with the wrong verb 405', async () => {
    expect((await engine('')).status).toBe(404);
    expect((await engine('/nothing')).status).toBe(404);
    expect((await engine('/sites/a/b')).status).toBe(404);
    expect((await engine('/sites', { method: 'POST' })).status).toBe(405);
    expect((await engine('/sites/abc', { method: 'DELETE' })).status).toBe(405);
    expect((await engine('/reservations')).status).toBe(405);
  });

  test('is never on the public or tailnet hosts', async () => {
    for (const host of [ZONE, IDENTITY, `x.${ZONE}`]) {
      const answer = await engine('/sites', { host });
      expect(answer.status).toBe(404);
      expect(answer.body.code).not.toBe('NOT_ENGINE');
    }
  });

  describe('with no control host', () => {
    const open = withServer({
      engine: { issuer: ENGINE.issuer, audience: AUDIENCE, subject: SUBJECT },
    });

    test('the public host answers 404', async () => {
      expect(await engine('/sites', { host: ZONE }, open)).toMatchObject({
        status: 404,
        body: { code: 'NOT_FOUND' },
      });
    });
  });

  describe('switched off', () => {
    const off = withServer({ controlHost: CONTROL });

    test('every path answers 404', async () => {
      for (const path of ['/sites', '/sites/abc', '/reservations']) {
        expect(await engine(path, {}, off)).toMatchObject({
          status: 404,
          body: { code: 'NOT_FOUND' },
        });
      }
    });
  });
});

describe('the issuer keys', () => {
  test('a good token verifies, and an issuer that is down with no keys is a 503', async () => {
    const up = issue();
    expect(await new EngineKeys(up).verify(await mint(up))).toEqual({
      ok: true,
    });

    const ecUp = issue([EC_SIGNER]);
    expect(
      await new EngineKeys(ecUp).verify(await mint(ecUp, {}, EC_SIGNER)),
    ).toEqual({
      ok: true,
    });
    expect(
      await new EngineKeys(ecUp).verify(
        await mint(ecUp, {}, { ...SIGNER, kid: EC_SIGNER.kid }),
      ),
    ).toMatchObject({ ok: false, code: 'NOT_ENGINE', check: 'alg' });

    const closed = Bun.serve({ port: 0, fetch: () => new Response() });
    const port = closed.port;
    closed.stop(true);
    const unreachable: EngineConfig = {
      issuer: `http://127.0.0.1:${port}/offsite`,
      audience: AUDIENCE,
      subject: SUBJECT,
    };
    const errors = spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(
        await new EngineKeys(unreachable).verify(await mint(unreachable)),
      ).toMatchObject({ ok: false, code: 'ISSUER_UNREACHABLE' });
      const down = issue([SIGNER], { down: true });
      expect(await new EngineKeys(down).verify(await mint(down))).toMatchObject(
        { ok: false, code: 'ISSUER_UNREACHABLE' },
      );
    } finally {
      errors.mockRestore();
    }
  });

  test('an unknown kid reloads the keys once, not once per token', async () => {
    const issuer = issue();
    const keys = new EngineKeys(issuer);
    expect(await keys.verify(await mint(issuer))).toEqual({ ok: true });
    expect(issuer.served.jwks).toBe(1);

    const stranger = await mint(issuer, {}, OTHER);
    expect(await keys.verify(stranger)).toMatchObject({
      ok: false,
      code: 'NOT_ENGINE',
      check: 'kid',
    });
    expect(await keys.verify(stranger)).toMatchObject({ check: 'kid' });
    expect(issuer.served.jwks).toBe(2);
  });

  test('a key published after the load verifies on the reload its kid starts', async () => {
    const issuer = issue([SIGNER]);
    const keys = new EngineKeys(issuer);
    expect(await keys.verify(await mint(issuer))).toEqual({ ok: true });
    issuer.served.keys = [SIGNER.jwk, OTHER.jwk];
    expect(await keys.verify(await mint(issuer, {}, OTHER))).toEqual({
      ok: true,
    });
  });

  test('concurrent first calls share one load', async () => {
    const issuer = issue();
    const keys = new EngineKeys(issuer);
    const token = await mint(issuer);
    const verdicts = await Promise.all(
      Array.from({ length: 8 }, () => keys.verify(token)),
    );
    expect(verdicts).toEqual(Array(8).fill({ ok: true }));
    expect(issuer.served.discovery).toBe(1);
    expect(issuer.served.jwks).toBe(1);
  });

  test('refuses a jwks_uri on another origin and never fetches it', async () => {
    const issuer = issue([SIGNER]);
    issuer.served.jwksUri = `http://localhost:${server.port}${new URL(issuer.issuer).pathname}/openid/v1/jwks`;
    const errors = spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(
        await new EngineKeys(issuer).verify(await mint(issuer)),
      ).toMatchObject({ ok: false, code: 'ISSUER_UNREACHABLE' });
    } finally {
      errors.mockRestore();
    }
    expect(issuer.served.discovery).toBe(1);
    expect(issuer.served.jwks).toBe(0);
  });

  test('a key the issuer retires stops verifying once the set is an hour old', async () => {
    const issuer = issue([SIGNER, OTHER]);
    let now = Date.parse('2026-10-01T00:00:00Z');
    const keys = new EngineKeys(issuer, { now: () => now });
    const retiring = await mint(
      issuer,
      { exp: now / 1000 + 4 * 3600 },
      OTHER,
      now,
    );
    expect(await keys.verify(retiring)).toEqual({ ok: true });

    issuer.served.keys = [SIGNER.jwk];
    now += KEYS_TTL_MS - 1000;
    expect(await keys.verify(retiring)).toEqual({ ok: true });
    now += 2000;
    expect(await keys.verify(retiring)).toMatchObject({
      ok: false,
      code: 'NOT_ENGINE',
      check: 'kid',
    });
  });

  test('an issuer that hangs past the TTL never holds up a key it already has', async () => {
    const issuer = issue();
    let now = Date.parse('2026-10-01T00:00:00Z');
    let hang = false;
    const hung: (() => void)[] = [];
    const keys = new EngineKeys(issuer, {
      now: () => now,
      fetch: (input, init) =>
        hang
          ? new Promise<Response>((_, reject) => {
              hung.push(() => reject(new Error('the issuer hung')));
            })
          : fetch(input, init),
    });
    const token = await mint(
      issuer,
      { exp: now / 1000 + 4 * 3600 },
      SIGNER,
      now,
    );
    expect(await keys.verify(token)).toEqual({ ok: true });

    hang = true;
    const errors = spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      now += KEYS_TTL_MS + 1000;
      let started = performance.now();
      expect(await keys.verify(token)).toEqual({ ok: true });
      expect(performance.now() - started).toBeLessThan(RELOAD_WAIT_MS * 2);
      expect(hung).toHaveLength(1);

      hung.shift()?.();
      await Bun.sleep(0);
      now += FAILED_RELOAD_MS;
      started = performance.now();
      expect(await keys.verify(token)).toEqual({ ok: true });
      expect(performance.now() - started).toBeLessThan(RELOAD_WAIT_MS / 2);
      expect(hung).toHaveLength(1);
      expect(await keys.verify(token)).toEqual({ ok: true });
      expect(hung).toHaveLength(1);
    } finally {
      for (const release of hung) release();
      await Bun.sleep(0);
      errors.mockRestore();
    }
  });

  test('keeps the last set through failed reloads for a day, then is a 503', async () => {
    const issuer = issue();
    let now = Date.parse('2026-10-01T00:00:00Z');
    const keys = new EngineKeys(issuer, { now: () => now });
    const token = await mint(
      issuer,
      { exp: now / 1000 + 48 * 3600 },
      SIGNER,
      now,
    );
    expect(await keys.verify(token)).toEqual({ ok: true });

    issuer.served.down = true;
    const errors = spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      now += KEYS_TTL_MS + 1000;
      expect(await keys.verify(token)).toEqual({ ok: true });
      now = Date.parse('2026-10-01T00:00:00Z') + KEYS_STALE_MS + 1000;
      expect(await keys.verify(token)).toMatchObject({
        ok: false,
        code: 'ISSUER_UNREACHABLE',
      });
    } finally {
      errors.mockRestore();
    }
  });
});

describe('the admin list', () => {
  interface Item {
    readonly name: string;
    readonly owner: string | null;
    readonly serving: number | null;
    readonly deployed: string | null;
  }

  test('lists every site with its owner and last deploy, newest first', async () => {
    const first = await kthx().site('first', OWNER, '2026-08-01T00:00:00.000Z');
    const second = await kthx().site(
      'second',
      'someone@example.test',
      '2026-08-02T00:00:00.000Z',
    );
    const gone = await kthx().site('gone');
    await remove(gone.name, gone.token);
    const wrote = await kthx().fetch(
      ask('/api/db/notes', {
        host: second.host,
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ a: 1 }),
      }),
    );
    expect(wrote.status).toBe(201);

    const listed = await engine('/sites');
    expect(listed.status).toBe(200);
    expect(listed.body).toEqual({
      total: 2,
      items: [
        {
          name: second.name,
          url: `https://${second.name}.${ZONE}`,
          owner: 'someone@example.test',
          serving: 1,
          held: false,
          created: '2026-08-02T00:00:00.000Z',
          deployed: '2026-08-02T00:00:00.000Z',
          provisioned: true,
        },
        {
          name: first.name,
          url: `https://${first.name}.${ZONE}`,
          owner: OWNER,
          serving: 1,
          held: false,
          created: '2026-08-01T00:00:00.000Z',
          deployed: '2026-08-01T00:00:00.000Z',
          provisioned: false,
        },
      ],
      next: null,
    });

    const directory = await kthx().fetch(ask('/api/sites', { host: ZONE }));
    const items = (await directory.json()).items as Record<string, unknown>[];
    expect(items.find((item) => item.name === second.name)?.owner).toBeNull();
    for (const item of items) {
      expect(Object.keys(item).sort()).toEqual([
        'deployed',
        'name',
        'owner',
        'url',
      ]);
    }
  });

  test('walks every site with the cursor and counts them all', async () => {
    const owned = [
      await kthx().site('walk-a', OWNER, '2026-07-01T00:00:00.000Z'),
      await kthx().site('walk-b', OWNER, '2026-07-02T00:00:00.000Z'),
      await kthx().site('walk-c', OWNER, '2026-07-03T00:00:00.000Z'),
    ].map((site) => site.name);
    const seen: string[] = [];
    let after: string | null = null;
    for (let page = 0; page < 5; page += 1) {
      const listed: Awaited<ReturnType<typeof engine>> = await engine(
        after === null ? '/sites?limit=1' : `/sites?limit=1&after=${after}`,
      );
      expect(listed.body.total).toBe(3);
      expect(listed.body.items).toHaveLength(1);
      seen.push(...(listed.body.items as Item[]).map((item) => item.name));
      after = listed.body.next;
      if (after === null) break;
    }
    expect(seen).toEqual([...owned].reverse());
  });

  test('clamps the page size and refuses a cursor that is not a name', async () => {
    const total = MAX_ENGINE_PAGE + 1;
    for (let n = 1; n <= total; n += 1) {
      kthx().gcs.put(kthx().bucket, `clamp-${n}/.kthx`, '{}', {
        metadata: { 'kthx-owner': OWNER },
      });
    }
    const sized = async (limit: string) => {
      const { body } = await engine(`/sites?limit=${limit}`);
      expect(body.total).toBe(total);
      expect(body.next).not.toBeNull();
      return body.items.length;
    };
    expect(await sized('99999')).toBe(MAX_ENGINE_PAGE);
    expect(await sized('nonsense')).toBe(ENGINE_PAGE);
    expect(await sized('')).toBe(ENGINE_PAGE);
    expect(await sized('0')).toBe(1);
    expect(await engine('/sites?after=Not%20A%20Name')).toMatchObject({
      status: 400,
      body: { code: 'INVALID_QUERY' },
    });
  });
});

describe('the site detail', () => {
  test("is what the owner reads, with the engine's own fields", async () => {
    const site = await kthx().site('detail');
    const owned = await kthx().fetch(
      ask(`/api/sites/${site.name}`, { host: CONTROL, token: site.token }),
    );
    expect(owned.status).toBe(200);
    const own = await owned.json();

    const read = await engine(`/sites/${site.name}`);
    expect(read.status).toBe(200);
    expect(read.body).toEqual({
      ...own,
      serving: 1,
      held: false,
      created: own.deployed,
      provisioned: false,
      releases: [],
    });
  });

  test('answers 404 NO_SITE for a name nobody holds, a deleted one included', async () => {
    expect(await engine(`/sites/${kthx().name('nobody')}`)).toMatchObject({
      status: 404,
      body: { code: 'NO_SITE' },
    });
    const gone = await kthx().site('gone');
    await remove(gone.name, gone.token);
    expect(await engine(`/sites/${gone.name}`)).toMatchObject({
      status: 404,
      body: { code: 'NO_SITE' },
    });
  });
});

describe('reservations', () => {
  const APP = '0b6c1f9e-3d1a-4f7e-9a2b-5c8d7e6f1a2b';
  const OTHER_APP = '7f3e2d1c-0b9a-4e8f-8d7c-6b5a4e3d2c1b';

  test('reserve names for one holder, sorted, and again is a no-op', async () => {
    const names = ['zeta', 'acme', 'api-web'];
    expect(await reserve(APP, names)).toEqual({
      status: 200,
      body: { holder: APP, names: ['acme', 'api-web', 'zeta'] },
    });
    expect(await reserve(APP, names)).toEqual({
      status: 200,
      body: { holder: APP, names: ['acme', 'api-web', 'zeta'] },
    });
    expect(await reserved()).toEqual([
      { name: 'acme', holder: APP },
      { name: 'api-web', holder: APP },
      { name: 'zeta', holder: APP },
    ]);
  });

  test('take labels kthx could never claim, since an app may still serve them', async () => {
    const labels = ['www', 'a', 'ab', 'x'.repeat(41), 'y'.repeat(63)];
    expect((await reserve(APP, labels)).status).toBe(200);
    expect(await reserved()).toHaveLength(labels.length);
  });

  test('a site, or another holder, is 409, and a deleted site frees its name', async () => {
    const live = await kthx().site('live');
    const gone = await kthx().site('gone');
    await remove(gone.name, gone.token);
    expect((await reserve(OTHER_APP, ['held'])).status).toBe(200);

    const answer = await reserve(APP, [live.name, 'free', gone.name, 'held']);
    expect(answer.status).toBe(409);
    expect(answer.body).toEqual({
      code: 'TAKEN',
      message: 'that name is taken',
      taken: [
        { name: 'held', by: 'app' },
        { name: live.name, by: 'site' },
      ].sort((a, b) => (a.name < b.name ? -1 : 1)),
    });
    expect(await reserved()).toEqual([{ name: 'held', holder: OTHER_APP }]);
    expect((await reserve(APP, [gone.name])).status).toBe(200);
  });

  test('refuse any other body as malformed', async () => {
    const bad: [unknown, unknown][] = [
      ['', ['acme']],
      ['A-UUID', ['acme']],
      ['h'.repeat(65), ['acme']],
      [APP, []],
      [APP, 'acme'],
      [APP, ['acme', 'acme']],
      [APP, ['Acme']],
      [APP, ['a.b']],
      [APP, ['-acme']],
      [APP, ['z'.repeat(64)]],
      [APP, Array.from({ length: 33 }, (_, n) => `n${n}`)],
    ];
    for (const [holder, names] of bad) {
      expect({ holder, ...(await reserve(holder, names)) }).toMatchObject({
        holder,
        status: 400,
        body: { code: 'MALFORMED_REQUEST' },
      });
    }
    const untyped = await engine('/reservations', {
      method: 'POST',
      body: JSON.stringify({ holder: APP, names: ['acme'] }),
    });
    expect(untyped.status).toBe(400);
    expect(await reserved()).toEqual([]);
  });

  test('release by name or all of a holder, never another holder', async () => {
    await reserve(APP, ['one', 'two', 'three']);
    await reserve(OTHER_APP, ['four']);
    const release = (query: string) =>
      engine(`/reservations?${query}`, { method: 'DELETE' });

    expect(await release(`holder=${APP}&name=two&name=four`)).toEqual({
      status: 200,
      body: { holder: APP, released: ['two'] },
    });
    expect(await release(`holder=${APP}`)).toEqual({
      status: 200,
      body: { holder: APP, released: ['one', 'three'] },
    });
    expect(await release('holder=nobody')).toEqual({
      status: 200,
      body: { holder: 'nobody', released: [] },
    });
    expect(await reserved()).toEqual([{ name: 'four', holder: OTHER_APP }]);
  });

  test('a release with no holder, or a bad one, is 400 and deletes nothing', async () => {
    await reserve(APP, ['kept']);
    for (const query of [
      '',
      'name=kept',
      'holder=',
      'holder=A',
      `holder=${APP}&name=Kept`,
    ]) {
      expect(
        await engine(`/reservations?${query}`, { method: 'DELETE' }),
      ).toMatchObject({ status: 400, body: { code: 'INVALID_QUERY' } });
    }
    expect(await reserved()).toEqual([{ name: 'kept', holder: APP }]);
  });

  test('a reserved name is not free to claim', async () => {
    const name = kthx().name('held');
    expect((await reserve(APP, [name])).status).toBe(200);
    const standing = await kthx().fetch(
      ask(`/api/names/${name}`, { host: CONTROL }),
    );
    expect(await standing.json()).toEqual({
      name,
      available: false,
      why: 'TAKEN',
      yours: null,
    });
  });

  test('a marker written seconds ago blocks a reservation', async () => {
    const site = await kthx().site('fresh');
    expect(await kthx().sites.marker(site.name)).not.toBeNull();
    kthx().gcs.put(kthx().bucket, `${kthx().name('fresh2')}/.kthx`, '{}');
    expect((await reserve(APP, [kthx().name('fresh2')])).status).toBe(409);
  });

  test('outlive the nuke', async () => {
    await kthx().site('nuked');
    expect((await reserve(APP, ['acme'])).status).toBe(200);
    const nuked = await kthx().fetch(
      ask('/api/sites', {
        method: 'DELETE',
        host: IDENTITY,
        headers: { 'tailscale-user-login': OPERATOR },
      }),
      {
        requestIP: () => ({ address: PROXY, port: 1, family: 'IPv4' }),
        timeout: () => undefined,
      } as unknown as Bun.Server<unknown>,
    );
    expect(await nuked.json()).toEqual({ deleted: 1, failed: 0 });
    expect(await reserved()).toEqual([{ name: 'acme', holder: APP }]);
  });
});

describe('the config', () => {
  const env = {
    DATABASE_URL: 'postgres://x',
    KTHX_ME_KEY: 'k'.repeat(32),
    KTHX_PG_KEY: 'p'.repeat(32),
    KTHX_SITES_BUCKET: 'sites',
    KTHX_CONTROL_HOST: 'kthx.lab.test',
    KTHX_ENGINE_ISSUER: 'https://oidc.example.test/offsite',
    KTHX_ENGINE_AUDIENCE: AUDIENCE,
    KTHX_ENGINE_SUBJECT: SUBJECT,
  };

  test('reads the issuer, audience and subject together', () => {
    expect(readConfig(env).engine).toEqual({
      issuer: 'https://oidc.example.test/offsite',
      audience: AUDIENCE,
      subject: SUBJECT,
    });
    expect(readConfig({ ...env, KTHX_ENGINE_ISSUER: '' }).engine).toBeNull();
  });

  test('refuses an issuer without a subject, an audience or a control host', () => {
    for (const unset of [
      'KTHX_ENGINE_SUBJECT',
      'KTHX_ENGINE_AUDIENCE',
      'KTHX_CONTROL_HOST',
    ]) {
      expect(() => readConfig({ ...env, [unset]: undefined })).toThrow(
        ConfigError,
      );
    }
  });

  test('refuses an issuer over plain http anywhere but loopback', () => {
    expect(() =>
      readConfig({ ...env, KTHX_ENGINE_ISSUER: 'http://oidc.example.test/x' }),
    ).toThrow(ConfigError);
    expect(
      readConfig({ ...env, KTHX_ENGINE_ISSUER: 'http://127.0.0.1:9/x' }).engine
        ?.issuer,
    ).toBe('http://127.0.0.1:9/x');
    expect(
      readConfig({
        ...env,
        KTHX_ENGINE_EXTRA_ISSUERS:
          'https://oidc.example.test/folly/, https://oidc.example.test/offsite',
      }).engine,
    ).toEqual({
      issuer: 'https://oidc.example.test/offsite',
      extraIssuers: ['https://oidc.example.test/folly'],
      audience: AUDIENCE,
      subject: SUBJECT,
    });
  });

  test('verifies extra issuers independently without cross-issuer key confusion', async () => {
    const primary = issue([SIGNER]);
    const secondary = issue([EC_SIGNER]);
    const down = issue([SIGNER], { down: true });
    const keys = new EngineKeys({
      issuer: primary.issuer,
      extraIssuers: [secondary.issuer, down.issuer],
      audience: AUDIENCE,
      subject: SUBJECT,
    });
    expect(await keys.verify(await mint(primary))).toEqual({ ok: true });
    expect(await keys.verify(await mint(secondary, {}, EC_SIGNER))).toEqual({
      ok: true,
    });
    expect(
      await keys.verify(await mint(primary, { iss: secondary.issuer }, SIGNER)),
    ).toMatchObject({ ok: false, code: 'NOT_ENGINE', check: 'kid' });
    expect(
      await keys.verify(
        await mint(primary, { iss: 'https://oidc.example.test/unknown' }),
      ),
    ).toMatchObject({ ok: false, code: 'NOT_ENGINE', check: 'iss' });
    const errors = spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(await keys.verify(await mint(down))).toMatchObject({
        ok: false,
        code: 'ISSUER_UNREACHABLE',
      });
    } finally {
      errors.mockRestore();
    }
  });
});
