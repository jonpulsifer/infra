import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { connect, type TLSSocket } from 'node:tls';
import type { ExecClose, ExecStream } from './kube.ts';

const MAX_RESPONSE_HEADERS = 16 * 1024;
const DEFAULT_TUNNEL_TIMEOUT_MS = 30_000;
const HEADER_END = Buffer.from('\r\n\r\n');
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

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

export function encodeClientFrame(opcode: number, payload: Uint8Array): Buffer {
  const len = payload.length;
  const mask = randomBytes(4);
  let headerLen = 2;
  if (len >= 126 && len <= 0xffff) headerLen = 4;
  else if (len > 0xffff) headerLen = 10;

  const frame = Buffer.allocUnsafe(headerLen + 4 + len);
  frame[0] = 0x80 | (opcode & 0x0f);
  if (len < 126) {
    frame[1] = 0x80 | len;
  } else if (len <= 0xffff) {
    frame[1] = 0x80 | 126;
    frame.writeUInt16BE(len, 2);
  } else {
    frame[1] = 0x80 | 127;
    frame.writeBigUInt64BE(BigInt(len), 2);
  }
  mask.copy(frame, headerLen);
  for (let i = 0; i < len; i++) {
    frame[headerLen + 4 + i] = payload[i]! ^ mask[i & 3]!;
  }
  return frame;
}

function readHttpHeaders(
  socket: TLSSocket,
  initial: Buffer,
  timeoutMs: number,
  label: string,
): Promise<{
  status: number;
  statusLine: string;
  headers: Map<string, string>;
  leftover: Buffer;
}> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let buffer = initial;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeListener('data', onData);
      socket.removeListener('error', onError);
      socket.removeListener('close', onClose);
      fn();
    };

    const fail = (error: unknown) => {
      finish(() => {
        socket.destroy();
        reject(error instanceof Error ? error : new Error(String(error)));
      });
    };

    const tryParse = (): boolean => {
      const end = buffer.indexOf(HEADER_END);
      if (end === -1) {
        if (buffer.length > MAX_RESPONSE_HEADERS) {
          fail(new Error(`${label} response headers exceeded limit`));
          return true;
        }
        return false;
      }
      const headerText = buffer.subarray(0, end).toString('latin1');
      const leftover = Buffer.from(buffer.subarray(end + HEADER_END.length));
      const lines = headerText.split('\r\n');
      const statusLine = lines[0] ?? '';
      const match = /^HTTP\/\d+\.\d+\s+(\d{3})(?:\s+(.*))?$/.exec(statusLine);
      const status = match ? Number.parseInt(match[1]!, 10) : 0;
      const headers = new Map<string, string>();
      for (const line of lines.slice(1)) {
        const colon = line.indexOf(':');
        if (colon === -1) continue;
        headers.set(
          line.slice(0, colon).trim().toLowerCase(),
          line.slice(colon + 1).trim(),
        );
      }
      finish(() => resolve({ status, statusLine, headers, leftover }));
      return true;
    };

    const timer = setTimeout(() => {
      fail(new Error(`${label} timed out`));
    }, timeoutMs);

    const onError = (error: Error) => fail(error);
    const onClose = () => fail(new Error(`tunnel closed during ${label}`));
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      tryParse();
    };

    socket.once('error', onError);
    socket.once('close', onClose);
    if (!tryParse()) socket.on('data', onData);
  });
}

