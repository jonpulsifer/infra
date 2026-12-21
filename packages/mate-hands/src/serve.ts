import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ServerWebSocket } from 'bun';
import type { Log } from './daemon.ts';

const INIT_MAX_BYTES = 4096;
const INIT_TIMEOUT_MS = 10_000;
const CLOSE_GRACE_MS = 2_000;

export interface ServeInit {
  readonly init: true;
  readonly epoch: number;
  readonly cwd?: string;
  readonly watchdogMs?: number;
}

export interface ServeOptions {
  readonly port: number;
  readonly healthPort: number;
  readonly cwd: string;
  readonly stateDir: string;
  readonly shell: string;
  readonly watchdogMs: number;
  readonly maxReadBytes: number;
  readonly log: Log;
  readonly host?: string;
  readonly initTimeoutMs?: number;
  readonly spawnCommand?: (init: ServeInit, args: string[]) => string[];
}

export interface ServeHandle {
  readonly port: number;
  readonly healthPort: number;
  close(): Promise<void>;
}

interface WsSession {
  child: ChildProcessWithoutNullStreams | null;
  initDone: boolean;
  pending: Buffer;
  timer: ReturnType<typeof setTimeout> | null;
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function parseInit(line: string): ServeInit | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.init !== true || !isPositiveInt(obj.epoch)) return null;
  if (obj.cwd !== undefined && (typeof obj.cwd !== 'string' || !obj.cwd)) {
    return null;
  }
  if (obj.watchdogMs !== undefined && !isPositiveInt(obj.watchdogMs)) {
    return null;
  }
  return {
    init: true,
    epoch: obj.epoch,
    ...(obj.cwd !== undefined ? { cwd: obj.cwd } : {}),
    ...(obj.watchdogMs !== undefined ? { watchdogMs: obj.watchdogMs } : {}),
  };
}

function defaultSpawnCommand(_init: ServeInit, args: string[]): string[] {
  const entry = process.argv[1] ?? '';
  if (
    entry &&
    !entry.startsWith('/$bunfs/') &&
    /\.(ts|js|mjs|cjs)$/.test(entry) &&
    existsSync(entry)
  ) {
    return [process.execPath, entry, ...args];
  }
  return [process.execPath, ...args];
}

function childArgs(init: ServeInit, options: ServeOptions): string[] {
  return [
    '--epoch',
    String(init.epoch),
    '--cwd',
    resolve(init.cwd ?? options.cwd),
    '--state-dir',
    options.stateDir,
    '--watchdog-ms',
    String(init.watchdogMs ?? options.watchdogMs),
    '--max-read-bytes',
    String(options.maxReadBytes),
    '--shell',
    options.shell,
  ];
}

function toBuffer(message: string | Buffer | Uint8Array): Buffer {
  if (typeof message === 'string') return Buffer.from(message, 'utf8');
  return Buffer.from(message.buffer, message.byteOffset, message.byteLength);
}

