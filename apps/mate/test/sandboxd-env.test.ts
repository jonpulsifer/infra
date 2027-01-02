import { afterEach, describe, expect, test } from 'bun:test';
import http2 from 'node:http2';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { SandboxdClient } from '../src/sandboxd-client.ts';
import { SandboxdEnv } from '../src/sandboxd-env.ts';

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
  return Buffer.concat([
    encodeVarint((field << 3) | 2),
    encodeVarint(payload.length),
    payload,
  ]);
}

function fieldVarint(field: number, value: number): Uint8Array {
  return Buffer.concat([encodeVarint((field << 3) | 0), encodeVarint(value)]);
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

async function createEnv() {
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>(['/', '/workspace', '/home/agent']);
  const commands: string[] = [];

  const rest = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === '/v1/health') return Response.json({ ok: true });
      const raw = decodeURIComponent(url.pathname.slice('/v1/files/'.length));
      const path = raw === '.' ? '/' : `/${raw.replace(/^\/+/, '')}`;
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
        const chunk = new Uint8Array(await req.arrayBuffer());
        const prev = files.get(path);
        files.set(
          path,
          url.searchParams.get('append') === 'true' && prev
            ? new Uint8Array(Buffer.concat([prev, chunk]))
            : chunk,
        );
        return Response.json({ ok: true });
      }
      if (req.method === 'DELETE') {
        if (!files.has(path) && !dirs.has(path)) {
          return Response.json({ error: 'not found' }, { status: 404 });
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
          const data = files.get(path);
          if (!data)
            return Response.json({ error: 'missing' }, { status: 404 });
          return Response.json({
            name: path.split('/').pop()!,
            size: data.length,
            type: 'file',
            modified_at: '2026-01-01T00:00:00Z',
          });
        }
        if (url.searchParams.get('type') === 'directory') {
          const prefix = path === '/' ? '/' : `${path}/`;
          const entries = [...files.entries()]
            .filter(
              ([k]) =>
                k.startsWith(prefix) && !k.slice(prefix.length).includes('/'),
            )
            .map(([k, v]) => ({
              name: k.slice(prefix.length),
              size: v.length,
              type: 'file',
              modified_at: '2026-01-01T00:00:00Z',
            }));
          return Response.json({ path, entries });
        }
        const data = files.get(path);
        if (!data) return Response.json({ error: 'missing' }, { status: 404 });
        return new Response(new Uint8Array(data));
      }
      return Response.json({ error: 'bad method' }, { status: 405 });
    },
  });

  const grpc = http2.createServer();
  grpc.on('stream', (rawStream, headers) => {
    const stream = rawStream as http2.ServerHttp2Stream;
    const rpc = headers[':path'];
    const chunks: Buffer[] = [];
    stream.on('data', (c: Buffer) => chunks.push(c));
    stream.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      commands.push(text);
      stream.respond({ ':status': 200, 'content-type': 'application/grpc' });
      if (rpc === '/process.v1.ProcessService/Execute') {
        stream.end(frameGrpc(fieldVarint(1, 0)));
        return;
      }
      stream.write(frameGrpc(fieldBytes(1, fieldVarint(1, 9))));
      stream.write(frameGrpc(fieldBytes(2, Buffer.from('stream-out\n'))));
      stream.write(frameGrpc(fieldBytes(3, Buffer.from('stream-err\n'))));
      stream.write(frameGrpc(fieldBytes(4, fieldVarint(1, 0))));
      stream.end();
    });
  });

  const grpcPort = await new Promise<number>((resolve) => {
    grpc.listen(0, '127.0.0.1', () => {
      resolve((grpc.address() as { port: number }).port);
    });
  });

  const client = new SandboxdClient({
    host: '127.0.0.1',
    restPort: rest.port!,
    grpcPort,
  });
  cleanups.push(() => {
    client.close();
    rest.stop(true);
    grpc.close();
  });

  return {
    env: new SandboxdEnv({ getClient: async () => client }),
    files,
    commands,
  };
}

describe('SandboxdEnv ExecutionEnv compliance', () => {
  test('expands paths and handles text, binary, line reader, and directory operations', async () => {
    const { env } = await createEnv();
    const abs = await env.absolutePath('~/notes.txt', BACKGROUND_CONTEXT);
    expect(abs).toEqual({ ok: true, value: '/home/agent/notes.txt' });

    const wrote = await env.writeFile(
      '~/notes.txt',
      'alpha\nbeta\n',
      BACKGROUND_CONTEXT,
    );
    expect(wrote.ok).toBe(true);
    await env.appendFile('~/notes.txt', 'gamma\n', BACKGROUND_CONTEXT);

    const lines = await env.readTextLines(
      '~/notes.txt',
      { maxLines: 2 },
      BACKGROUND_CONTEXT,
    );
    expect(lines).toEqual({ ok: true, value: ['alpha', 'beta'] });

    const readerRes = await env.openTextLineReader(
      '~/notes.txt',
      BACKGROUND_CONTEXT,
    );
    expect(readerRes.ok).toBe(true);
    if (!readerRes.ok) throw readerRes.error;
    expect(await readerRes.value.readLine(BACKGROUND_CONTEXT)).toEqual({
      ok: true,
      value: { text: 'alpha', terminated: true },
    });
    await readerRes.value.close(BACKGROUND_CONTEXT);

    const binRes = await env.openBinaryReader(
      '~/notes.txt',
      undefined,
      BACKGROUND_CONTEXT,
    );
    expect(binRes.ok).toBe(true);
    if (!binRes.ok) throw binRes.error;
    const chunk = await binRes.value.read(0, 5, BACKGROUND_CONTEXT);
    expect(chunk.ok).toBe(true);
    if (chunk.ok) expect(new TextDecoder().decode(chunk.value)).toBe('alpha');
    await binRes.value.close(BACKGROUND_CONTEXT);

    const dirRes = await env.openDirReader('/home/agent', BACKGROUND_CONTEXT);
    expect(dirRes.ok).toBe(true);
    if (!dirRes.ok) throw dirRes.error;
    const batch = await dirRes.value.next(10, BACKGROUND_CONTEXT);
    expect(batch.ok).toBe(true);
    if (batch.ok)
      expect(batch.value.entries.map((e) => e.name)).toEqual(['notes.txt']);
    await dirRes.value.close(BACKGROUND_CONTEXT);

    const rmMissing = await env.remove(
      '/home/agent/nope',
      { force: true },
      BACKGROUND_CONTEXT,
    );
    expect(rmMissing.ok).toBe(true);

    const watchRes = await env.watch([], () => {}, BACKGROUND_CONTEXT);
    expect(watchRes.ok).toBe(false);
    if (!watchRes.ok) expect(watchRes.error.code).toBe('not_supported');
  });

  test('streams stdout and stderr from exec for both string and argv commands', async () => {
    const { env } = await createEnv();
    const out: string[] = [];
    const errOut: string[] = [];

    const res1 = await env.exec(
      'echo hi',
      {
        onOutput(chunk, _ctx, meta) {
          if (meta.stream === 'stdout') out.push(chunk);
          else errOut.push(chunk);
        },
      },
      BACKGROUND_CONTEXT,
    );
    expect(res1).toEqual({ ok: true, value: { exitCode: 0 } });
    expect(out.join('')).toContain('stream-out');
    expect(errOut.join('')).toContain('stream-err');

    const res2 = await env.exec(
      ['echo', 'argv'],
      undefined,
      BACKGROUND_CONTEXT,
    );
    expect(res2).toEqual({ ok: true, value: { exitCode: 0 } });
  });
});
