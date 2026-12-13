import { expect, test } from 'bun:test';
import { parsePeople } from '../src/people.ts';
import { WebApi, type WebApiDeps } from '../src/web-api.ts';
import { consoleSockets } from '../src/web-rex.ts';

function fixture() {
  const people = parsePeople({
    people: ['jo', 'second', 'member'].map((id) => ({
      id,
      name: id,
      logins: [`${id}@example.test`],
      profile: 'operator',
      superAdmin: id !== 'member',
      voiceId: null,
      dailyTurns: 1,
    })),
  });
  const api = new WebApi({
    people,
    admin: { canManageAgents: () => true },
    proxyAuth: { verify: async (token: string | null) => token === 'valid' },
  } as unknown as WebApiDeps);
  return Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (r, server) => api.rex(r, server),
    websocket: consoleSockets({ maxPayloadLength: 65536, message() {} }),
  });
}

const headers = { 'x-mate-person': 'jo', 'x-mate-proxy-auth': 'Bearer valid' };

test('Rex requires a verified proxy, super admin, and same-origin browser or native host', async () => {
  const server = fixture();
  try {
    const origin = server.url.origin;
    const status = async (extra: Record<string, string>) =>
      (await fetch(server.url, { headers: { ...headers, ...extra } })).status;
    expect(await status({ origin, 'x-mate-proxy-auth': 'invalid' })).toBe(403);
    expect(await status({ origin, 'x-mate-person': 'member' })).toBe(403);
    expect(await status({ origin: 'https://foreign.example' })).toBe(403);
    expect(await status({})).toBe(403);
    expect(await status({ origin, 'x-kthx-rex': 'host' })).toBe(403);
    expect(await status({ origin })).toBe(426);
    expect(await status({ 'x-kthx-rex': 'host' })).toBe(426);
  } finally {
    await server.stop(true);
  }
});

test('relay never shares terminals across users or tabs and detaches on disconnect', async () => {
  const server = fixture();
  const connect = (host = false, person = 'jo') => {
    const ws = new WebSocket(server.url.href.replace('http:', 'ws:'), {
      headers: {
        ...headers,
        'x-mate-person': person,
        ...(host ? { 'x-kthx-rex': 'host' } : { origin: server.url.origin }),
      },
    } as never);
    const opened = new Promise<void>((resolve) => {
      ws.onopen = () => resolve();
    });
    const closed = new Promise<number>((resolve) => {
      ws.onclose = (e) => resolve(e.code);
    });
    const next = () =>
      new Promise<string>((resolve) => {
        ws.onmessage = (e) => resolve(e.data);
      });
    return { ws, opened, closed, next };
  };
  try {
    const host = connect(true);
    await host.opened;
    expect(await connect(false, 'second').closed).toBe(4404);
    expect(await connect(true).closed).toBe(4409);
    const browser = connect();
    expect(await browser.next()).toBe('{"type":"ready"}');
    expect(await connect().closed).toBe(4409);
    browser.ws.send('input');
    expect(await host.next()).toBe('input');
    host.ws.send('output');
    expect(await browser.next()).toBe('output');
    browser.ws.close();
    expect(await host.next()).toBe('{"type":"detach"}');
    const again = connect();
    await again.next();
    host.ws.close();
    expect(await again.closed).toBe(4404);
  } finally {
    await server.stop(true);
  }
});
