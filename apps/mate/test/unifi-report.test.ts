import { expect, test } from 'bun:test';
import { follyWifi } from '../src/unifi-report.ts';

const vault = { name: 'Agent Sandbox', id: 'a'.repeat(26) };
const item = 'b'.repeat(26);
const config = {
  connectHost: 'https://connect.invalid',
  connectSecret: 'unused',
};
const controller = 'https://unifi.fml.pulsifer.ca';
const first = '/v1/vaults';
const lookup = `${first}/${vault.id}/items/${item}`;
const api = '/proxy/network/api/s/default/';
const signIn = '/api/auth/login';
const signOut = '/api/auth/logout';
const login = {
  id: item,
  vault,
  category: 'LOGIN',
  urls: [{ href: `${controller}/` }],
  fields: [
    { purpose: 'USERNAME', value: 'fixture-user' },
    { purpose: 'PASSWORD', value: 'fixture-password' },
  ],
};
const signal = new AbortController().signal;
const allowed = async () => true;
function mock(overrides: Record<string, unknown> = {}) {
  const calls: {
    url: string;
    init: RequestInit & { tls: { rejectUnauthorized: true } };
  }[] = [];
  let reads = 0;
  const data: Record<string, unknown> = {
    [first]: [vault],
    [lookup]: login,
    [`${api}stat/sysinfo`]: [{ version: '11', ubnt_device_type: 'UDMPRO' }],
    [`${api}stat/health`]: [{ subsystem: 'wlan', status: 'ok' }],
    [`${api}stat/device`]: [
      {
        mac: 'fixture-ap',
        name: 'Garage',
        radio_table_stats: [
          {
            channel: 6,
            cu_total: 29,
            tx_retries: 48,
            device_key: 'fixture-key',
          },
        ],
        uplink: { type: 'wire', mac: 'fixture-mac' },
      },
    ],
    [`${api}rest/wlanconf`]: [
      {
        name: 'Home',
        x_passphrase: 'fixture-psk',
        security: 'wpapsk',
        enabled: true,
      },
    ],
    [`${api}stat/sta`]: [
      {
        mac: 'fixture-client',
        hostname: 'fixture-name',
        ap_mac: 'fixture-ap',
        signal: -80,
      },
      { ap_mac: 'fixture-ap', signal: -50 },
      { ap_mac: 'fixture-ap', is_wired: true, signal: -85 },
    ],
    ...overrides,
  };
  const run = follyWifi(
    config,
    async () => {
      reads++;
      return 'fixture-connect';
    },
    async (url, init) => {
      calls.push({ url, init });
      const path = new URL(url).pathname;
      const response = data[path];
      if (response instanceof Error) throw response;
      if (response instanceof Response) return response;
      if (path === signIn)
        return new Response(null, {
          headers: {
            'set-cookie': 'TOKEN=fixture-cookie; Secure; HttpOnly',
            'x-csrf-token': 'fixture-csrf',
          },
        });
      if (path === signOut) return new Response(null);
      return Response.json(
        path.startsWith(api)
          ? { meta: { rc: 'ok' }, data: response }
          : response,
      );
    },
  );
  return { run, calls, reads: () => reads };
}

test('one metadata check, one exact login, fixed Folly reads and logout, no client or credential material', async () => {
  const { run, calls, reads } = mock();
  const result = await run(item, allowed, signal);
  expect(reads()).toBe(1);
  expect(calls.map((c) => c.url)).toEqual([
    config.connectHost + first,
    config.connectHost + lookup,
    controller + signIn,
    ...[
      'stat/sysinfo',
      'stat/health',
      'stat/device',
      'rest/wlanconf',
      'stat/sta',
    ].map((p) => controller + api + p),
    controller + signOut,
  ]);
  for (const { url, init } of calls) {
    const headers = new Headers(init.headers);
    expect(init.redirect).toBe('error');
    expect(init.tls.rejectUnauthorized).toBe(true);
    expect(headers.has('Authorization')).toBe(
      url.startsWith(config.connectHost),
    );
    expect(headers.has('Cookie')).toBe(
      url.startsWith(controller) && url !== controller + signIn,
    );
    expect(!!init.body).toBe(url === controller + signIn);
    expect(init.method ?? 'GET').toBe(
      url.endsWith(signIn) || url.endsWith(signOut) ? 'POST' : 'GET',
    );
  }
  expect(JSON.stringify(result)).not.toContain('fixture-');
  expect(result).toMatchObject({
    controller: { model: 'UDMPRO' },
    activeClients: 3,
    devices: [
      {
        name: 'Garage',
        sampledSignals: 2,
        belowMinus75Dbm: 1,
        radios: [{ channel: 6, utilization: 29, retries: 48 }],
      },
    ],
  });
});

