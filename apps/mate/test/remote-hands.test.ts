import { afterEach, describe, expect, test } from 'bun:test';
import http2 from 'node:http2';
import {
  parseRemoteHosts,
  RemoteHands,
  remoteHandsTools,
} from '../src/remote-hands.ts';

function fieldBytes(field: number, payload: Uint8Array): Uint8Array {
  const out: number[] = [];
  const push = (n: number) => {
    let v = BigInt(n);
    do {
      let b = Number(v & 0x7fn);
      v >>= 7n;
      if (v > 0n) b |= 0x80;
      out.push(b);
    } while (v > 0n);
  };
  push((field << 3) | 2);
  push(payload.length);
  return Buffer.concat([Uint8Array.from(out), payload]);
}

function frameGrpc(payload: Uint8Array): Buffer {
  const out = Buffer.alloc(5 + payload.length);
  out[0] = 0;
  out.writeUInt32BE(payload.length, 1);
  out.set(payload, 5);
  return out;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

async function mockHost() {
  const files = new Map<string, string>();
  const rest = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === '/v1/health') return Response.json({ ok: true });
      const raw = decodeURIComponent(url.pathname.slice('/v1/files/'.length));
      const path = `/${raw.replace(/^\/+/, '')}`;
      if (req.method === 'PUT') {
        files.set(path, await req.text());
        return Response.json({ ok: true });
      }
      if (
        req.method === 'GET' &&
        url.searchParams.get('type') === 'directory'
      ) {
        return Response.json({
          path,
          entries: [...files.keys()].map((k) => ({
            name: k.slice(1),
            size: files.get(k)?.length ?? 0,
            type: 'file',
            modified_at: '2026-01-01T00:00:00Z',
          })),
        });
      }
      if (req.method === 'GET') {
        const value = files.get(path);
        return value === undefined
          ? Response.json({ error: 'missing' }, { status: 404 })
          : new Response(value);
      }
      return Response.json({ error: 'bad' }, { status: 405 });
    },
  });

  const grpc = http2.createServer();
  grpc.on('stream', (rawStream) => {
    const stream = rawStream as http2.ServerHttp2Stream;
    stream.resume();
    stream.on('end', () => {
      stream.respond({ ':status': 200, 'content-type': 'application/grpc' });
      stream.end(frameGrpc(fieldBytes(2, Buffer.from('remote-ok'))));
    });
  });
  const grpcPort = await new Promise<number>((resolve) => {
    grpc.listen(0, '127.0.0.1', () => {
      resolve((grpc.address() as { port: number }).port);
    });
  });
  cleanups.push(() => {
    rest.stop(true);
    grpc.close();
  });
  return { restPort: rest.port!, grpcPort };
}

describe('parseRemoteHosts and RemoteHands', () => {
  test('parses valid hosts and rejects invalid names', () => {
    expect(parseRemoteHosts(undefined)).toEqual([]);
    expect(parseRemoteHosts('  ')).toEqual([]);
    expect(
      parseRemoteHosts(JSON.stringify([{ name: 'forge', host: '100.64.0.5' }])),
    ).toEqual([
      { name: 'forge', host: '100.64.0.5', restPort: 8080, grpcPort: 9090 },
    ]);
    expect(() =>
      parseRemoteHosts(
        JSON.stringify([{ name: 'BAD HOST', host: '100.64.0.5' }]),
      ),
    ).toThrow();
  });

  test('caches clients, throws on unknown host, and executes list/exec/file tools', async () => {
    const server = await mockHost();
    const hands = new RemoteHands([
      {
        name: 'forge',
        host: '127.0.0.1',
        restPort: server.restPort,
        grpcPort: server.grpcPort,
        description: 'Build host',
      },
    ]);
    cleanups.push(() => hands.close());

    expect(hands.client('forge')).toBe(hands.client('forge'));
    expect(() => hands.client('unknown')).toThrow(
      'unknown remote sandboxd host',
    );

    const tools = new Map(
      remoteHandsTools(hands).map((tool) => [tool.name, tool]),
    );
    const listOut = await tools
      .get('remote_hands_list')!
      .execute({} as never, {} as never, undefined as never);
    const listText = (listOut.output![0] as { text: string }).text;
    expect(JSON.parse(listText)).toMatchObject([
      { name: 'forge', healthy: true, description: 'Build host' },
    ]);

    const execOut = await tools
      .get('remote_hands_exec')!
      .execute(
        { host: 'forge', command: 'uptime' } as never,
        {} as never,
        undefined as never,
      );
    expect((execOut.output![0] as { text: string }).text).toContain(
      'remote-ok',
    );

    await tools.get('remote_hands_file')!.execute(
      {
        host: 'forge',
        action: 'write',
        path: '/tmp/a.txt',
        content: 'hi',
      } as never,
      {} as never,
      undefined as never,
    );
    const readOut = await tools
      .get('remote_hands_file')!
      .execute(
        { host: 'forge', action: 'read', path: '/tmp/a.txt' } as never,
        {} as never,
        undefined as never,
      );
    expect((readOut.output![0] as { text: string }).text).toBe('hi');

    const dirOut = await tools
      .get('remote_hands_file')!
      .execute(
        { host: 'forge', action: 'list', path: '/tmp' } as never,
        {} as never,
        undefined as never,
      );
    expect((dirOut.output![0] as { text: string }).text).toContain('tmp/a.txt');
  });
});