async function connectHandshake(
  opts: SubstrateTunnelOptions,
): Promise<{ socket: TLSSocket; leftover: Buffer }> {
  const { host, port } = splitHostPort(opts.routerAddr);
  const ca = readFileSync(opts.caFile);
  const { cert, key } = parseCredentialBundle(
    readFileSync(opts.clientBundleFile, 'utf8'),
  );
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TUNNEL_TIMEOUT_MS;
  const destination = `${opts.actor}:${opts.port}`;
  const targetHeader = `${opts.atespace}/${opts.actor}`;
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

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`tunnel TLS handshake to ${targetHeader} timed out`));
    }, timeoutMs);
    const onError = (error: Error) => {
      clearTimeout(timer);
      socket.removeListener('secureConnect', onConnect);
      socket.destroy();
      reject(error);
    };
    const onConnect = () => {
      clearTimeout(timer);
      socket.removeListener('error', onError);
      resolve();
    };
    socket.once('error', onError);
    socket.once('secureConnect', onConnect);
  });

  socket.write(
    `CONNECT ${destination} HTTP/1.1\r\nHost: ${destination}\r\nate-target-actor: ${targetHeader}\r\n\r\n`,
  );
  const connectResp = await readHttpHeaders(
    socket,
    Buffer.alloc(0),
    timeoutMs,
    `CONNECT to ${targetHeader}`,
  );
  if (connectResp.status < 200 || connectResp.status >= 300) {
    socket.destroy();
    throw new Error(
      `router rejected CONNECT to ${targetHeader} (${destination}): ${connectResp.statusLine || 'invalid response'}`,
    );
  }

  const wsKey = randomBytes(16).toString('base64');
  const expectedAccept = createHash('sha1')
    .update(wsKey + WS_GUID)
    .digest('base64');
  socket.write(
    `GET / HTTP/1.1\r\nHost: ${destination}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${wsKey}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
  );
  const wsResp = await readHttpHeaders(
    socket,
    connectResp.leftover,
    timeoutMs,
    `WebSocket upgrade to ${targetHeader}`,
  );
  if (wsResp.status !== 101) {
    socket.destroy();
    throw new Error(
      `WebSocket upgrade rejected for ${targetHeader}: ${wsResp.statusLine || 'invalid response'}`,
    );
  }
  const accept = wsResp.headers.get('sec-websocket-accept');
  if (accept !== expectedAccept) {
    socket.destroy();
    throw new Error(
      `WebSocket upgrade returned invalid Sec-WebSocket-Accept for ${targetHeader}`,
    );
  }

  return { socket, leftover: wsResp.leftover };
}

function wrapWebSocket(socket: TLSSocket, leftover: Buffer): ExecStream {
  let resolveClosed!: (close: ExecClose) => void;
  let closedDone = false;
  let peerClosed = false;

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
    finish(
      peerClosed ? 1000 : hadError ? 1006 : 1000,
      peerClosed ? 'closed' : hadError ? 'socket error' : 'closed',
    );
  });

  const stdout = new ReadableStream<Uint8Array>({
    start(controller) {
      let buffer = leftover;
      let streamClosed = false;

      const closeStdout = () => {
        if (streamClosed) return;
        streamClosed = true;
        try {
          controller.close();
        } catch {}
      };

      const failStdout = (error: unknown) => {
        if (streamClosed) return;
        streamClosed = true;
        try {
          controller.error(error);
        } catch {}
      };

      const drain = () => {
        while (buffer.length >= 2) {
          const b0 = buffer[0]!;
          const b1 = buffer[1]!;
          const opcode = b0 & 0x0f;
          const masked = (b1 & 0x80) !== 0;
          let payloadLen = b1 & 0x7f;
          let offset = 2;

          if (payloadLen === 126) {
            if (buffer.length < 4) return;
            payloadLen = buffer.readUInt16BE(2);
            offset = 4;
          } else if (payloadLen === 127) {
            if (buffer.length < 10) return;
            const big = buffer.readBigUInt64BE(2);
            if (big > BigInt(Number.MAX_SAFE_INTEGER)) {
              failStdout(new Error('WebSocket frame too large'));
              socket.destroy();
              return;
            }
            payloadLen = Number(big);
            offset = 10;
          }

          const maskLen = masked ? 4 : 0;
          if (buffer.length < offset + maskLen + payloadLen) return;

          const payload = Buffer.from(
            buffer.subarray(offset + maskLen, offset + maskLen + payloadLen),
          );
          if (masked) {
            const maskKey = buffer.subarray(offset, offset + 4);
            for (let i = 0; i < payload.length; i++) {
              payload[i] = payload[i]! ^ maskKey[i & 3]!;
            }
          }
          buffer = Buffer.from(buffer.subarray(offset + maskLen + payloadLen));

          if (opcode === 0x0 || opcode === 0x1 || opcode === 0x2) {
            if (payload.length > 0 && !streamClosed) {
              try {
                controller.enqueue(new Uint8Array(payload));
              } catch {}
            }
          } else if (opcode === 0x8) {
            peerClosed = true;
            closeStdout();
            if (!socket.destroyed) socket.end();
            return;
          } else if (opcode === 0x9) {
            if (!socket.destroyed)
              socket.write(encodeClientFrame(0x0a, payload));
          }
        }
      };

      drain();
      socket.on('data', (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk]);
        drain();
      });
      socket.once('end', closeStdout);
      socket.once('error', failStdout);
      socket.once('close', closeStdout);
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
        socket.write(encodeClientFrame(0x02, chunk), (err) => {
          if (err) reject(err);
          else resolve();
        });
      });
    },
    close() {
      if (!socket.destroyed) {
        socket.write(encodeClientFrame(0x08, Buffer.alloc(0)));
        socket.end();
      }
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
  const initLine = Buffer.from(
    `${JSON.stringify({
      init: true,
      epoch: opts.init.epoch,
      ...(opts.init.cwd !== undefined ? { cwd: opts.init.cwd } : {}),
      ...(opts.init.watchdogMs !== undefined
        ? { watchdogMs: opts.init.watchdogMs }
        : {}),
    })}\n`,
    'utf8',
  );
  socket.write(encodeClientFrame(0x02, initLine));
  return wrapWebSocket(socket, leftover);
}
