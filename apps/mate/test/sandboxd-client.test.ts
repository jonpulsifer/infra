import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http2 from 'node:http2';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GRPC_SIGNAL,
  SandboxdClient,
  SandboxdError,
  type SandboxdStartEvent,
} from '../src/sandboxd-client.ts';

function encodeVarint(value: number): Uint8Array {
  let n = BigInt(Math.trunc(value));
  const out: number[] = [];
  do {
    let byte = Number(n & 0x7fn);
    n >>= 7n;
    if (n > 0n) byte |= 0x80;
    out.push(byte);
  } while (n > 0n);
  return Uint8Array.from(out);
}

function fieldBytes(field: number, payload: Uint8Array): Uint8Array {
  const tag = encodeVarint((field << 3) | 2);
  const len = encodeVarint(payload.length);
  return Buffer.concat([tag, len, payload]);
}

function fieldVarint(field: number, value: number): Uint8Array {
  const tag = encodeVarint((field << 3) | 0);
  return Buffer.concat([tag, encodeVarint(value)]);
}

function frameGrpc(payload: Uint8Array): Buffer {
  const out = Buffer.alloc(5 + payload.length);
  out[0] = 0;
  out.writeUInt32BE(payload.length, 1);
  out.set(payload, 5);
  return out;
}

