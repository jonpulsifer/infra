import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Principal } from '../../src/commands/types.ts';
import {
  type ConsoleSocketData,
  createConsoleProxy,
  proxyWebSocketHandlers,
} from '../../src/web/console-proxy.ts';
import { scopeToHost } from '../../src/web/host-scope.ts';
import { mountConsoleRoutes } from '../../src/web/serve.ts';
import { STATUS_PATH } from '../../src/web/status-route.ts';

const CONTROL = 'crew.example.test';
const VIEW_UUID = '11111111-2222-4333-8444-555555555555';
const RADIO_PREFIX = '/api/mate/radio-folly/';
const HASH = 'a'.repeat(64);

const servers: Bun.Server<unknown>[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const s of servers.splice(0)) s.stop(true);
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

async function writeTokenFile(value: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'proxy-tok-'));
  dirs.push(dir);
  const path = join(dir, 'token');
  await writeFile(path, `${value}\n`);
  return path;
}

function startMateStub() {
  const seen: {
    url: string;
    method: string;
    headers: Record<string, string>;
  }[] = [];
  const server = Bun.serve<{ protocol?: string }>({
    port: 0,
    fetch(req, srv) {
      const url = new URL(req.url);
      const headers: Record<string, string> = {};
      req.headers.forEach((v, k) => {
        headers[k] = v;
      });
      seen.push({
        url: url.pathname + url.search,
        method: req.method,
        headers,
      });

      if (url.pathname === `/api/internal/impersonations/${VIEW_UUID}`) {
        return Response.json({
          id: 'alice',
          name: 'Alice',
          login: 'alice@example.test',
          expiresAt: Date.now() + 60_000,
        });
      }
      if (
        url.pathname === '/talk/device' &&
        req.headers.get('upgrade') === 'websocket'
      ) {
        const protocol = req.headers.get('sec-websocket-protocol') ?? undefined;
        srv.upgrade(req, {
          headers: protocol
            ? { 'sec-websocket-protocol': protocol }
            : undefined,
          data: { protocol },
        });
        return undefined as unknown as Response;
      }
      if (url.pathname === '/api/events') {
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('data: hello\n\n'));
            controller.close();
          },
        });
        return new Response(stream, {
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      return Response.json({ ok: true, path: url.pathname, headers });
    },
    websocket: {
      message(ws, message) {
        if (typeof message === 'string') {
          ws.send(`echo:${message}`);
        } else {
          ws.send(Uint8Array.from(message));
        }
      },
    },
  });
  servers.push(server);
  return { server, seen };
}

function startKthxStub() {
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      const headers: Record<string, string> = {};
      req.headers.forEach((v, k) => {
        headers[k] = v;
      });
      return Response.json({
        ok: true,
        path: url.pathname + url.search,
        headers,
      });
    },
  });
  servers.push(server);
  return server;
}

