import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { connect, type TLSSocket } from 'node:tls';
import type { ExecClose, ExecStream } from './kube.ts';

const MAX_RESPONSE_HEADERS = 16 * 1024;
const DEFAULT_TUNNEL_TIMEOUT_MS = 30_000;
const HEADER_END = Buffer.from('\r\n\r\n');

const CERT_BLOCK =
  /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g;
const KEY_BLOCK =
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g;

export interface SubstrateTunnelInit {
  readonly epoch: number;
  readonly cwd?: string;
  readonly watchdogMs?: number;
}

export interface SubstrateTunnelOptions {
  readonly routerAddr: string;
  readonly servername?: string;
  readonly caFile: string;
  readonly clientBundleFile: string;
  readonly atespace: string;
  readonly actor: string;
  readonly port: number;
  readonly init: SubstrateTunnelInit;
  readonly timeoutMs?: number;
  readonly rejectUnauthorized?: boolean;
}

export function splitHostPort(addr: string): { host: string; port: number } {
  const trimmed = addr.trim();
  if (trimmed.startsWith('[')) {
    const close = trimmed.indexOf(']');
    if (close === -1 || trimmed[close + 1] !== ':') {
      throw new Error(`invalid router address: ${addr}`);
    }
    const host = trimmed.slice(1, close);
    const port = Number.parseInt(trimmed.slice(close + 2), 10);
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`invalid router address: ${addr}`);
    }
    return { host, port };
  }
  const colon = trimmed.lastIndexOf(':');
  if (colon <= 0) throw new Error(`invalid router address: ${addr}`);
  const host = trimmed.slice(0, colon);
  const port = Number.parseInt(trimmed.slice(colon + 1), 10);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`invalid router address: ${addr}`);
  }
  return { host, port };
}

export function parseCredentialBundle(pem: string): {
  cert: string;
  key: string;
} {
  const certs = pem.match(CERT_BLOCK);
  const keys = pem.match(KEY_BLOCK);
  if (!certs?.length) {
    throw new Error('credential bundle contains no certificate');
  }
  if (!keys?.length) {
    throw new Error('credential bundle contains no private key');
  }
  return { cert: certs.join('\n'), key: keys[0]! };
}

function connectHandshake(
  opts: SubstrateTunnelOptions,
): Promise<{ socket: TLSSocket; leftover: Uint8Array }> {
  const { host, port } = splitHostPort(opts.routerAddr);
  const ca = readFileSync(opts.caFile);
  const { cert, key } = parseCredentialBundle(
    readFileSync(opts.clientBundleFile, 'utf8'),
  );
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TUNNEL_TIMEOUT_MS;
  const destination = `${opts.actor}:${opts.port}`;
  const targetHeader = `${opts.atespace}/${opts.actor}`;

  return new Promise((resolve, reject) => {
    let settled = false;
    let buffer = Buffer.alloc(0);

    const servername = opts.servername ?? host;
    const socket = connect({
      host,
      port,
      ca,
      cert,
      key,
      ...(isIP(servername) === 0 ? { servername } : {}),
      ALPNProtocols: ['http/1.1'],
      rejectUnauthorized: opts.rejectUnauthorized ?? true,
    });

    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeListener('data', onData);
      socket.removeListener('error', onError);
      socket.removeListener('close', onClose);
      socket.destroy();
      reject(error instanceof Error ? error : new Error(String(error)));
    };

    const timer = setTimeout(() => {
      fail(new Error(`tunnel CONNECT to ${targetHeader} timed out`));
    }, timeoutMs);

    const onError = (error: Error) => fail(error);
    const onClose = () =>
      fail(
        new Error(`tunnel closed before CONNECT response for ${targetHeader}`),
      );

    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf(HEADER_END);
      if (end === -1) {
        if (buffer.length > MAX_RESPONSE_HEADERS) {
          fail(new Error('router CONNECT response headers exceeded limit'));
        }
        return;
      }
      const headerText = buffer.subarray(0, end).toString('latin1');
      const leftover = new Uint8Array(buffer.subarray(end + HEADER_END.length));
      const statusLine = headerText.split('\r\n')[0] ?? '';
      const match = /^HTTP\/\d+\.\d+\s+(\d{3})(?:\s+(.*))?$/.exec(statusLine);
      const status = match ? Number.parseInt(match[1]!, 10) : 0;
      if (status < 200 || status >= 300) {
        fail(
          new Error(
            `router rejected CONNECT to ${targetHeader} (${destination}): ${statusLine || 'invalid response'}`,
          ),
        );
        return;
      }
      settled = true;
      clearTimeout(timer);
      socket.removeListener('data', onData);
      socket.removeListener('error', onError);
      socket.removeListener('close', onClose);
      resolve({ socket, leftover });
    };

    socket.once('error', onError);
    socket.once('close', onClose);
    socket.once('secureConnect', () => {
      socket.write(
        `CONNECT ${destination} HTTP/1.1\r\nHost: ${destination}\r\nate-target-actor: ${targetHeader}\r\n\r\n`,
      );
    });
    socket.on('data', onData);
  });
}

function wrapTlsSocket(socket: TLSSocket, leftover: Uint8Array): ExecStream {
  let resolveClosed!: (close: ExecClose) => void;
  let closedDone = false;
  const finish = (code: number, reason: string) => {
    if (closedDone) return;
    closedDone = true;
    resolveClosed({
      code,
      reason,
      status: {
        status: code === 1000 ? 'Success' : 'Failure',
        message: reason,
      },
    });
  };
  const closed = new Promise<ExecClose>((resolve) => {
    resolveClosed = resolve;
  });

  socket.once('error', (error) => finish(1006, error.message));
  socket.once('close', (hadError) => {
    finish(hadError ? 1006 : 1000, hadError ? 'socket error' : 'closed');
  });

  const stdout = new ReadableStream<Uint8Array>({
    start(controller) {
      if (leftover.length > 0) controller.enqueue(leftover);
      socket.on('data', (chunk: Buffer) => {
        try {
          controller.enqueue(new Uint8Array(chunk));
        } catch {}
      });
      socket.once('end', () => {
        try {
          controller.close();
        } catch {}
      });
      socket.once('error', (error) => {
        try {
          controller.error(error);
        } catch {}
      });
      socket.once('close', () => {
        try {
          controller.close();
        } catch {}
      });
    },
    cancel() {
      socket.destroy();
    },
  });

  const stdin = new WritableStream<Uint8Array>({
    write(chunk) {
      return new Promise<void>((resolve, reject) => {
        if (socket.destroyed) {
          reject(new Error('tunnel socket is closed'));
          return;
        }
        socket.write(chunk, (err) => {
          if (err) reject(err);
          else resolve();
        });
      });
    },
    close() {
      if (!socket.destroyed) socket.end();
    },
    abort() {
      socket.destroy();
    },
  });

  return {
    stdout,
    stdin,
    closed,
    close() {
      socket.destroy();
    },
  };
}

export async function openSubstrateTunnel(
  opts: SubstrateTunnelOptions,
): Promise<ExecStream> {
  const { socket, leftover } = await connectHandshake(opts);
  const initLine = `${JSON.stringify({
    init: true,
    epoch: opts.init.epoch,
    ...(opts.init.cwd !== undefined ? { cwd: opts.init.cwd } : {}),
    ...(opts.init.watchdogMs !== undefined
      ? { watchdogMs: opts.init.watchdogMs }
      : {}),
  })}\n`;
  socket.write(initLine);
  return wrapTlsSocket(socket, leftover);
}