export async function runServe(options: ServeOptions): Promise<ServeHandle> {
  const host = options.host ?? '0.0.0.0';
  const initTimeoutMs = options.initTimeoutMs ?? INIT_TIMEOUT_MS;
  const children = new Set<ChildProcessWithoutNullStreams>();
  const sockets = new Set<ServerWebSocket<WsSession>>();
  let closing = false;

  const health = Bun.serve({
    hostname: host,
    port: options.healthPort,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === '/healthz') {
        return new Response('ok', {
          status: 200,
          headers: { 'content-type': 'text/plain; charset=utf-8' },
        });
      }
      return new Response('not found', { status: 404 });
    },
  });

  const safeClose = (ws: ServerWebSocket<WsSession>, code = 1000) => {
    try {
      ws.close(code);
    } catch {}
  };

  const startChild = (
    ws: ServerWebSocket<WsSession>,
    init: ServeInit,
    rest: Buffer,
  ) => {
    const args = childArgs(init, options);
    const command = (options.spawnCommand ?? defaultSpawnCommand)(init, args);
    const bin = command[0];
    if (!bin) {
      safeClose(ws, 1011);
      return;
    }
    const proc = spawn(bin, command.slice(1), {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    ws.data.child = proc;
    children.add(proc);

    proc.stderr.on('data', (chunk: Buffer) => {
      process.stderr.write(chunk);
    });

    proc.stdout.on('data', (chunk: Buffer) => {
      if (sockets.has(ws)) {
        try {
          ws.sendBinary(chunk);
        } catch {
          safeClose(ws, 1011);
        }
      }
    });

    proc.stdout.on('end', () => {
      safeClose(ws, 1000);
    });

    proc.on('error', (error) => {
      options.log.warn('mate-hands serve: child spawn failed', {
        error: String(error),
      });
      safeClose(ws, 1011);
    });

    proc.on('exit', () => {
      children.delete(proc);
      safeClose(ws, 1000);
    });

    proc.stdin.on('error', () => {
      safeClose(ws, 1011);
    });

    if (rest.length > 0 && !proc.stdin.destroyed) {
      proc.stdin.write(rest);
    }
  };

  const wsServer = Bun.serve<WsSession>({
    hostname: host,
    port: options.port,
    fetch(request, server) {
      if (new URL(request.url).pathname === '/healthz') {
        return new Response('ok', {
          status: 200,
          headers: { 'content-type': 'text/plain; charset=utf-8' },
        });
      }
      if (
        server.upgrade(request, {
          data: {
            child: null,
            initDone: false,
            pending: Buffer.alloc(0),
            timer: null,
          },
        })
      ) {
        return undefined;
      }
      return new Response('upgrade required', { status: 426 });
    },
    websocket: {
      open(ws) {
        if (closing) {
          safeClose(ws, 1001);
          return;
        }
        sockets.add(ws);
        const timer = setTimeout(() => {
          if (!ws.data.initDone) {
            options.log.warn('mate-hands serve: init timed out');
            safeClose(ws, 1008);
          }
        }, initTimeoutMs);
        timer.unref?.();
        ws.data.timer = timer;
      },
      message(ws, raw) {
        const chunk = toBuffer(raw);
        if (ws.data.initDone) {
          const proc = ws.data.child;
          if (proc && !proc.stdin.destroyed) {
            proc.stdin.write(chunk);
          }
          return;
        }
        ws.data.pending = Buffer.concat([ws.data.pending, chunk]);
        const newline = ws.data.pending.indexOf(0x0a);
        if (newline === -1) {
          if (ws.data.pending.length > INIT_MAX_BYTES) {
            options.log.warn('mate-hands serve: init line exceeded limit');
            safeClose(ws, 1009);
          }
          return;
        }
        if (newline > INIT_MAX_BYTES) {
          options.log.warn('mate-hands serve: init line exceeded limit');
          safeClose(ws, 1009);
          return;
        }
        const line = ws.data.pending
          .subarray(0, newline)
          .toString('utf8')
          .trim();
        const rest = Buffer.from(ws.data.pending.subarray(newline + 1));
        ws.data.pending = Buffer.alloc(0);
        if (ws.data.timer) {
          clearTimeout(ws.data.timer);
          ws.data.timer = null;
        }
        const init = parseInit(line);
        if (!init) {
          options.log.warn('mate-hands serve: invalid init line');
          safeClose(ws, 1008);
          return;
        }
        ws.data.initDone = true;
        startChild(ws, init, rest);
      },
      close(ws) {
        if (ws.data.timer) {
          clearTimeout(ws.data.timer);
          ws.data.timer = null;
        }
        sockets.delete(ws);
        const proc = ws.data.child;
        if (proc && proc.exitCode === null && proc.signalCode === null) {
          proc.kill('SIGTERM');
        }
      },
    },
  });

  const wsPort = wsServer.port ?? options.port;
  const healthPort = health.port ?? options.healthPort;

  options.log.info('mate-hands serve listening', {
    port: wsPort,
    healthPort,
  });

  return {
    port: wsPort,
    healthPort,
    async close(): Promise<void> {
      if (closing) return;
      closing = true;
      health.stop(true);
      for (const ws of sockets) safeClose(ws, 1001);
      wsServer.stop(true);
      for (const proc of children) {
        if (proc.exitCode === null && proc.signalCode === null) {
          proc.kill('SIGTERM');
        }
      }
      await Promise.race([
        Promise.all(
          [...children].map(
            (proc) =>
              new Promise<void>((resolveExit) => {
                if (proc.exitCode !== null || proc.signalCode !== null) {
                  resolveExit();
                  return;
                }
                proc.once('exit', () => resolveExit());
              }),
          ),
        ),
        Bun.sleep(CLOSE_GRACE_MS),
      ]);
      for (const proc of children) {
        if (proc.exitCode === null && proc.signalCode === null) {
          proc.kill('SIGKILL');
        }
      }
    },
  };
}
