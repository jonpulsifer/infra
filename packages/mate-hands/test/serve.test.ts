import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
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

function openWs(port: number): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
    ws.binaryType = 'arraybuffer';
    ws.addEventListener('open', () => resolve(ws), { once: true });
    ws.addEventListener('error', () => reject(new Error('ws open failed')), {
      once: true,
    });
  });
}

function lineReader(ws: WebSocket) {
  let buffer = '';
  const queue: string[] = [];
  const waiters: ((line: string) => void)[] = [];
  let closed = false;
  let closeWaiters: ((err: Error) => void)[] = [];

  const push = (text: string) => {
    buffer += text;
    while (true) {
      const nl = buffer.indexOf('\n');
      if (nl === -1) break;
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      const waiter = waiters.shift();
      if (waiter) waiter(line);
      else queue.push(line);
    }
  };

  ws.addEventListener('message', (event) => {
    const data = event.data;
    if (typeof data === 'string') {
      push(data);
    } else if (data instanceof ArrayBuffer) {
      push(Buffer.from(data).toString('utf8'));
    }
  });
  ws.addEventListener('close', () => {
    closed = true;
    const err = new Error('ws closed');
    for (const reject of closeWaiters) reject(err);
    closeWaiters = [];
  });

  return {
    next(timeoutMs = 5_000): Promise<unknown> {
      const ready = queue.shift();
      if (ready !== undefined) return Promise.resolve(JSON.parse(ready));
      if (closed) return Promise.reject(new Error('ws closed'));
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('timed out waiting for line')),
          timeoutMs,
        );
        const onLine = (line: string) => {
          clearTimeout(timer);
          resolve(JSON.parse(line));
        };
        waiters.push(onLine);
        closeWaiters.push((err) => {
          clearTimeout(timer);
          const idx = waiters.indexOf(onLine);
          if (idx !== -1) waiters.splice(idx, 1);
          reject(err);
        });
      });
    },
  };
}

function waitClose(ws: WebSocket, timeoutMs = 3_000): Promise<void> {
  return new Promise((resolve, reject) => {
    if (ws.readyState === WebSocket.CLOSED) {
      resolve();
      return;
    }
    const timer = setTimeout(
      () => reject(new Error('ws did not close')),
      timeoutMs,
    );
    ws.addEventListener(
      'close',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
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

  test('serves /healthz, rejects non-upgrade HTTP, and handles pipelined init + JSON-RPC over WebSocket', async () => {
    const { handle, cwd } = await startServer();
    const okResp = await fetch(`http://127.0.0.1:${handle.healthPort}/healthz`);
    expect(okResp.status).toBe(200);
    expect(await okResp.text()).toBe('ok');
    expect(
      (await fetch(`http://127.0.0.1:${handle.healthPort}/other`)).status,
    ).toBe(404);
    expect((await fetch(`http://127.0.0.1:${handle.port}/`)).status).toBe(426);

    const ws = await openWs(handle.port);
    const reader = lineReader(ws);
    ws.send(
      `${JSON.stringify({ init: true, epoch: 42, cwd })}\n${JSON.stringify({ id: 1, method: 'hello', params: {} })}\n`,
    );
    const hello = (await reader.next()) as {
      id: number;
      result: { protocol: number; epoch: number; cwd: string };
    };
    expect(hello.id).toBe(1);
    expect(hello.result.protocol).toBe(PROTOCOL_VERSION);
    expect(hello.result.epoch).toBe(42);
    expect(hello.result.cwd).toBe(cwd);

    ws.send(`${JSON.stringify({ id: 2, method: 'ping', params: {} })}\n`);
    const ping = (await reader.next()) as {
      id: number;
      result: null;
    };
    expect(ping.id).toBe(2);
    expect(ping.result).toBeNull();

    ws.send(
      `${JSON.stringify({ id: 3, method: 'exec', params: { command: 'echo hello-serve' } })}\n`,
    );
    const execRes = (await reader.next()) as {
      id: number;
      result: { exitCode: number };
    };
    expect(execRes.id).toBe(3);
    expect(execRes.result.exitCode).toBe(0);

    ws.send(`${JSON.stringify({ method: 'shutdown', params: {} })}\n`);
    await waitClose(ws);
  });

  test('closes sockets with invalid, oversized, or missing init lines', async () => {
    const { handle } = await startServer(200);

    const bad = await openWs(handle.port);
    bad.send('{"init":false,"epoch":1}\n');
    await waitClose(bad);

    const big = await openWs(handle.port);
    big.send(`${'a'.repeat(4200)}\n`);
    await waitClose(big);

    const idle = await openWs(handle.port);
    await waitClose(idle, 1_000);
  });
});
