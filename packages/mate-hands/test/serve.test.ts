import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PROTOCOL_VERSION } from '../src/protocol.ts';
import { parseInit, runServe, type ServeHandle } from '../src/serve.ts';

const MAIN = join(import.meta.dir, '..', 'src', 'main.ts');
const noopLog = { info() {}, warn() {} };

const handles: ServeHandle[] = [];
const dirs: string[] = [];

afterEach(async () => {
  while (handles.length > 0) await handles.pop()?.close();
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mate-hands-serve-'));
  dirs.push(dir);
  return dir;
}

async function startServer(
  initTimeoutMs = 2_000,
): Promise<{ handle: ServeHandle; cwd: string }> {
  const cwd = makeDir();
  const handle = await runServe({
    host: '127.0.0.1',
    port: 0,
    healthPort: 0,
    cwd,
    stateDir: join(cwd, 'state'),
    shell: '/bin/bash',
    watchdogMs: 30_000,
    maxReadBytes: 1024 * 1024,
    log: noopLog,
    initTimeoutMs,
    spawnCommand: (_init, args) => [process.execPath, MAIN, ...args],
  });
  handles.push(handle);
  return { handle, cwd };
}

function openTcp(port: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.once('connect', () => resolve(socket));
    socket.once('error', reject);
  });
}

function readJsonLine(socket: Socket, timeoutMs = 5_000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(
      () => reject(new Error('timed out waiting for line')),
      timeoutMs,
    );
    const cleanup = () => {
      clearTimeout(timer);
      socket.removeListener('data', onData);
      socket.removeListener('close', onClose);
      socket.removeListener('error', onError);
    };
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const nl = buffer.indexOf('\n');
      if (nl !== -1) {
        cleanup();
        resolve(JSON.parse(buffer.slice(0, nl)));
      }
    };
    const onClose = () => {
      cleanup();
      reject(new Error('socket closed'));
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    socket.on('data', onData);
    socket.on('close', onClose);
    socket.on('error', onError);
  });
}

function waitClose(socket: Socket, timeoutMs = 3_000): Promise<void> {
  return new Promise((resolve, reject) => {
    if (socket.destroyed || socket.closed) {
      resolve();
      return;
    }
    const timer = setTimeout(
      () => reject(new Error('socket did not close')),
      timeoutMs,
    );
    socket.once('close', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

describe('mate-hands serve mode', () => {
  test('parseInit accepts valid init payloads and rejects malformed ones', () => {
    expect(parseInit('{"init":true,"epoch":7}')).toEqual({
      init: true,
      epoch: 7,
    });
    expect(
      parseInit('{"init":true,"epoch":3,"cwd":"/workspace","watchdogMs":5000}'),
    ).toEqual({
      init: true,
      epoch: 3,
      cwd: '/workspace',
      watchdogMs: 5000,
    });
    expect(parseInit('not json')).toBeNull();
    expect(parseInit('{"init":false,"epoch":1}')).toBeNull();
    expect(parseInit('{"init":true,"epoch":0}')).toBeNull();
    expect(parseInit('{"init":true,"epoch":-1}')).toBeNull();
    expect(parseInit('{"init":true,"epoch":1,"cwd":""}')).toBeNull();
  });

  test('serves /healthz and handles pipelined init + JSON-RPC session', async () => {
    const { handle, cwd } = await startServer();
    const okResp = await fetch(`http://127.0.0.1:${handle.healthPort}/healthz`);
    expect(okResp.status).toBe(200);
    expect(await okResp.text()).toBe('ok');
    expect(
      (await fetch(`http://127.0.0.1:${handle.healthPort}/other`)).status,
    ).toBe(404);

    const socket = await openTcp(handle.port);
    socket.write(
      `${JSON.stringify({ init: true, epoch: 42, cwd })}\n${JSON.stringify({ id: 1, method: 'hello', params: {} })}\n`,
    );
    const hello = (await readJsonLine(socket)) as {
      id: number;
      result: { protocol: number; epoch: number; cwd: string };
    };
    expect(hello.id).toBe(1);
    expect(hello.result.protocol).toBe(PROTOCOL_VERSION);
    expect(hello.result.epoch).toBe(42);
    expect(hello.result.cwd).toBe(cwd);

    socket.write(`${JSON.stringify({ id: 2, method: 'ping', params: {} })}\n`);
    const ping = (await readJsonLine(socket)) as {
      id: number;
      result: null;
    };
    expect(ping.id).toBe(2);
    expect(ping.result).toBeNull();

    socket.write(
      `${JSON.stringify({ id: 3, method: 'exec', params: { command: 'echo hello-serve' } })}\n`,
    );
    const execRes = (await readJsonLine(socket)) as {
      id: number;
      result: { exitCode: number; stdout?: { text?: string } };
    };
    expect(execRes.id).toBe(3);
    expect(execRes.result.exitCode).toBe(0);

    socket.write(`${JSON.stringify({ method: 'shutdown', params: {} })}\n`);
    await waitClose(socket);
  });

  test('closes sockets with invalid, oversized, or missing init lines', async () => {
    const { handle } = await startServer(200);

    const bad = await openTcp(handle.port);
    bad.write('{"init":false,"epoch":1}\n');
    await waitClose(bad);

    const big = await openTcp(handle.port);
    big.write(`${'a'.repeat(4200)}\n`);
    await waitClose(big);

    const idle = await openTcp(handle.port);
    await waitClose(idle, 1_000);
  });
});
