import { describe, expect, test } from 'bun:test';
import { callerOf } from '../../server/caller.ts';
import { type Config, readConfig } from '../../server/env.ts';
import { idToken } from '../harness/identity.ts';
import { ask, withServer, ZONE } from '../harness/server.ts';

const CONTROL = 'crew.kthx-private.test';
const PROXY = '10.42.0.7';

const kthx = withServer({
  controlHost: CONTROL,
});

const DAD = 'dad@example.test';
const MOM = 'mom@example.test';

function peer(address: string): Bun.Server<unknown> {
  return {
    requestIP: () => ({ address, port: 1, family: 'IPv4' }),
    timeout: () => undefined,
  } as unknown as Bun.Server<unknown>;
}

async function json(response: Response) {
  return { status: response.status, body: await response.json() };
}

async function onControl(
  path: string,
  login: string | null,
  init: Parameters<typeof ask>[1] = {},
) {
  const token =
    init.token !== undefined
      ? init.token
      : login === null
        ? undefined
        : await idToken(login);
  return kthx().fetch(
    ask(path, {
      host: CONTROL,
      ...init,
      token,
    }),
    peer(PROXY),
  );
}

async function claimAs(login: string, label: string) {
  return kthx().site(label, login);
}

describe('the two-door model', () => {
  test('ignores tailscale-user-login on every host', async () => {
    for (const host of [ZONE, CONTROL]) {
      const response = await kthx().fetch(
        ask('/api/whoami', {
          host,
          headers: { 'tailscale-user-login': DAD },
        }),
        peer(PROXY),
      );
      expect(response.status).toBe(401);
    }
  });

  test('returns 404 on the control host when cf-connecting-ip is present', async () => {
    const response = await onControl('/api/whoami', DAD, {
      method: 'GET',
      headers: { 'cf-connecting-ip': '203.0.113.9' },
    });
    expect(response.status).toBe(404);
  });

  test('authenticates verified ID tokens (RS256 and ES384) on the control host', async () => {
    const response = await kthx().fetch(
      ask('/api/whoami', { host: CONTROL, token: await idToken(MOM) }),
      peer(PROXY),
    );
    expect(await json(response)).toEqual({ status: 200, body: { login: MOM } });

    const ecResponse = await kthx().fetch(
      ask('/api/whoami', {
        host: CONTROL,
        token: await idToken(MOM, { alg: 'ES384' }),
      }),
      peer(PROXY),
    );
    expect(await json(ecResponse)).toEqual({
      status: 200,
      body: { login: MOM },
    });
  });
});

describe('a site', () => {
  test("is opened by its owner's verified ID token, and nothing else", async () => {
    const dads = await claimAs(DAD, 'dads');
    expect(
      (await json(await onControl(`/api/sites/${dads.name}`, DAD))).body,
    ).toMatchObject({ name: dads.name, owner: DAD });

    const byToken = await kthx().fetch(
      ask(`/api/sites/${dads.name}`, { host: CONTROL, token: dads.token }),
      peer(PROXY),
    );
    expect(byToken.status).toBe(200);

    const moms = await claimAs(MOM, 'moms');
    expect((await onControl(`/api/sites/${moms.name}`, MOM)).status).toBe(200);
    expect((await onControl(`/api/sites/${dads.name}`, MOM)).status).toBe(403);
    expect((await onControl(`/api/sites/${dads.name}`, null)).status).toBe(401);
  });

  test('refuses a delete posted from another origin', async () => {
    const dads = await claimAs(DAD, 'crossed');
    const refused = await onControl(`/api/sites/${dads.name}`, DAD, {
      method: 'DELETE',
      headers: { origin: 'https://evil.test' },
    });
    expect(refused.status).toBe(403);
    expect((await refused.json()).code).toBe('FORBIDDEN');

    const allowed = await onControl(`/api/sites/${dads.name}`, DAD, {
      method: 'DELETE',
      headers: { origin: `https://${CONTROL}` },
    });
    expect(allowed.status).toBe(204);
  });
});

