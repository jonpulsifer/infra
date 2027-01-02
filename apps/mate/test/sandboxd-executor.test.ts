import { afterEach, describe, expect, test } from 'bun:test';
import http2 from 'node:http2';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { ThreadRef } from '../src/channel.ts';
import { Kube } from '../src/kube.ts';
import { SandboxdClient } from '../src/sandboxd-client.ts';
import {
  SANDBOX_TOKEN_BROKER_PATH,
  SandboxdExecutor,
  sandboxNameFor,
} from '../src/sandboxd-executor.ts';
import { SANDBOX_CONFIG, SANDBOX_IMAGE } from './crew-support.ts';
import { FakeKube } from './fakeapi.ts';
import { FIXTURE_PROFILES } from './fixtures-profiles.ts';
import { FakeClock, RecordingLog } from './support.ts';

const OPERATOR = FIXTURE_PROFILES.get('operator')!;
const THREAD: ThreadRef = {
  channel: 'web',
  chat: 'web',
  thread: '11111111-1111-4111-8111-111111111111',
};

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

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

function fieldVarint(field: number, value: number): Uint8Array {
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
  push((field << 3) | 0);
  push(value);
  return Uint8Array.from(out);
}

function frameGrpc(payload: Uint8Array): Buffer {
  const out = Buffer.alloc(5 + payload.length);
  out[0] = 0;
  out.writeUInt32BE(payload.length, 1);
  out.set(payload, 5);
  return out;
}

async function startRig() {
  const files = new Map<string, string>();
  const fake = new FakeKube({ namespace: 'crew' });
  const rest = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === '/v1/health') return Response.json({ ok: true });
      const raw = decodeURIComponent(url.pathname.slice('/v1/files/'.length));
      const path = raw === '.' ? '/' : `/${raw.replace(/^\/+/, '')}`;
      if (req.method === 'HEAD') {
        return files.has(path)
          ? new Response(null, { status: 200 })
          : new Response(null, { status: 404 });
      }
      if (req.method === 'PUT') {
        if (url.searchParams.get('type') === 'directory') {
          return Response.json({ ok: true });
        }
        files.set(path, await req.text());
        return Response.json({ ok: true });
      }
      if (req.method === 'DELETE') {
        files.delete(path);
        return Response.json({ ok: true });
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
  grpc.on('stream', (rawStream, headers) => {
    const stream = rawStream as http2.ServerHttp2Stream;
    const rpc = headers[':path'];
    stream.resume();
    stream.on('end', () => {
      stream.respond({ ':status': 200, 'content-type': 'application/grpc' });
      if (rpc === '/process.v1.ProcessService/Start') {
        stream.write(frameGrpc(fieldBytes(1, fieldVarint(1, 1))));
        stream.write(frameGrpc(fieldBytes(2, Buffer.from('ok\n'))));
        stream.write(frameGrpc(fieldBytes(4, fieldVarint(1, 0))));
        stream.end();
        return;
      }
      stream.end(frameGrpc(fieldVarint(1, 0)));
    });
  });
  const grpcPort = await new Promise<number>((resolve) => {
    grpc.listen(0, '127.0.0.1', () => {
      resolve((grpc.address() as { port: number }).port);
    });
  });

  const log = new RecordingLog();
  const clock = new FakeClock();
  const kube = new Kube(fake.config());
  const minted: string[] = [];
  const githubApp = {
    botLogin: 'rowbutt',
    async token() {
      const t = `ghs-${minted.length + 1}`;
      minted.push(t);
      return { token: t, expiresAt: Date.now() + 3_600_000 };
    },
    async scopedToken(
      repo: string,
      _permissions: Readonly<Record<string, string>>,
    ) {
      const t = `ghs-scoped-${repo}`;
      minted.push(t);
      return { token: t, expiresAt: Date.now() + 600_000 };
    },
    async repositoryToken() {
      return { token: 'ghs-repo', expiresAt: Date.now() + 600_000 };
    },
    async revoke() {},
  };

  const makeExecutor = () =>
    new SandboxdExecutor({
      kube,
      config: { ...SANDBOX_CONFIG, github: true, spares: 1 },
      image: async () => SANDBOX_IMAGE,
      profiles: new Map([['operator', OPERATOR]]),
      defaultProfile: () => 'operator',
      guildId: '140000000000000001',
      log,
      clock,
      githubApp: githubApp as never,
      githubAllowedRepos: ['jonpulsifer/infra'],
      createClient: ({ host, authToken }) => {
        const client = new SandboxdClient({
          host,
          restPort: rest.port!,
          grpcPort,
          authToken,
        });
        cleanups.push(() => client.close());
        return client;
      },
    });

  cleanups.push(async () => {
    await fake.close();
    rest.stop(true);
    grpc.close();
  });

  return { fake, files, log, clock, makeExecutor };
}

