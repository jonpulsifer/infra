import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { connect, createServer, TLSSocket } from 'node:tls';

function certificate(san: string, issuer?: { key: string; cert: Buffer }) {
  const key = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  })
    .privateKey.export({ type: 'pkcs8', format: 'pem' })
    .toString();
  if (issuer) {
    const cert = execFileSync(
      'bash',
      [
        '-c',
        `set -eu
      read -r -d '|' ca
      read -r -d '|' signer
      read -r -d '|' leaf
      openssl req -new -days 1 -subj /CN=peer -key <(printf '%s' "$leaf") -CA <(printf '%s' "$ca") -CAkey <(printf '%s' "$signer") -addext basicConstraints=critical,CA:FALSE -addext "subjectAltName=$1"`,
        'issue',
        san,
      ],
      {
        input: [issuer.cert, issuer.key, key, ''].join('|'),
        stdio: ['pipe', 'pipe', 'ignore'],
      },
    );
    return { key, cert };
  }
  const cert = execFileSync(
    'openssl',
    [
      'req',
      '-new',
      '-x509',
      '-key',
      '/dev/stdin',
      '-days',
      '1',
      '-subj',
      `/CN=${crypto.randomUUID()}`,
      '-addext',
      'basicConstraints=critical,CA:TRUE',
      '-addext',
      `subjectAltName=${san}`,
    ],
    { input: key, stdio: ['pipe', 'pipe', 'ignore'] },
  );
  return { key, cert };
}

export async function withPeer(
  uri: string,
  run: (peer: TLSSocket, client: TLSSocket) => Promise<void>,
  rotation?: {
    host: ReturnType<typeof certificate>;
    worker: ReturnType<typeof certificate>;
    ca: Buffer[];
  },
) {
  const host = rotation?.host ?? certificate('DNS:localhost');
  const worker = rotation?.worker ?? certificate(`URI:${uri}`);
  const server = createServer({
    ...host,
    ca: rotation?.ca ?? worker.cert,
    requestCert: true,
    rejectUnauthorized: true,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('missing address');
  const client = connect({
    ...worker,
    ca: rotation?.ca ?? host.cert,
    host: '127.0.0.1',
    port: addr.port,
    servername: 'localhost',
    rejectUnauthorized: true,
  });
  try {
    const [peer] = await Promise.race([
      once(server, 'secureConnection'),
      once(client, 'error').then(([err]) => {
        throw err;
      }),
      once(server, 'tlsClientError').then(([err]) => {
        throw err;
      }),
    ]);
    try {
      if (!peer.authorized || !client.authorized)
        throw new Error('unverified peer');
      await run(peer, client);
    } finally {
      peer.destroy();
    }
  } finally {
    client.destroy();
    server.close();
  }
}
export function identityPair(uri: string) {
  const root = certificate('DNS:issuer.test');
  return {
    ca: root.cert,
    host: certificate('DNS:localhost', root),
    worker: certificate(`URI:${uri}`, root),
  };
}

import { Duplex } from 'node:stream';
import type { ReadableStream as NodeReadable } from 'node:stream/web';
import type { ExecClose, ExecStream } from '../src/kube.ts';
export function agentPair(credentials: ReturnType<typeof identityPair>) {
  const input = new TransformStream<Uint8Array, Uint8Array>();
  const output = new TransformStream<Uint8Array, Uint8Array>();
  const server = new TLSSocket(
    Duplex.fromWeb({
      readable: input.readable as unknown as NodeReadable<Uint8Array>,
      writable: output.writable,
    }),
    { isServer: true, ...credentials.worker },
  );
  server.on('error', () => server.destroy());
  const closed = Promise.withResolvers<ExecClose>();
  const raw: ExecStream = {
    stdout: output.readable,
    stdin: input.writable,
    closed: closed.promise,
    close() {
      server.destroy();
      closed.resolve({ code: 1000, reason: '', status: null });
    },
  };
  return { raw, server };
}