test('invalid item and expired turn cannot read even the binding', async () => {
  const { run, reads, calls } = mock();
  for (const id of ['..', '', `${item}/x`, 'name'])
    await expect(run(id, allowed, signal)).rejects.toThrow();
  await expect(run(item, async () => false, signal)).rejects.toThrow();
  await expect(run(item, allowed, AbortSignal.abort())).rejects.toThrow();
  expect(reads()).toBe(0);
  expect(calls).toHaveLength(0);
});

test('a broad, mismatched or inaccessible vault never reaches an item', async () => {
  for (const v of [
    [],
    [{ ...vault, name: 'other' }],
    [vault, { ...vault, name: 'other' }],
    [{ ...vault, id: '..' }],
    new Response('fixture-error', { status: 403 }),
  ]) {
    const { run, calls } = mock({ [first]: v });
    await expect(run(item, allowed, signal)).rejects.toThrow(
      'Agent Sandbox vault scope failed',
    );
    expect(calls).toHaveLength(1);
  }
});

test('unrelated login, redirects and membership loss never send a password', async () => {
  for (const i of [
    { ...login, id: vault.id },
    { ...login, vault: { id: item } },
    { ...login, category: 'OTHER' },
    { ...login, fields: [] },
    { ...login, urls: [{ href: `${controller}.example` }] },
    Response.redirect('https://other.invalid'),
  ]) {
    const { run, calls } = mock({ [lookup]: i });
    await expect(run(item, allowed, signal)).rejects.toThrow(
      'Agent Sandbox login item failed',
    );
    expect(calls).toHaveLength(2);
  }
  const { run, calls } = mock();
  await expect(
    run(item, async () => calls.length < 2, signal),
  ).rejects.toThrow();
  expect(calls).toHaveLength(2);
});

test('a partial login or a revoked lease triggers logout without a Network read', async () => {
  for (const partial of [true, false]) {
    const { run, calls } = mock(
      partial
        ? {
            [signIn]: new Response(null, {
              headers: {
                'set-cookie': 'TOKEN=fixture-cookie; Secure; HttpOnly',
              },
            }),
          }
        : {},
    );
    await expect(
      run(item, async () => partial || calls.length < 3, signal),
    ).rejects.toThrow(/^Folly HTTPS login failed$/);
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual([
      first,
      lookup,
      signIn,
      signOut,
    ]);
    expect(new Headers(calls.at(-1)?.init.headers).has('Cookie')).toBe(true);
  }
});

test('failed logins and controller errors never forward a response, retry or leak tokens', async () => {
  for (const auth of [
    new Response('fixture-error', { status: 401 }),
    new Error('fixture-cookie'),
    new Response(null),
  ]) {
    const { run, calls } = mock({ [signIn]: auth });
    await expect(run(item, allowed, signal)).rejects.toThrow(
      /^Folly HTTPS login failed$/,
    );
    expect(calls).toHaveLength(3);
  }
  const { run, calls } = mock({
    [`${api}stat/device`]: Response.json({
      meta: { rc: 'error', msg: 'fixture-secret' },
    }),
  });
  await expect(run(item, allowed, signal)).rejects.toThrow(
    /^Folly Network read failed$/,
  );
  expect(calls.at(-1)?.url).toBe(controller + signOut);
});