describe('your websites', () => {
  test('lists the caller’s own sites and names no one else’s owner', async () => {
    const dads = await claimAs(DAD, 'mine-a');
    const moms = await claimAs(MOM, 'mine-b');

    const listed = await json(await onControl('/api/sites?owner=me', DAD));
    expect(listed.status).toBe(200);
    const names = listed.body.items.map((item: { name: string }) => item.name);
    expect(names).toContain(dads.name);
    expect(names).not.toContain(moms.name);

    const all = await json(await onControl('/api/sites', DAD));
    const seen = all.body.items as { name: string; owner: string | null }[];
    expect(seen.find((item) => item.name === dads.name)?.owner).toBe(DAD);
    expect(seen.find((item) => item.name === moms.name)?.owner).toBeNull();
  });

  test('needs a login, and takes no other owner', async () => {
    expect((await onControl('/api/sites?owner=me', null)).status).toBe(401);
    const other = await json(
      await onControl(`/api/sites?owner=${encodeURIComponent(MOM)}`, DAD),
    );
    expect(other).toMatchObject({
      status: 400,
      body: { code: 'INVALID_QUERY' },
    });
  });
});

describe('GET /api/names/:name', () => {
  const probe = async (name: string) =>
    json(await kthx().fetch(ask(`/api/names/${name}`)));

  test('answers whether a name can be claimed, and a delete frees it', async () => {
    const free = kthx().name('unclaimed');
    expect((await probe(free)).body).toEqual({
      name: free,
      available: true,
      why: null,
      yours: null,
    });

    const taken = await claimAs(DAD, 'probed');
    expect((await probe(taken.name)).body).toEqual({
      name: taken.name,
      available: false,
      why: 'TAKEN',
      yours: null,
    });

    const removed = await onControl(`/api/sites/${taken.name}`, DAD, {
      method: 'DELETE',
    });
    expect(removed.status).toBe(204);
    expect((await probe(taken.name)).body).toMatchObject({
      available: true,
      why: null,
    });
  });

  test('tells a person their own address apart from somebody else’s', async () => {
    const mine = await claimAs(DAD, 'mine-live');
    const asDad = async (name: string) =>
      json(await onControl(`/api/names/${name}`, DAD));
    expect((await asDad(mine.name)).body).toEqual({
      name: mine.name,
      available: false,
      why: 'TAKEN',
      yours: 'live',
    });

    const hers = await claimAs(MOM, 'hers');
    expect((await asDad(hers.name)).body).toMatchObject({
      available: false,
      why: 'TAKEN',
      yours: null,
    });
    expect(
      (await json(await kthx().fetch(ask(`/api/names/${mine.name}`)))).body,
    ).toMatchObject({ why: 'TAKEN', yours: null });
  });

  test('refuses a name the rules refuse, without reading the bucket', async () => {
    const before = kthx().gcs.calls.length;
    expect((await probe('admin')).body).toMatchObject({ why: 'RESERVED' });
    expect((await probe('no')).body).toMatchObject({ why: 'INVALID_NAME' });
    expect((await probe('Not-A-Name!')).body).toMatchObject({
      why: 'INVALID_NAME',
    });
    expect((await probe('')).status).toBe(404);
    expect(kthx().gcs.calls.length).toBe(before);
  });
});

describe('the caller', () => {
  const config = (over: Partial<Config> = {}): Config => ({
    ...kthx().config,
    ...over,
  });

  function resolve(
    host: string,
    headers: Record<string, string>,
    from: string | undefined,
    over: Partial<Config> = {},
  ) {
    const request = new Request(`http://${host}/`, { headers });
    return callerOf(
      request,
      from === undefined ? undefined : peer(from),
      config(over),
      host,
    );
  }

  test('resolves control only on controlHost and never trusts tailscale headers', () => {
    expect(
      resolve(CONTROL, { 'tailscale-user-login': DAD }, PROXY),
    ).toMatchObject({
      door: 'control',
      login: null,
      bucket: PROXY,
    });
    expect(resolve(ZONE, { 'tailscale-user-login': DAD }, PROXY)).toMatchObject(
      {
        door: 'public',
        login: null,
        bucket: PROXY,
      },
    );
  });
});

describe('the config', () => {
  const env = {
    DATABASE_URL: 'postgres://x',
    KTHX_ME_KEY: 'k'.repeat(32),
    KTHX_PG_KEY: 'p'.repeat(32),
    KTHX_SITES_BUCKET: 'sites',
  };

  test('accepts a reserved single-label KTHX_CONTROL_HOST inside the zone', () => {
    const read = readConfig({ ...env, KTHX_CONTROL_HOST: 'crew.kthx.dev' });
    expect(read.controlHost).toBe('crew.kthx.dev');
  });

  test('rejects the apex or unreserved subdomains inside the zone', () => {
    for (const host of ['kthx.dev', 'ops.kthx.dev', 'a.crew.kthx.dev']) {
      expect(() => readConfig({ ...env, KTHX_CONTROL_HOST: host })).toThrow(
        'reserved subdomain',
      );
    }
  });
});
