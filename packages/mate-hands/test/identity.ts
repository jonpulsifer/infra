import { mock } from 'bun:test';
import * as fs from 'node:fs';

function localhost() {
  const result = Bun.spawnSync(
    [
      'openssl',
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:P-256',
      '-nodes',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=DNS:localhost',
      '-days',
      '1',
      '-keyout',
      '-',
      '-out',
      '-',
    ],
    { stderr: 'ignore' },
  );
  const pem = result.stdout.toString();
  const cert = pem.match(
    /-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----/,
  )?.[0];
  if (!cert) throw Error('fixture failed');
  return { cert, key: pem.replace(cert, '') };
}
function fromPipe(): { cert: string; key: string } {
  try {
    return JSON.parse(fs.readFileSync(3, 'utf8'));
  } catch {
    throw Error('fixture pipe failed');
  }
}
const { cert, key } =
  process.env.MATE_TEST_IDENTITY_PIPE === '1' ? fromPipe() : localhost();
if (process.env.MATE_TEST_IDENTITY_PIPE !== '1')
  process.stderr.write(`${Buffer.from(cert).toString('base64')}\n`);
const read = fs.readFileSync;
mock.module('node:fs', () => ({
  ...fs,
  readFileSync: (path: string) =>
    path === '/run/mate-hands/tls/tls.crt'
      ? cert
      : path === '/run/mate-hands/tls/tls.key'
        ? key
        : read(path),
}));
