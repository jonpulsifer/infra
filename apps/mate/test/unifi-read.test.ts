import { expect, test } from 'bun:test';
import { UNIFI_TOOL, unifiReader, unifiTool } from '../src/unifi-read';

const config = {
  origin: 'https://controller.invalid',
  siteId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
  readOnlyKey: 'fixture',
};

test('only reads the configured site and returns the total, not inventory', async () => {
  const calls: unknown[] = [];
  const reader = unifiReader(config, async (url, init) => {
    calls.push([url, init]);
    return Response.json({ totalCount: 7, data: [{ name: 'private' }] });
  });
  expect(await reader.deviceCount()).toBe(7);
  expect(calls).toEqual([
    [
      `${config.origin}/proxy/network/integration/v1/sites/${config.siteId}/devices?limit=1`,
      {
        method: 'GET',
        redirect: 'error',
        tls: { rejectUnauthorized: true },
        headers: { 'X-API-Key': 'fixture', Accept: 'application/json' },
        signal: expect.any(AbortSignal),
      },
    ],
  ]);
});

test('rejects insecure or path-bearing configuration before transport', () => {
  for (const change of [
    { origin: 'http://controller.invalid' },
    { origin: `${config.origin}/other` },
    { origin: 'https://user@controller.invalid' },
    { siteId: '../clients' },
    { readOnlyKey: '' },
  ]) {
    expect(() =>
      unifiReader({ ...config, ...change }, async () => Response.error()),
    ).toThrow('Invalid UniFi configuration');
  }
});

test('fails closed without leaking provider errors', async () => {
  for (const fake of [
    async () => {
      throw new Error('private');
    },
    async () => Response.json({ totalCount: 1 }, { status: 403 }),
    async () => Response.redirect(config.origin),
    async () => Response.json({ totalCount: -1 }),
    async () => new Response('private'),
  ]) {
    await expect(unifiReader(config, fake).deviceCount()).rejects.toThrow(
      /^UniFi device count unavailable$/,
    );
  }
});

test('inspect and unifiTool support summary, devices, clients with search, wlans, and events', async () => {
  const devices = [
    {
      name: 'living-ap',
      model: 'U6-Pro',
      state: 'ONLINE',
      ipAddress: '10.0.0.10',
    },
    {
      name: 'garage-sw',
      model: 'USW-Flex',
      state: 'OFFLINE',
      ipAddress: '10.0.0.11',
    },
  ];
  const clients = [
    { name: 'Pixel', type: 'WIRELESS', ipAddress: '10.0.1.20', rssi: -55 },
    { name: 'NAS', type: 'WIRED', ipAddress: '10.0.1.30' },
  ];
  const wlans = [{ name: 'Pulsifer-5G', enabled: true }];
  const events = [{ key: 'EVT_AP_Connected', msg: 'living-ap connected' }];

  const reader = unifiReader(config, async (url) => {
    if (url.includes('/devices?')) {
      return Response.json({ totalCount: devices.length, data: devices });
    }
    if (url.includes('/clients?')) {
      return Response.json({ totalCount: clients.length, data: clients });
    }
    if (url.includes('/wifi/broadcasts?')) {
      return Response.json({ totalCount: wlans.length, data: wlans });
    }
    if (url.includes('/events?')) {
      return Response.json({ totalCount: events.length, data: events });
    }
    return new Response(null, { status: 404 });
  });

  expect(await reader.inspect({ action: 'summary' })).toEqual({
    deviceCount: 2,
    offlineDevices: [
      {
        name: 'garage-sw',
        model: 'USW-Flex',
        state: 'OFFLINE',
        ipAddress: '10.0.0.11',
      },
    ],
    clientCount: 2,
    wirelessClientCount: 1,
    wiredClientCount: 1,
  });
  expect(await reader.inspect({ action: 'devices' })).toEqual({
    count: 2,
    devices,
  });
  expect(await reader.inspect({ action: 'clients', search: 'pixel' })).toEqual({
    count: 1,
    clients: [clients[0]!],
  });
  expect(await reader.inspect({ action: 'wlans' })).toEqual({
    count: 1,
    wlans,
  });
  expect(await reader.inspect({ action: 'events', limit: 10 })).toEqual({
    count: 1,
    events,
  });

  const tool = unifiTool(reader);
  expect(tool.name).toBe(UNIFI_TOOL);
  const ok = await tool.execute(
    { action: 'clients', search: 'NAS' },
    {} as never,
    {} as never,
  );
  expect(ok.isError).not.toBe(true);
  const first = ok.output?.[0];
  expect(first?.type === 'text' ? JSON.parse(first.text) : null).toEqual({
    count: 1,
    clients: [clients[1]],
  });
  const bad = await tool.execute(
    { action: 'invalid' },
    {} as never,
    {} as never,
  );
  expect(bad.isError).toBe(true);
});
