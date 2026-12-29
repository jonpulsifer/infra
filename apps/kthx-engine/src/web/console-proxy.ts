import { posix } from 'node:path';
import type { RequestAuthentication } from '../auth/types.ts';
import type { Principal } from '../commands/types.ts';
import type { StreamSocketData } from './streams.ts';

const STRIPPED_HEADERS = [
  'x-mate-proxy-auth',
  'x-mate-crew-role',
  'x-mate-member-view',
  'x-mate-person',
  'x-mate-person-name',
  'x-mate-login',
  'x-kthx-crew-session',
  'x-kthx-proxy-auth',
  'x-kthx-owner-login',
  'x-kthx-person-id',
  'x-kthx-person-name',
  'x-kthx-person-login',
  'x-kthx-role',
  'x-kthx-principal-kind',
  'x-kthx-created-by',
  'tailscale-user-login',
  'tailscale-user-name',
  'tailscale-user-profile-pic',
] as const;

const HOP_BY_HOP_HEADERS = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
] as const;

const UUID_V4 =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const RADIO_TAIL = /^(manifest\.json|blobs\/[0-9a-f]{64})$/;
const VIEW_PREFIX = '/member-view/';

export interface ProxySocketData {
  readonly kind: 'proxy';
  readonly targetUrl: string;
  readonly headers: Record<string, string>;
  readonly protocols: string[];
  upstream: WebSocket | null;
  pending: (string | Uint8Array<ArrayBuffer>)[];
  closed: boolean;
}

export type ConsoleSocketData = StreamSocketData | ProxySocketData;

export interface ConsoleProxyConfig {
  readonly controlPlane: string;
  readonly mateUpstream: string | null;
  readonly mateTokenPath: string | null;
  readonly kthxUpstream: string | null;
  readonly kthxTokenPath: string | null;
  readonly radioFeedPath: string | null;
  readonly authenticate: (request: Request) => Promise<RequestAuthentication>;
  readonly dispatchInternal?: (
    request: Request,
    principal: Principal,
  ) => Promise<Response | undefined>;
}

interface MemberIdentity {
  readonly id: string;
  readonly name: string;
  readonly login: string;
  readonly expiresAt: number;
}

function readToken(tokenPath: string | null): Promise<string | null> {
  if (!tokenPath) return Promise.resolve(null);
  return Bun.file(tokenPath)
    .text()
    .then((text) => text.trim() || null)
    .catch(() => null);
}

function jsonError(status: number, error: string): Response {
  return Response.json({ error }, { status });
}

function hostOf(request: Request): string {
  const raw = (request.headers.get('host') ?? '').trim().toLowerCase();
  const match = /^(\[[0-9a-f:.]+\]|[^:[\]]+)(?::\d+)?$/.exec(raw);
  return match?.[1] ?? '';
}

function isWebSocketUpgrade(request: Request): boolean {
  return request.headers.get('upgrade')?.trim().toLowerCase() === 'websocket';
}

