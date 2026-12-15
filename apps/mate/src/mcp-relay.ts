import { resolve4 } from 'node:dns/promises';
import { BlockList, isIPv4 } from 'node:net';
import { checkServerIdentity, type PeerCertificate } from 'node:tls';
import { publicEndpoint } from './mcp-endpoint.ts';

const blocked = new BlockList();
for (const [base, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  blocked.addSubnet(base, bits, 'ipv4');
const methods = new Set([
  'initialize',
  'notifications/initialized',
  'notifications/cancelled',
  'ping',
  'tools/list',
  'tools/call',
]);
const maxResponse = 4 * 1024 * 1024;
const reject = (status: number) => new Response(null, { status });

export async function relay(
  request: Request,
  lookup: (host: string) => Promise<string[]> = resolve4,
  send: typeof fetch = fetch,
): Promise<Response> {
  const endpoint = request.headers.get('x-mcp-endpoint');
  if (
    request.method !== 'POST' ||
    !endpoint ||
    endpoint.length > 1024 ||
    !publicEndpoint(endpoint)
  )
    return reject(400);
  const rpc = (await request.json().catch(() => null)) as {
    jsonrpc?: string;
    method?: string;
  } | null;
  if (rpc?.jsonrpc !== '2.0' || !methods.has(rpc.method ?? ''))
    return reject(400);
  try {
    const target = new URL(endpoint);
    const host = target.hostname;
    const addresses = await lookup(host);
    const [address] = addresses;
    if (
      !address ||
      addresses.some((ip) => !isIPv4(ip) || blocked.check(ip, 'ipv4'))
    )
      return reject(403);
    target.hostname = address;
    const headers = new Headers({
      host,
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
    });
    for (const key of ['mcp-session-id', 'mcp-protocol-version']) {
      const value = request.headers.get(key);
      if (value) headers.set(key, value);
    }
    const response = await send(target, {
      method: 'POST',
      headers,
      body: JSON.stringify(rpc),
      redirect: 'error',
      keepalive: false,
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(120000)]),
      tls: {
        serverName: host,
        checkServerIdentity: (_: string, cert: PeerCertificate) =>
          checkServerIdentity(host, cert),
      },
    });
    if (!response.ok) {
      await response.body?.cancel();
      return reject(502);
    }
    const out = new Headers();
    for (const key of [
      'content-type',
      'mcp-session-id',
      'mcp-protocol-version',
    ]) {
      const value = response.headers.get(key);
      if (value) out.set(key, value);
    }
    let bytes = 0;
    const body = response.body?.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          bytes += chunk.length;
          if (bytes > maxResponse)
            controller.error(new Error('MCP response too large'));
          else controller.enqueue(chunk);
        },
      }),
    );
    return new Response(body ?? null, {
      status: response.status,
      headers: out,
    });
  } catch {
    return reject(502);
  }
}

if (import.meta.main)
  Bun.serve({
    port: 8080,
    maxRequestBodySize: 512 * 1024,
    idleTimeout: 125,
    fetch(request) {
      if (
        request.method === 'GET' &&
        new URL(request.url).pathname === '/healthz'
      )
        return new Response('ok');
      return relay(request);
    },
  });