const cleanups: (() => void | Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

function startMockSandboxd(opts: { expectedToken?: string } = {}) {
  const files = new Map<string, { data: Uint8Array; mode?: string }>();
  const dirs = new Set<string>(['/']);
  const signals: { pid: number; signal: number }[] = [];
  const tarExtracts: { path: string; size: number }[] = [];
  const seenAuth: (string | null)[] = [];
  const seenPaths: string[] = [];

  const rest = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === '/v1/health') {
        return Response.json({ ok: true });
      }
      const auth = req.headers.get('authorization');
      seenAuth.push(auth);
      if (opts.expectedToken && auth !== `Bearer ${opts.expectedToken}`) {
        return Response.json({ error: 'unauthorized' }, { status: 401 });
      }
      if (!url.pathname.startsWith('/v1/files/')) {
        return Response.json({ error: 'not found' }, { status: 404 });
      }
      const rawPath = decodeURIComponent(
        url.pathname.slice('/v1/files/'.length),
      );
      const path = rawPath === '.' ? '/' : `/${rawPath.replace(/^\/+/, '')}`;
      seenPaths.push(path);

      if (req.method === 'HEAD') {
        return files.has(path) || dirs.has(path)
          ? new Response(null, { status: 200 })
          : new Response(null, { status: 404 });
      }
      if (req.method === 'PUT') {
        if (url.searchParams.get('type') === 'directory') {
          dirs.add(path);
          return Response.json({ ok: true });
        }
        if (url.searchParams.get('extract') === 'tar') {
          const bytes = new Uint8Array(await req.arrayBuffer());
          tarExtracts.push({ path, size: bytes.length });
          return Response.json({ ok: true });
        }
        if (req.headers.get('if-none-match') === '*' && files.has(path)) {
          return Response.json({ error: 'already exists' }, { status: 412 });
        }
        const chunk = new Uint8Array(await req.arrayBuffer());
        const existing = files.get(path);
        const next =
          url.searchParams.get('append') === 'true' && existing
            ? new Uint8Array(Buffer.concat([existing.data, chunk]))
            : chunk;
        files.set(path, {
          data: next,
          mode: url.searchParams.get('mode') ?? existing?.mode,
        });
        return Response.json({ ok: true });
      }
      if (req.method === 'DELETE') {
        if (!files.has(path) && !dirs.has(path)) {
          return Response.json({ error: 'missing' }, { status: 404 });
        }
        files.delete(path);
        dirs.delete(path);
        return Response.json({ ok: true });
      }
      if (req.method === 'GET') {
        if (url.searchParams.get('stat') === 'true') {
          if (dirs.has(path)) {
            return Response.json({
              name: path.split('/').pop() || '/',
              size: 0,
              type: 'directory',
              modified_at: '2026-01-01T00:00:00Z',
            });
          }
          const entry = files.get(path);
          if (!entry)
            return Response.json({ error: 'missing' }, { status: 404 });
          return Response.json({
            name: path.split('/').pop()!,
            size: entry.data.length,
            type: 'file',
            modified_at: '2026-01-01T00:00:00Z',
            ...(entry.mode ? { mode: entry.mode } : {}),
          });
        }
        if (url.searchParams.get('type') === 'directory') {
          const entries = [...files.entries()]
            .filter(([k]) => k.startsWith(path === '/' ? '/' : `${path}/`))
            .map(([k, v]) => ({
              name: k.slice(path === '/' ? 1 : path.length + 1),
              size: v.data.length,
              type: 'file',
              modified_at: '2026-01-01T00:00:00Z',
            }));
          return Response.json({ path, entries });
        }
        const entry = files.get(path);
        if (!entry) return Response.json({ error: 'missing' }, { status: 404 });
        return new Response(new Uint8Array(entry.data), {
          headers: { 'Content-Type': 'application/octet-stream' },
        });
      }
      return Response.json({ error: 'method not allowed' }, { status: 405 });
    },
  });

  const grpc = http2.createServer();
  grpc.on('stream', (rawStream, headers) => {
    const stream = rawStream as http2.ServerHttp2Stream;
    const auth = headers.authorization;
    if (opts.expectedToken && auth !== `Bearer ${opts.expectedToken}`) {
      stream.respond({
        ':status': 200,
        'content-type': 'application/grpc',
        'grpc-status': '16',
        'grpc-message': encodeURIComponent('unauthorized'),
      });
      stream.end();
      return;
    }
    const rpc = headers[':path'];
    const chunks: Buffer[] = [];
    stream.on('data', (c: Buffer) => chunks.push(c));
    stream.on('end', () => {
      const raw = Buffer.concat(chunks);
      const body =
        raw.length >= 5
          ? raw.subarray(5, 5 + raw.readUInt32BE(1))
          : Buffer.alloc(0);
      stream.respond({ ':status': 200, 'content-type': 'application/grpc' });

      if (rpc === '/process.v1.ProcessService/Execute') {
        const out = Buffer.concat([
          fieldBytes(2, Buffer.from('hello-stdout')),
          fieldBytes(3, Buffer.from('hello-stderr')),
        ]);
        stream.write(frameGrpc(out));
        stream.end(undefined);
        return;
      }
      if (rpc === '/process.v1.ProcessService/ExecuteWithLimits') {
        const res = Buffer.concat([
          fieldVarint(1, 0),
          fieldBytes(2, Buffer.from('limited')),
          fieldVarint(4, 2),
          fieldBytes(5, fieldVarint(1, 1)),
          fieldVarint(6, 1),
        ]);
        stream.write(frameGrpc(res));
        stream.end(undefined);
        return;
      }
      if (rpc === '/process.v1.ProcessService/SendSignal') {
        signals.push({ pid: body[1] ?? 0, signal: body[3] ?? 0 });
        stream.end(frameGrpc(new Uint8Array(0)));
        return;
      }
      if (rpc === '/process.v1.ProcessService/Start') {
        const initEvent = fieldBytes(1, fieldVarint(1, 42));
        const stdoutEvent = fieldBytes(2, Buffer.from('line-1\n'));
        const stderrEvent = fieldBytes(3, Buffer.from('warn-1\n'));
        const exitEvent = fieldBytes(4, fieldVarint(1, 7));
        stream.write(frameGrpc(initEvent));
        stream.write(frameGrpc(stdoutEvent));
        stream.write(frameGrpc(stderrEvent));
        stream.write(frameGrpc(exitEvent));
        stream.end(undefined);
        return;
      }
      stream.end(frameGrpc(new Uint8Array(0)));
    });
  });

  return new Promise<{
    client: (token?: string, tokenFile?: string) => SandboxdClient;
    files: typeof files;
    signals: typeof signals;
    tarExtracts: typeof tarExtracts;
    seenAuth: typeof seenAuth;
    restPort: number;
    grpcPort: number;
  }>((resolve) => {
    grpc.listen(0, '127.0.0.1', () => {
      const address = grpc.address() as { port: number };
      cleanups.push(() => {
        rest.stop(true);
        grpc.close();
      });
      resolve({
        files,
        signals,
        tarExtracts,
        seenAuth,
        restPort: rest.port!,
        grpcPort: address.port,
        client: (token?: string, tokenFile?: string) => {
          const c = new SandboxdClient({
            host: '127.0.0.1',
            restPort: rest.port!,
            grpcPort: address.port,
            ...(token ? { authToken: token } : {}),
            ...(tokenFile ? { authTokenFile: tokenFile } : {}),
          });
          cleanups.push(() => c.close());
          return c;
        },
      });
    });
  });
}

