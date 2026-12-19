import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { connect, createServer, type TLSSocket } from 'node:tls';

function certificate(san: string) {
  const key = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  }).privateKey.export({ type: 'pkcs8', format: 'pem' });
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
      '/CN=test',
      '-addext',
      `subjectAltName=${san}`,
    ],
    { input: key, stdio: ['pipe', 'pipe', 'ignore'] },
  );
  return { key, cert };
}

export async function withPeer(
  uri: string,
  run: (peer: TLSSocket) => Promise<void>,
) {
  const host = certificate('DNS:localhost');
  const worker = certificate(`URI:${uri}`);
  const server = createServer({
    ...host,
    ca: worker.cert,
    requestCert: true,
    rejectUnauthorized: true,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('missing address');
  const client = connect({
    ...worker,
    ca: host.cert,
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
      await run(peer);
    } finally {
      peer.destroy();
    }
  } finally {
    client.destroy();
    server.close();
  }
}