function originAllowed(request: Request): boolean {
  const method = request.method.toUpperCase();
  if (
    (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') &&
    !isWebSocketUpgrade(request)
  ) {
    return true;
  }
  const origin = request.headers.get('origin');
  if (!origin) return true;
  const host = (request.headers.get('host') ?? '').trim().toLowerCase();
  return origin.toLowerCase() === `https://${host}`;
}

function sanitizeInboundHeaders(source: Headers): Headers {
  const headers = new Headers(source);
  for (const name of STRIPPED_HEADERS) {
    headers.delete(name);
  }
  for (const name of HOP_BY_HOP_HEADERS) {
    headers.delete(name);
  }
  headers.delete('host');
  return headers;
}

function sanitizeResponseHeaders(
  source: Headers,
  memberView: boolean,
): Headers {
  const headers = new Headers(source);
  for (const name of HOP_BY_HOP_HEADERS) {
    headers.delete(name);
  }
  if (memberView) {
    headers.delete('set-cookie');
    headers.set('cache-control', 'no-store');
  }
  return headers;
}

function isKthxPassthroughPath(pathname: string): boolean {
  return (
    pathname === '/sdk.js' ||
    pathname === '/skill.md' ||
    pathname === '/api/whoami' ||
    pathname === '/api/cli' ||
    pathname.startsWith('/api/cli/') ||
    pathname === '/api/sites' ||
    pathname.startsWith('/api/sites/') ||
    pathname.startsWith('/api/names/') ||
    pathname === '/api/engine' ||
    pathname.startsWith('/api/engine/') ||
    pathname === '/cli' ||
    pathname.startsWith('/cli/')
  );
}

function viewSurface(pathname: string): '' | 'engine' | 'sites' | 'crew' {
  if (
    posix.normalize(pathname) !== pathname ||
    pathname.includes('\\') ||
    pathname.includes('%')
  ) {
    return '';
  }
  if (
    pathname === '/internal/auth/session' ||
    pathname.startsWith('/internal/commands/') ||
    pathname.startsWith('/internal/streams/')
  ) {
    return 'engine';
  }
  if (
    pathname === '/api/kthx-grants' ||
    pathname === '/api/kthx-sites' ||
    pathname.startsWith('/api/kthx-sites/')
  ) {
    return pathname.endsWith('/handoff') ? '' : 'sites';
  }
  if (pathname.startsWith('/api/mate/')) {
    const section = pathname.slice('/api/mate/'.length).split('/')[0] ?? '';
    switch (section) {
      case 'impersonations':
      case 'internal':
      case 'rex':
      case 'rex-local':
      case 'deckhand':
      case 'admin':
        return '';
      default:
        return 'crew';
    }
  }
  return '';
}

function wsUrlFor(baseHttp: string, pathAndSearch: string): string {
  const url = new URL(pathAndSearch, baseHttp);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}

function headerRecord(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of headers.entries()) {
    out[k] = v;
  }
  return out;
}

function principalRole(principal: Principal): 'admin' | 'member' {
  return principal.installationOwner === true || principal.role === 'admin'
    ? 'admin'
    : 'member';
}

function personIdOf(principal: Principal): string {
  return principal.personId ?? principal.id;
}

function personLoginOf(principal: Principal): string {
  return (principal.personLogin ?? '').trim().toLowerCase();
}

async function forwardHttp(
  targetUrl: string,
  request: Request,
  headers: Headers,
  memberView: boolean,
): Promise<Response> {
  const method = request.method.toUpperCase();
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const upstream = await fetch(targetUrl, {
    method,
    headers,
    body: hasBody ? request.body : undefined,
    redirect: 'manual',
  }).catch(() => null);

  if (upstream === null) {
    return jsonError(502, 'upstream unavailable');
  }
  if (
    memberView &&
    upstream.status >= 300 &&
    upstream.status < 400 &&
    upstream.headers.has('location')
  ) {
    return jsonError(502, 'member view cannot follow an upstream redirect');
  }
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: sanitizeResponseHeaders(upstream.headers, memberView),
  });
}

function upgradeWebSocketProxy(
  server: Bun.Server<ConsoleSocketData>,
  request: Request,
  targetUrl: string,
  headers: Headers,
): Response | undefined {
  const rawProto = request.headers.get('sec-websocket-protocol') ?? '';
  const protocols = rawProto
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const wsHeaders = headerRecord(headers);
  const upgraded = server.upgrade(request, {
    data: {
      kind: 'proxy',
      targetUrl,
      headers: wsHeaders,
      protocols,
      upstream: null,
      pending: [],
      closed: false,
    },
    ...(protocols.length > 0
      ? { headers: { 'sec-websocket-protocol': protocols[0]! } }
      : {}),
  });
  return upgraded
    ? undefined
    : jsonError(500, 'could not upgrade websocket connection');
}

