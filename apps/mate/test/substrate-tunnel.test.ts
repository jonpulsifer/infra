import { afterEach, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:tls';
import {
  openSubstrateTunnel,
  parseCredentialBundle,
  splitHostPort,
} from '../src/substrate-tunnel.ts';

const dirs: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const server = servers.pop()!;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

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
  test('splits host:port and parses credential bundles', () => {
    expect(splitHostPort('atenet-router.ate-system.svc:8444')).toEqual({
      host: 'atenet-router.ate-system.svc',
      port: 8444,
    });
    expect(splitHostPort('[::1]:8444')).toEqual({ host: '::1', port: 8444 });
    expect(() => splitHostPort('bad')).toThrow('invalid router address');
    expect(() => parseCredentialBundle('not pem')).toThrow('no certificate');
  });

  test('opens mTLS CONNECT tunnel, preserves leftover bytes, and sends init line', async () => {
    const fx = makeMtlsFixtures();
    let sawRequest = '';
    let sawInit = '';

    const server = createServer(
      {
        ca: fx.ca,
        key: fx.serverKey,
        cert: fx.serverCert,
        requestCert: true,
        rejectUnauthorized: true,
      },
      (socket) => {
        let buf = '';
        let upgraded = false;
        socket.on('data', (chunk) => {
          buf += chunk.toString('utf8');
          if (!upgraded) {
            const end = buf.indexOf('\r\n\r\n');
            if (end === -1) return;
            sawRequest = buf.slice(0, end);
            buf = buf.slice(end + 4);
            upgraded = true;
            socket.write(
              'HTTP/1.1 200 Connection Established\r\n\r\n{"hi":1}\n',
            );
            return;
          }
          const nl = buf.indexOf('\n');
          if (nl !== -1) {
            sawInit = buf.slice(0, nl);
            socket.write('{"echo":true}\n');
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

    expect(sawRequest).toContain('CONNECT crew-web-1234:9000 HTTP/1.1');
    expect(sawRequest).toContain('ate-target-actor: crew/crew-web-1234');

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
});
