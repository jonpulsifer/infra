import { afterEach, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:tls';
import {
  encodeClientFrame,
  openSubstrateTunnel,
  parseCredentialBundle,
  splitHostPort,
} from '../src/substrate-tunnel.ts';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

const dirs: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const server = servers.pop()!;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function serverFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  if (len < 126) {
    return Buffer.concat([Buffer.from([0x80 | opcode, len]), payload]);
  }
  const hdr = Buffer.alloc(4);
  hdr[0] = 0x80 | opcode;
  hdr[1] = 126;
  hdr.writeUInt16BE(len, 2);
  return Buffer.concat([hdr, payload]);
}

function readClientFrame(
  buf: Buffer,
): { opcode: number; payload: Buffer; rest: Buffer } | null {
  if (buf.length < 2) return null;
  const opcode = buf[0]! & 0x0f;
  const masked = (buf[1]! & 0x80) !== 0;
  let len = buf[1]! & 0x7f;
  let offset = 2;
  if (len === 126) {
    if (buf.length < 4) return null;
    len = buf.readUInt16BE(2);
    offset = 4;
  }
  const maskLen = masked ? 4 : 0;
  if (buf.length < offset + maskLen + len) return null;
  const payload = Buffer.from(
    buf.subarray(offset + maskLen, offset + maskLen + len),
  );
  if (masked) {
    const mask = buf.subarray(offset, offset + 4);
    for (let i = 0; i < payload.length; i++) {
      payload[i] = payload[i]! ^ mask[i & 3]!;
    }
  }
  return {
    opcode,
    payload,
    rest: Buffer.from(buf.subarray(offset + maskLen + len)),
  };
}

function makeMtlsFixtures() {
  const dir = mkdtempSync(join(tmpdir(), 'substrate-tunnel-test-'));
  dirs.push(dir);
  execFileSync('openssl', [
    'req',
    '-x509',
    '-newkey',
    'ec',
    '-pkeyopt',
    'ec_paramgen_curve:P-256',
    '-nodes',
    '-keyout',
    join(dir, 'ca.key'),
    '-out',
    join(dir, 'ca.crt'),
    '-subj',
    '/CN=test-ca',
    '-days',
    '1',
  ]);
  const sign = (name: string, san: string) => {
    const ext = join(dir, `${name}.cnf`);
    writeFileSync(ext, `subjectAltName=${san}\n`);
    execFileSync('openssl', [
      'req',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:P-256',
      '-nodes',
      '-keyout',
      join(dir, `${name}.key`),
      '-out',
      join(dir, `${name}.csr`),
      '-subj',
      `/CN=${name}`,
    ]);
    execFileSync('openssl', [
      'x509',
      '-req',
      '-in',
      join(dir, `${name}.csr`),
      '-CA',
      join(dir, 'ca.crt'),
      '-CAkey',
      join(dir, 'ca.key'),
      '-CAcreateserial',
      '-out',
      join(dir, `${name}.crt`),
      '-days',
      '1',
      '-extfile',
      ext,
    ]);
  };
  sign('server', 'DNS:localhost,IP:127.0.0.1');
  sign('client', 'URI:spiffe://cluster.local/ns/mate/sa/mate');
  const clientBundleFile = join(dir, 'bundle.pem');
  writeFileSync(
    clientBundleFile,
    `${readFileSync(join(dir, 'client.crt'), 'utf8')}\n${readFileSync(join(dir, 'client.key'), 'utf8')}\n`,
  );
  return {
    caFile: join(dir, 'ca.crt'),
    ca: readFileSync(join(dir, 'ca.crt')),
    serverKey: readFileSync(join(dir, 'server.key')),
    serverCert: readFileSync(join(dir, 'server.crt')),
    clientBundleFile,
  };
}