export function createConsoleProxy(cfg: ConsoleProxyConfig) {
  const controlHost = cfg.controlPlane.toLowerCase();
  const radioPrefix = cfg.radioFeedPath
    ? cfg.radioFeedPath.endsWith('/')
      ? cfg.radioFeedPath
      : `${cfg.radioFeedPath}/`
    : null;

  async function lookupMember(
    actor: Principal,
    viewId: string,
  ): Promise<MemberIdentity | null> {
    if (!cfg.mateUpstream) return null;
    const tok = await readToken(cfg.mateTokenPath);
    if (!tok) return null;
    const url = new URL(
      `/api/internal/impersonations/${viewId}`,
      cfg.mateUpstream,
    );
    const resp = await fetch(url, {
      headers: {
        'x-mate-proxy-auth': `Bearer ${tok}`,
        'x-mate-person': personIdOf(actor),
        'x-mate-login': personLoginOf(actor),
      },
      signal: AbortSignal.timeout(5000),
      redirect: 'error',
    }).catch(() => null);
    if (!resp || !resp.ok) return null;
    const data = (await resp
      .json()
      .catch(() => null)) as Partial<MemberIdentity> | null;
    if (
      !data ||
      typeof data.id !== 'string' ||
      !data.id ||
      data.id === personIdOf(actor) ||
      typeof data.name !== 'string' ||
      !data.name.trim() ||
      typeof data.login !== 'string' ||
      !data.login.trim() ||
      data.login.trim().toLowerCase() === personLoginOf(actor) ||
      typeof data.expiresAt !== 'number' ||
      Date.now() >= data.expiresAt
    ) {
      return null;
    }
    return {
      id: data.id,
      name: data.name,
      login: data.login.trim().toLowerCase(),
      expiresAt: data.expiresAt,
    };
  }

  async function requireHuman(request: Request): Promise<Principal | Response> {
    const auth = await cfg.authenticate(request);
    if (auth.kind === 'authenticated' && auth.principal.kind !== 'agent') {
      return auth.principal;
    }
    return jsonError(403, 'sign in to continue');
  }

  return async function handleConsoleProxy(
    request: Request,
    server: Bun.Server<ConsoleSocketData>,
  ): Promise<Response | undefined> {
    const host = hostOf(request);
    if (host !== controlHost) {
      return jsonError(404, 'not found');
    }
    if (request.headers.has('cf-connecting-ip')) {
      return jsonError(404, 'not found');
    }
    if (!originAllowed(request)) {
      return jsonError(403, 'cross-origin console request refused');
    }

    const url = new URL(request.url);
    let pathname = url.pathname;
    const search = url.search;
    let memberViewId: string | null = null;
    let impersonated: Principal | null = null;

    if (
      radioPrefix !== null &&
      pathname.startsWith(radioPrefix) &&
      RADIO_TAIL.test(pathname.slice(radioPrefix.length))
    ) {
      if (!cfg.mateUpstream) return jsonError(503, 'mate upstream unavailable');
      const authHeader = request.headers.get('authorization');
      if (
        request.method !== 'GET' ||
        search !== '' ||
        authHeader === null ||
        !authHeader.startsWith('Bearer ') ||
        authHeader.includes(',')
      ) {
        return jsonError(404, 'not found');
      }
      const targetPath = `/api${pathname.slice('/api/mate'.length)}`;
      const headers = new Headers({ authorization: authHeader });
      return forwardHttp(
        new URL(targetPath, cfg.mateUpstream).toString(),
        request,
        headers,
        false,
      );
    }

    if (pathname === '/talk/device') {
      if (!cfg.mateUpstream) return jsonError(503, 'mate upstream unavailable');
      if (request.method !== 'GET' || !isWebSocketUpgrade(request)) {
        return jsonError(426, 'a device call needs a WebSocket upgrade');
      }
      const headers = sanitizeInboundHeaders(request.headers);
      headers.delete('cookie');
      return upgradeWebSocketProxy(
        server,
        request,
        wsUrlFor(cfg.mateUpstream, '/talk/device'),
        headers,
      );
    }

    if (pathname.startsWith(VIEW_PREFIX)) {
      const rest = pathname.slice(VIEW_PREFIX.length);
      const slash = rest.indexOf('/');
      if (slash <= 0) {
        return jsonError(403, 'member view unavailable');
      }
      const viewId = rest.slice(0, slash);
      const innerPath = rest.slice(slash);
      const surface = viewSurface(innerPath);
      if (!UUID_V4.test(viewId) || surface === '') {
        return jsonError(403, 'member view unavailable');
      }
      const actor = await requireHuman(request);
      if (actor instanceof Response) return actor;
      if (principalRole(actor) !== 'admin') {
        return jsonError(403, 'member view unavailable');
      }
      const target = await lookupMember(actor, viewId);
      if (!target) {
        return jsonError(403, 'member view unavailable');
      }
      memberViewId = viewId;
      pathname = innerPath;
      impersonated = {
        id: target.id,
        personId: target.id,
        displayName: target.name,
        personLogin: target.login,
        kind: 'human',
        role: 'member',
        installationOwner: false,
      };
      if (surface === 'engine' && cfg.dispatchInternal) {
        const innerUrl = new URL(pathname + search, request.url);
        const innerHeaders = sanitizeInboundHeaders(request.headers);
        innerHeaders.delete('cookie');
        innerHeaders.delete('authorization');
        innerHeaders.set('host', request.headers.get('host') ?? controlHost);
        const innerReq = new Request(innerUrl.toString(), {
          method: request.method,
          headers: innerHeaders,
          body:
            request.method !== 'GET' && request.method !== 'HEAD'
              ? request.body
              : undefined,
        });
        const resp = await cfg.dispatchInternal(innerReq, impersonated);
        if (!resp) return jsonError(404, 'not found');
        return new Response(resp.body, {
          status: resp.status,
          statusText: resp.statusText,
          headers: sanitizeResponseHeaders(resp.headers, true),
        });
      }
    }

    if (
      pathname === '/talk' ||
      pathname === '/api/mate' ||
      pathname.startsWith('/api/mate/')
    ) {
      if (!cfg.mateUpstream) return jsonError(503, 'mate upstream unavailable');
      const who = impersonated ?? (await requireHuman(request));
      if (who instanceof Response) return who;
      const tok = await readToken(cfg.mateTokenPath);
      if (!tok) return jsonError(502, 'proxy credential unavailable');

      const mapped =
        pathname === '/api/mate'
          ? '/api'
          : pathname.startsWith('/api/mate/')
            ? `/api/${pathname.slice('/api/mate/'.length)}`
            : pathname;
      const canonical = posix.normalize(mapped.replaceAll('\\', '/'));
      if (
        canonical === '/api/internal' ||
        canonical.startsWith('/api/internal/')
      ) {
        return jsonError(404, 'unknown route');
      }

      const headers = sanitizeInboundHeaders(request.headers);
      if (memberViewId) {
        headers.delete('cookie');
        headers.delete('authorization');
        headers.set('x-mate-member-view', memberViewId);
      }
      headers.set('x-mate-proxy-auth', `Bearer ${tok}`);
      headers.set('x-mate-person', personIdOf(who));
      headers.set('x-mate-person-name', who.displayName);
      headers.set('x-mate-login', personLoginOf(who));
      headers.set('host', request.headers.get('host') ?? controlHost);

      if (isWebSocketUpgrade(request)) {
        return upgradeWebSocketProxy(
          server,
          request,
          wsUrlFor(cfg.mateUpstream, `${mapped}${search}`),
          headers,
        );
      }
      return forwardHttp(
        new URL(`${mapped}${search}`, cfg.mateUpstream).toString(),
        request,
        headers,
        memberViewId !== null,
      );
    }

    if (
      pathname === '/api/kthx-sites' ||
      pathname.startsWith('/api/kthx-sites/') ||
      pathname === '/api/kthx-grants'
    ) {
      if (!cfg.kthxUpstream) return jsonError(503, 'kthx upstream unavailable');
      const who = impersonated ?? (await requireHuman(request));
      if (who instanceof Response) return who;
      const tok = await readToken(cfg.kthxTokenPath);
      if (!tok) return jsonError(502, 'proxy credential unavailable');

      const mapped =
        pathname === '/api/kthx-grants'
          ? '/api/internal/grants'
          : pathname === '/api/kthx-sites'
            ? '/api/internal/sites'
            : `/api/internal/sites/${pathname.slice('/api/kthx-sites/'.length)}`;

      const headers = sanitizeInboundHeaders(request.headers);
      if (memberViewId) {
        headers.delete('cookie');
        headers.delete('authorization');
      }
      headers.set('x-kthx-proxy-auth', `Bearer ${tok}`);
      headers.set('x-kthx-owner-login', personLoginOf(who));
      headers.set('x-kthx-person-id', personIdOf(who));
      headers.set('x-kthx-person-name', who.displayName);
      headers.set('x-kthx-person-login', personLoginOf(who));
      headers.set('x-kthx-role', principalRole(who));
      headers.set('x-kthx-principal-kind', 'human');

      return forwardHttp(
        new URL(`${mapped}${search}`, cfg.kthxUpstream).toString(),
        request,
        headers,
        memberViewId !== null,
      );
    }

    if (isKthxPassthroughPath(pathname)) {
      if (!cfg.kthxUpstream) return jsonError(503, 'kthx upstream unavailable');
      const headers = sanitizeInboundHeaders(request.headers);
      headers.set('host', controlHost);
      return forwardHttp(
        new URL(`${pathname}${search}`, cfg.kthxUpstream).toString(),
        request,
        headers,
        false,
      );
    }

    return jsonError(404, 'not found');
  };
}