describe('SandboxdExecutor lifecycle', () => {
  test('ensures template and warmpool, lazily prepares turn via env, stamps broker token, and suspends/resumes', async () => {
    const { fake, files, makeExecutor } = await startRig();
    const executor = makeExecutor();
    await executor.start();
    await executor.ensureSpares();

    expect(fake.secrets.has('crew-sandboxd-token')).toBe(true);
    expect(fake.templates.size).toBe(1);
    expect(fake.pools.size).toBe(1);

    const thread = executor.thread(
      THREAD,
      {
        onSandbox: () => {},
        onSandboxState: () => {},
        onStep: () => {},
      } as never,
      OPERATOR,
    );
    const controller = new AbortController();
    const lease = thread.beginTurn(
      { signal: controller.signal, onEvent: () => {} },
      OPERATOR,
    );

    const execResult = await thread.env.exec(
      'echo hi',
      undefined,
      BACKGROUND_CONTEXT,
    );
    expect(execResult).toEqual({ ok: true, value: { exitCode: 0 } });

    const brokerToken = files.get('/home/agent/.mate-broker-token');
    expect(brokerToken).toBeTruthy();

    const denied = await executor.handleTokenBrokerRequest(
      new Request(`http://localhost${SANDBOX_TOKEN_BROKER_PATH}`, {
        method: 'POST',
        headers: { authorization: 'Bearer wrong' },
        body: JSON.stringify({ kind: 'git' }),
      }),
    );
    expect(denied.status).toBe(401);

    const allowed = await executor.handleTokenBrokerRequest(
      new Request(`http://localhost${SANDBOX_TOKEN_BROKER_PATH}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${brokerToken}` },
        body: JSON.stringify({ kind: 'git' }),
      }),
    );
    expect(allowed.status).toBe(200);
    expect(files.get('/home/agent/.github-token')).toBe('ghs-1');
    expect(await allowed.json()).toMatchObject({ token: 'ghs-2' });

    await lease.finish();
    controller.abort();
    expect(files.has('/home/agent/.mate-broker-token')).toBe(false);
    expect(files.has('/home/agent/.github-token')).toBe(false);

    const claimPrefix = sandboxNameFor(THREAD, OPERATOR);
    const claimName = [...fake.claims.keys()].find((name) =>
      name.startsWith(`${claimPrefix}-`),
    );
    expect(claimName).toBeDefined();

    const state = await executor.suspend(THREAD);
    expect(state).toBe('suspended');
    const bound = (
      fake.claims.get(claimName!)?.status as
        | { sandbox?: { name?: string } }
        | undefined
    )?.sandbox?.name;
    expect(bound).toBeDefined();
    expect(
      (
        fake.sandboxes.get(bound!)?.spec as
          | { operatingMode?: string }
          | undefined
      )?.operatingMode,
    ).toBe('Suspended');

    await executor.shutdown();
  });

  test('reuses existing claim across executor restart via getClaim recovery', async () => {
    const { fake, makeExecutor } = await startRig();
    const first = makeExecutor();
    await first.start();
    const t1 = first.thread(
      THREAD,
      {
        onSandbox: () => {},
        onSandboxState: () => {},
        onStep: () => {},
      } as never,
      OPERATOR,
    );
    const c1 = new AbortController();
    const l1 = t1.beginTurn({ signal: c1.signal, onEvent: () => {} }, OPERATOR);
    await t1.env.exec('echo first', undefined, BACKGROUND_CONTEXT);
    await l1.finish();
    c1.abort();
    const claimCount = fake.claims.size;
    await first.shutdown();

    const second = makeExecutor();
    await second.start();
    const t2 = second.thread(
      THREAD,
      {
        onSandbox: () => {},
        onSandboxState: () => {},
        onStep: () => {},
      } as never,
      OPERATOR,
    );
    const c2 = new AbortController();
    const l2 = t2.beginTurn({ signal: c2.signal, onEvent: () => {} }, OPERATOR);
    await t2.env.exec('echo second', undefined, BACKGROUND_CONTEXT);
    await l2.finish();
    c2.abort();

    expect(fake.claims.size).toBe(claimCount);
    await second.shutdown();
  });

  test('allocates more than 3 ephemeral sandboxes without a fixed slot cap', async () => {
    const { makeExecutor } = await startRig();
    const executor = makeExecutor();
    await executor.start();

    const handles = await Promise.all(
      [1, 2, 3, 4, 5].map((n) =>
        executor.ephemeralSandbox({
          parentRef: THREAD,
          subagentId: `sub-${n}`,
          profile: OPERATOR,
        }),
      ),
    );
    expect(handles).toHaveLength(5);
    expect(new Set(handles.map((h) => h.sandboxName)).size).toBe(5);
    for (const handle of handles) await handle.close();
    await executor.shutdown();
  });
});