describe('SandboxdClient REST and gRPC', () => {
  test('performs full REST file CRUD with bearer auth token and token file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sandboxd-test-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const tokenFile = join(dir, 'token');
    writeFileSync(tokenFile, 'secret-token\n');

    const mock = await startMockSandboxd({ expectedToken: 'secret-token' });
    const client = mock.client(undefined, tokenFile);

    expect(await client.health()).toBe(true);
    expect(await client.exists('/workspace/hello.txt')).toBe(false);
    expect(await client.stat('/workspace/hello.txt')).toBeNull();

    await client.mkdir('/workspace');
    await client.writeFile('/workspace/hello.txt', 'hello', { mode: '0640' });
    await client.writeFile('/workspace/hello.txt', ' world', { append: true });

    expect(await client.exists('/workspace/hello.txt')).toBe(true);
    expect(await client.readTextFile('/workspace/hello.txt')).toBe(
      'hello world',
    );
    expect(await client.stat('/workspace/hello.txt')).toMatchObject({
      name: 'hello.txt',
      size: 11,
      type: 'file',
      mode: '0640',
    });

    await expect(
      client.writeFile('/workspace/hello.txt', 'dup', { createOnly: true }),
    ).rejects.toThrow(SandboxdError);

    const listing = await client.listDir('/workspace');
    expect(listing.entries).toHaveLength(1);
    expect(listing.entries[0]?.name).toBe('hello.txt');

    await client.extractTar('/workspace', new Uint8Array([1, 2, 3, 4]));
    expect(mock.tarExtracts).toEqual([{ path: '/workspace', size: 4 }]);

    await client.deletePath('/workspace/hello.txt');
    expect(await client.exists('/workspace/hello.txt')).toBe(false);
    await client.deletePath('/workspace/missing.txt');

    const unauth = mock.client('wrong-token');
    await expect(
      unauth.readTextFile('/workspace/hello.txt'),
    ).rejects.toMatchObject({
      status: 401,
    });
  });

  test('executes unary, limited, signaled, and streaming gRPC ProcessService calls', async () => {
    const mock = await startMockSandboxd({ expectedToken: 'tok-123' });
    const client = mock.client('tok-123');

    const execRes = await client.execute({
      command: ['echo', 'hi'],
      cwd: '/workspace',
    });
    expect(execRes.exitCode).toBe(0);
    expect(new TextDecoder().decode(execRes.stdout)).toBe('hello-stdout');
    expect(new TextDecoder().decode(execRes.stderr)).toBe('hello-stderr');

    const limited = await client.executeWithLimits(
      { command: ['sleep', '5'] },
      { stdoutLimitBytes: 100, timeLimitMs: 1000 },
    );
    expect(limited.timedOut).toBe(true);
    expect(limited.stdoutTruncated).toBe(true);
    expect(limited.elapsedMs).toBe(1000);
    expect(new TextDecoder().decode(limited.stdout)).toBe('limited');

    await client.sendSignal(42, GRPC_SIGNAL.SIGTERM);
    expect(mock.signals).toEqual([{ pid: 42, signal: 15 }]);

    const events: SandboxdStartEvent[] = [];
    const code = await client.start(
      { command: ['bash', '-lc', 'echo hi'] },
      (ev) => {
        events.push(ev);
      },
    );
    expect(code).toBe(7);
    expect(events[0]).toEqual({ kind: 'init', processId: 42 });
    expect(events[1]?.kind).toBe('stdout');
    expect(events[2]?.kind).toBe('stderr');
    expect(events[3]).toEqual({ kind: 'exit', exitCode: 7 });

    const unauth = mock.client('bad');
    await expect(unauth.execute({ command: ['id'] })).rejects.toMatchObject({
      status: 401,
    });
  });
});