export function isConsoleProxyPath(pathname: string): boolean {
  return (
    pathname === '/talk' ||
    pathname === '/talk/device' ||
    pathname === '/api/mate' ||
    pathname.startsWith('/api/mate/') ||
    pathname === '/api/kthx-sites' ||
    pathname.startsWith('/api/kthx-sites/') ||
    pathname === '/api/kthx-grants' ||
    pathname.startsWith(VIEW_PREFIX) ||
    isKthxPassthroughPath(pathname)
  );
}

export const proxyWebSocketHandlers: Bun.WebSocketHandler<ProxySocketData> = {
  open(socket) {
    const data = socket.data;
    try {
      const upstream = new WebSocket(data.targetUrl, {
        protocols: data.protocols.length > 0 ? data.protocols : undefined,
        headers: data.headers,
      } as unknown as string[]);
      upstream.binaryType = 'arraybuffer';
      data.upstream = upstream;

      upstream.addEventListener('open', () => {
        if (data.closed) {
          upstream.close();
          return;
        }
        for (const frame of data.pending) {
          upstream.send(frame);
        }
        data.pending = [];
      });
      upstream.addEventListener('message', (event) => {
        if (data.closed) return;
        if (typeof event.data === 'string') {
          socket.send(event.data);
        } else if (event.data instanceof ArrayBuffer) {
          socket.send(new Uint8Array(event.data));
        }
      });
      upstream.addEventListener('close', (event) => {
        if (data.closed) return;
        data.closed = true;
        socket.close(
          event.code >= 1000 && event.code <= 4999 ? event.code : 1000,
          event.reason,
        );
      });
      upstream.addEventListener('error', () => {
        if (data.closed) return;
        data.closed = true;
        socket.close(1011, 'upstream websocket error');
      });
    } catch {
      data.closed = true;
      socket.close(1011, 'upstream websocket failed');
    }
  },
  message(socket, message) {
    const data = socket.data;
    if (data.closed) return;
    const payload =
      typeof message === 'string' ? message : Uint8Array.from(message);
    if (data.upstream && data.upstream.readyState === WebSocket.OPEN) {
      data.upstream.send(payload);
    } else {
      data.pending.push(payload);
    }
  },
  close(socket, code, reason) {
    const data = socket.data;
    if (data.closed) return;
    data.closed = true;
    try {
      data.upstream?.close(code >= 1000 && code <= 4999 ? code : 1000, reason);
    } catch {
      data.upstream?.close();
    }
  },
};