describe('substrate-tunnel', () => {
  test('splits host:port, parses credential bundles, and masks client frames', () => {
    expect(splitHostPort('atenet-router.ate-system.svc:8444')).toEqual({
      host: 'atenet-router.ate-system.svc',
      port: 8444,
    });
    expect(splitHostPort('[::1]:8444')).toEqual({ host: '::1', port: 8444 });
    expect(() => splitHostPort('bad')).toThrow('invalid router address');
    expect(() => parseCredentialBundle('not pem')).toThrow('no certificate');

    const encoded = encodeClientFrame(0x02, Buffer.from('hello'));
    const decoded = readClientFrame(encoded);
    expect(decoded?.opcode).toBe(0x02);
    expect(decoded?.payload.toString('utf8')).toBe('hello');
  });

  test('opens mTLS CONNECT + WebSocket tunnel, handles leftover frames and ping/pong, and sends init', async () => {
    const fx = makeMtlsFixtures();
    let sawConnect = '';
    let sawInit = '';
    let sawPong = false;

    const server = createServer(
      {
        ca: fx.ca,
        key: fx.serverKey,
        cert: fx.serverCert,
        requestCert: true,
        rejectUnauthorized: true,
      },
      (socket) => {
        let buf: Buffer = Buffer.alloc(0);
        let stage: 'connect' | 'ws-upgrade' | 'ws' = 'connect';
        socket.on('data', (chunk) => {
          const data = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
          buf = Buffer.concat([buf, data]);
          if (stage === 'connect') {
            const end = buf.indexOf('\r\n\r\n');
            if (end === -1) return;
            sawConnect = buf.subarray(0, end).toString('latin1');
            buf = Buffer.from(buf.subarray(end + 4));
            stage = 'ws-upgrade';
            socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
            return;
          }
          if (stage === 'ws-upgrade') {
            const end = buf.indexOf('\r\n\r\n');
            if (end === -1) return;
            const req = buf.subarray(0, end).toString('latin1');
            buf = Buffer.from(buf.subarray(end + 4));
            const match = /^sec-websocket-key:\s*(.+)$/im.exec(req);
            const key = match?.[1]?.trim() ?? '';
            const accept = createHash('sha1')
              .update(key + WS_GUID)
              .digest('base64');
            stage = 'ws';
            socket.write(
              Buffer.concat([
                Buffer.from(
                  `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
                ),
                serverFrame(0x02, Buffer.from('{"hi":1}\n')),
                serverFrame(0x09, Buffer.from('ping-1')),
              ]),
            );
            return;
          }
          while (true) {
            const frame = readClientFrame(buf);
            if (!frame) break;
            buf = frame.rest;
            if (
              frame.opcode === 0x0a &&
              frame.payload.toString('utf8') === 'ping-1'
            ) {
              sawPong = true;
            } else if (frame.opcode === 0x02) {
              sawInit = frame.payload.toString('utf8').trim();
              socket.write(serverFrame(0x02, Buffer.from('{"echo":true}\n')));
            }
          }
        });
      },
    );
    servers.push(server);
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    const stream = await openSubstrateTunnel({
      routerAddr: `127.0.0.1:${port}`,
      caFile: fx.caFile,
      clientBundleFile: fx.clientBundleFile,
      atespace: 'crew',
      actor: 'crew-web-1234',
      port: 9000,
      init: { epoch: 99, cwd: '/workspace' },
    });

    expect(sawConnect).toContain('CONNECT crew-web-1234:9000 HTTP/1.1');
    expect(sawConnect).toContain('ate-target-actor: crew/crew-web-1234');

    const reader = stream.stdout.getReader();
    const decoder = new TextDecoder();
    const first = await reader.read();
    expect(decoder.decode(first.value)).toBe('{"hi":1}\n');
    const second = await reader.read();
    expect(decoder.decode(second.value)).toBe('{"echo":true}\n');
    expect(JSON.parse(sawInit)).toEqual({
      init: true,
      epoch: 99,
      cwd: '/workspace',
    });
    expect(sawPong).toBe(true);
    reader.releaseLock();
    stream.close();
    await stream.closed;
  });

  test('rejects non-2xx CONNECT responses', async () => {
    const fx = makeMtlsFixtures();
    const server = createServer(
      {
        ca: fx.ca,
        key: fx.serverKey,
        cert: fx.serverCert,
        requestCert: true,
        rejectUnauthorized: true,
      },
      (socket) => {
        socket.once('data', () => {
          socket.write('HTTP/1.1 404 Not Found\r\n\r\nno actor');
          socket.end();
        });
      },
    );
    servers.push(server);
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    await expect(
      openSubstrateTunnel({
        routerAddr: `127.0.0.1:${port}`,
        caFile: fx.caFile,
        clientBundleFile: fx.clientBundleFile,
        atespace: 'crew',
        actor: 'missing',
        port: 9000,
        init: { epoch: 1 },
      }),
    ).rejects.toThrow('404 Not Found');
  });

  test('rejects non-101 WebSocket upgrade responses', async () => {
    const fx = makeMtlsFixtures();
    const server = createServer(
      {
        ca: fx.ca,
        key: fx.serverKey,
        cert: fx.serverCert,
        requestCert: true,
        rejectUnauthorized: true,
      },
      (socket) => {
        let stage = 0;
        socket.on('data', () => {
          if (stage === 0) {
            stage = 1;
            socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          } else {
            socket.write('HTTP/1.1 400 Bad Request\r\n\r\nno upgrade');
            socket.end();
          }
        });
      },
    );
    servers.push(server);
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    await expect(
      openSubstrateTunnel({
        routerAddr: `127.0.0.1:${port}`,
        caFile: fx.caFile,
        clientBundleFile: fx.clientBundleFile,
        atespace: 'crew',
        actor: 'crew-web-1234',
        port: 9000,
        init: { epoch: 1 },
      }),
    ).rejects.toThrow('400 Bad Request');
  });
});