describe('in-process console proxy', () => {
  test('enforces auth, strips spoofed headers, injects identity, and blocks cf-connecting-ip / cross-origin', async () => {
    const mate = startMateStub();
    const kthx = startKthxStub();
    const mateTokenPath = await writeTokenFile('mate-sa-jwt');
    const kthxTokenPath = await writeTokenFile('kthx-sa-jwt');
    let currentPrincipal: Principal | null = {
      id: 'user-1',
      displayName: 'Owner',
      kind: 'human',
      role: 'admin',
      installationOwner: true,
      personId: 'owner',
      personLogin: 'owner@example.test',
    };

    const handler = createConsoleProxy({
      controlPlane: CONTROL,
      mateUpstream: mate.server.url.origin,
      mateTokenPath,
      kthxUpstream: kthx.url.origin,
      kthxTokenPath,
      radioFeedPath: RADIO_PREFIX,
      authenticate: async () =>
        currentPrincipal
          ? { kind: 'authenticated', principal: currentPrincipal }
          : { kind: 'anonymous' },
      dispatchInternal: async (_req, principal) =>
        Response.json({ impersonated: principal.personId }),
    });

    const proxy = Bun.serve<ConsoleSocketData>({
      port: 0,
      fetch: (req, srv) => handler(req, srv),
      websocket: proxyWebSocketHandlers,
    });
    servers.push(proxy);

    const proxied = await fetch(new URL('/api/mate/me', proxy.url), {
      headers: {
        host: CONTROL,
        'cf-connecting-ip': '203.0.113.10',
      },
    });
    expect(proxied.status).toBe(404);

    const crossOrigin = await fetch(new URL('/api/mate/threads', proxy.url), {
      method: 'POST',
      headers: {
        host: CONTROL,
        origin: 'https://evil.example.test',
      },
    });
    expect(crossOrigin.status).toBe(403);

    const ok = await fetch(new URL('/api/mate/me', proxy.url), {
      headers: {
        host: CONTROL,
        'tailscale-user-login': 'spoof@example.test',
        'x-mate-login': 'spoof@example.test',
        'x-mate-proxy-auth': 'Bearer spoof',
        'x-kthx-role': 'member',
      },
    });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as {
      path: string;
      headers: Record<string, string>;
    };
    expect(body.path).toBe('/api/me');
    expect(body.headers['x-mate-proxy-auth']).toBe('Bearer mate-sa-jwt');
    expect(body.headers['x-mate-person']).toBe('owner');
    expect(body.headers['x-mate-login']).toBe('owner@example.test');
    expect(body.headers['tailscale-user-login']).toBeUndefined();
    expect(body.headers['x-kthx-role']).toBeUndefined();

    const sse = await fetch(new URL('/api/mate/events', proxy.url), {
      headers: { host: CONTROL },
    });
    expect(sse.status).toBe(200);
    expect(await sse.text()).toContain('data: hello');

    const blockedInternal = await fetch(
      new URL('/api/mate/internal/people', proxy.url),
      { headers: { host: CONTROL } },
    );
    expect(blockedInternal.status).toBe(404);

    const sites = await fetch(new URL('/api/kthx-sites/demo', proxy.url), {
      headers: { host: CONTROL, 'x-kthx-role': 'member' },
    });
    expect(sites.status).toBe(200);
    const sitesBody = (await sites.json()) as {
      path: string;
      headers: Record<string, string>;
    };
    expect(sitesBody.path).toBe('/api/internal/sites/demo');
    expect(sitesBody.headers['x-kthx-proxy-auth']).toBe('Bearer kthx-sa-jwt');
    expect(sitesBody.headers['x-kthx-person-id']).toBe('owner');
    expect(sitesBody.headers['x-kthx-role']).toBe('admin');

    const cli = await fetch(new URL('/cli/install.sh', proxy.url), {
      headers: { host: CONTROL },
    });
    expect(cli.status).toBe(200);
    expect(((await cli.json()) as { path: string }).path).toBe(
      '/cli/install.sh',
    );

    const memberViewMate = await fetch(
      new URL(`/member-view/${VIEW_UUID}/api/mate/me`, proxy.url),
      { headers: { host: CONTROL } },
    );
    expect(memberViewMate.status).toBe(200);
    const mvBody = (await memberViewMate.json()) as {
      headers: Record<string, string>;
    };
    expect(mvBody.headers['x-mate-person']).toBe('alice');
    expect(mvBody.headers['x-mate-member-view']).toBe(VIEW_UUID);

    const memberViewEngine = await fetch(
      new URL(
        `/member-view/${VIEW_UUID}/internal/commands/listApps`,
        proxy.url,
      ),
      { headers: { host: CONTROL } },
    );
    expect(memberViewEngine.status).toBe(200);
    expect(await memberViewEngine.json()).toEqual({ impersonated: 'alice' });

    currentPrincipal = {
      id: 'user-2',
      displayName: 'Bob',
      kind: 'human',
      role: 'member',
      installationOwner: false,
      personId: 'bob',
      personLogin: 'bob@example.test',
    };
    const deniedMv = await fetch(
      new URL(`/member-view/${VIEW_UUID}/api/mate/me`, proxy.url),
      { headers: { host: CONTROL } },
    );
    expect(deniedMv.status).toBe(403);

    currentPrincipal = null;
    const anon = await fetch(new URL('/api/mate/me', proxy.url), {
      headers: { host: CONTROL },
    });
    expect(anon.status).toBe(403);
  });

  test('proxies radio feed Bearer GET strictly and bridges /talk/device WebSocket frames', async () => {
    const mate = startMateStub();
    const handler = createConsoleProxy({
      controlPlane: CONTROL,
      mateUpstream: mate.server.url.origin,
      mateTokenPath: null,
      kthxUpstream: null,
      kthxTokenPath: null,
      radioFeedPath: RADIO_PREFIX,
      authenticate: async () => ({ kind: 'anonymous' }),
    });
    const proxy = Bun.serve<ConsoleSocketData>({
      port: 0,
      fetch: (req, srv) => handler(req, srv),
      websocket: proxyWebSocketHandlers,
    });
    servers.push(proxy);

    const radioOk = await fetch(
      new URL(`${RADIO_PREFIX}blobs/${HASH}`, proxy.url),
      { headers: { host: CONTROL, authorization: 'Bearer radio-tok' } },
    );
    expect(radioOk.status).toBe(200);
    expect(((await radioOk.json()) as { path: string }).path).toBe(
      `/api/radio-folly/blobs/${HASH}`,
    );

    const radioQuery = await fetch(
      new URL(`${RADIO_PREFIX}manifest.json?extra=1`, proxy.url),
      { headers: { host: CONTROL, authorization: 'Bearer radio-tok' } },
    );
    expect(radioQuery.status).toBe(404);

    const radioNoBearer = await fetch(
      new URL(`${RADIO_PREFIX}manifest.json`, proxy.url),
      { headers: { host: CONTROL } },
    );
    expect(radioNoBearer.status).toBe(404);

    const radioPost = await fetch(
      new URL(`${RADIO_PREFIX}manifest.json`, proxy.url),
      {
        method: 'POST',
        headers: { host: CONTROL, authorization: 'Bearer radio-tok' },
      },
    );
    expect(radioPost.status).toBe(404);

    const wsResult = await new Promise<{
      protocol: string;
      text: string;
      binary: number[];
    }>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${proxy.port}/talk/device`, {
        protocols: ['mate-device-v1'],
        headers: { host: CONTROL },
      } as unknown as string[]);
      ws.binaryType = 'arraybuffer';
      let text = '';
      ws.addEventListener('open', () => {
        ws.send('ping');
        ws.send(new Uint8Array([1, 2, 3]));
      });
      ws.addEventListener('message', (event) => {
        if (typeof event.data === 'string') {
          text = event.data;
        } else if (event.data instanceof ArrayBuffer) {
          resolve({
            protocol: ws.protocol,
            text,
            binary: Array.from(new Uint8Array(event.data)),
          });
          ws.close();
        }
      });
      ws.addEventListener('error', () => reject(new Error('ws failed')));
    });

    expect(wsResult).toEqual({
      protocol: 'mate-device-v1',
      text: 'echo:ping',
      binary: [1, 2, 3],
    });
  });

  test('routes console proxy paths before the status fallback when mounted with scopeToHost', async () => {
    const mate = startMateStub();
    const kthx = startKthxStub();
    const mateTokenPath = await writeTokenFile('mate-sa-jwt');
    const kthxTokenPath = await writeTokenFile('kthx-sa-jwt');
    const owner: Principal = {
      id: 'user-1',
      displayName: 'Owner',
      kind: 'human',
      role: 'admin',
      installationOwner: true,
      personId: 'owner',
      personLogin: 'owner@example.test',
    };

    const consoleProxy = createConsoleProxy({
      controlPlane: CONTROL,
      mateUpstream: mate.server.url.origin,
      mateTokenPath,
      kthxUpstream: kthx.url.origin,
      kthxTokenPath,
      radioFeedPath: RADIO_PREFIX,
      authenticate: async () => ({ kind: 'authenticated', principal: owner }),
    });

    const scoped = scopeToHost(
      {
        '/': () => new Response('console-root'),
        '/healthz': () => new Response('ok\n'),
        [STATUS_PATH]: () => new Response('status-fallback', { status: 404 }),
      },
      {
        controlPlane: CONTROL,
        public: 'mcp.example.test',
        inCluster: [],
      },
    );
    const mounted = mountConsoleRoutes(scoped, CONTROL, consoleProxy);

    const server = Bun.serve<ConsoleSocketData>({
      port: 0,
      routes: mounted.routes as never,
      fetch: mounted.fetch,
      websocket: proxyWebSocketHandlers,
    });
    servers.push(server);

    const sdk = await fetch(new URL('/sdk.js', server.url), {
      headers: { host: CONTROL },
    });
    expect(sdk.status).toBe(200);
    expect(((await sdk.json()) as { path: string }).path).toBe('/sdk.js');

    const mateMe = await fetch(new URL('/api/mate/me', server.url), {
      headers: { host: CONTROL },
    });
    expect(mateMe.status).toBe(200);
    expect(((await mateMe.json()) as { path: string }).path).toBe('/api/me');

    const sites = await fetch(new URL('/api/kthx-sites', server.url), {
      headers: { host: CONTROL },
    });
    expect(sites.status).toBe(200);
    expect(((await sites.json()) as { path: string }).path).toBe(
      '/api/internal/sites',
    );

    const root = await fetch(new URL('/', server.url), {
      headers: { host: CONTROL },
    });
    expect(root.status).toBe(200);
    expect(await root.text()).toBe('console-root');

    const health = await fetch(new URL('/healthz', server.url), {
      headers: { host: CONTROL },
    });
    expect(health.status).toBe(200);
    expect(await health.text()).toBe('ok\n');

    const unknown = await fetch(new URL('/unknown-path', server.url), {
      headers: { host: CONTROL },
    });
    expect(unknown.status).toBe(404);
    expect(await unknown.text()).toBe('status-fallback');

    const wrongHost = await fetch(new URL('/sdk.js', server.url), {
      headers: { host: 'someapp.example.test' },
    });
    expect(wrongHost.status).toBe(404);
    expect(await wrongHost.text()).toBe('status-fallback');

    const cfBlocked = await fetch(new URL('/api/mate/me', server.url), {
      headers: { host: CONTROL, 'cf-connecting-ip': '203.0.113.10' },
    });
    expect(cfBlocked.status).toBe(404);
  });
});
