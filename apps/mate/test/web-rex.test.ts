import { expect, test } from 'bun:test';
import { REX_PROTOCOL } from '@repo/rex-client';
import { DEFAULT_SUPER_ADMIN_LOGINS } from '../src/limits.ts';
import { parsePeople } from '../src/people.ts';
import { grantRex } from '../src/rex-tool.ts';
import { WebApi, type WebApiDeps } from '../src/web-api.ts';
import { consoleSockets } from '../src/web-rex.ts';

const host = 'rex.example.ts.net';
const headers = { 'x-mate-person': 'jo', 'x-mate-proxy-auth': 'Bearer valid' };
function fixture(dial?: (host: string) => WebSocket, allowed = () => true) {
  const people = parsePeople({
    people: ['jo', 'second', 'member'].map((id) => ({
      id,
      name: id,
      logins:
        id === 'jo' ? [...DEFAULT_SUPER_ADMIN_LOGINS] : [`${id}@example.test`],
      profile: 'operator',
      superAdmin: id !== 'member',
      voiceId: null,
      dailyTurns: 1,
    })),
  });
  const api = new WebApi({
    people,
    rexHost: host,
    admin: { canManageAgents: allowed },
    proxyAuth: { verify: async (token: string | null) => token === 'valid' },
  } as unknown as WebApiDeps);
  return Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (r, server) => api.rex(r, server),
    websocket: consoleSockets({ maxPayloadLength: 65536, message() {} }, dial),
  });
}

test('Rex requires a verified owner on the same console origin and refuses the old bridge', async () => {
  const server = fixture();
  try {
    const origin = server.url.origin;
    const status = async (extra: Record<string, string>) =>
      (await fetch(server.url, { headers: { ...headers, ...extra } })).status;
    expect(await status({ origin, 'x-mate-proxy-auth': 'invalid' })).toBe(403);
    expect(await status({ origin, 'x-mate-person': 'member' })).toBe(403);
    expect(await status({ origin, 'x-mate-person': 'second' })).toBe(403);
    expect(await status({ origin: 'https://foreign.example' })).toBe(403);
    expect(await status({})).toBe(403);
    expect(await status({ origin, 'x-kthx-rex': 'host' })).toBe(403);
    expect(await status({ origin })).toBe(426);
    expect(await status({ 'x-kthx-rex': 'host' })).toBe(403);
  } finally {
    await server.stop(true);
  }
});

test('each tab gets an isolated, fixed destination connection and loses it on revocation', async () => {
  let allowed = true;
  let count = 0;
  const hosts: string[] = [];
  const upstream = Bun.serve<{ id: number }>({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req, s) {
      if (
        !s.upgrade(req, {
          data: { id: ++count },
          headers: { 'sec-websocket-protocol': REX_PROTOCOL },
        })
      )
        return new Response('No upgrade');
    },
    websocket: {
      message(ws: Bun.ServerWebSocket<{ id: number }>, data) {
        ws.send(`${ws.data.id}:${data}`);
      },
    },
  });
  const server = fixture(
    (h) => {
      hosts.push(h);
      return new WebSocket(
        upstream.url.href.replace('http:', 'ws:'),
        REX_PROTOCOL,
      );
    },
    () => allowed,
  );
  const tab = async () => {
    const ws = new WebSocket(
      `${server.url.href.replace('http:', 'ws:')}?host=other`,
      {
        protocols: [REX_PROTOCOL],
        headers: { ...headers, origin: server.url.origin },
      } as never,
    );
    const closed = new Promise<number>((r) => {
      ws.onclose = (e) => r(e.code);
    });
    const reply = await new Promise<string>((resolve, reject) => {
      ws.onopen = () => ws.send('hello');
      ws.onmessage = (e) => resolve(e.data);
      ws.onerror = reject;
    });
    return { ws, reply, closed };
  };
  try {
    const first = await tab();
    const second = await tab();
    expect(first.reply).toBe('1:hello');
    expect(second.reply).toBe('2:hello');
    expect(hosts).toEqual([host, host]);
    first.ws.close();
    await first.closed;
    allowed = false;
    second.ws.send('input');
    expect(await second.closed).toBe(1008);
  } finally {
    await server.stop(true);
    await upstream.stop(true);
  }
});

test('web approval binds one exact /rex line and cannot be replayed, inferred or used after revocation', async () => {
  const signal = new AbortController().signal;
  let authorized = true;
  let calls = 0;
  const grant = (text: string) =>
    grantRex(
      text,
      host,
      () => authorized,
      () => {
        calls++;
        throw Error('offline');
      },
    );
  for (const text of [
    'ls',
    'mention /rex ls',
    '/rex  ',
    '/rex echo ok\nls',
    '[jo]: /rex ls',
  ])
    expect(grant(text)).toBeUndefined();
  const once = grant('/rex pwd');
  expect(once).toBeDefined();
  await expect(once!(signal)).rejects.toThrow('offline');
  await expect(once!(signal)).rejects.toThrow('expired');
  const revoked = grant('/rex pwd');
  authorized = false;
  await expect(revoked!(signal)).rejects.toThrow('expired');
  expect(grant('/rex pwd')).toBeUndefined();
  expect(calls).toBe(1);
});
