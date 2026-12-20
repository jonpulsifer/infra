import { expect, test } from 'bun:test';
import { unifiReader } from '../src/unifi-read';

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
        headers: { 'X-API-Key': 'fixture' },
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
