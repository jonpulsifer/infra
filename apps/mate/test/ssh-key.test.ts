import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opensshKey } from '../src/ssh-key.ts';

test('rejects non-OpenSSH input', () => {
  expect(() => opensshKey('ssh-rsa AAAA')).toThrow('OpenSSH private key');
});

test.if(Boolean(Bun.which('ssh-keygen')))(
  'passes through RSA identities and rejects other algorithms',
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'ssh-key-'));
    try {
      const rsa = join(dir, 'id_rsa');
      const other = join(dir, 'other');
      for (const [kind, path] of [
        ['rsa', rsa],
        ['ed25519', other],
      ] as const) {
        expect(
          Bun.spawnSync(['ssh-keygen', '-q', '-t', kind, '-N', '', '-f', path])
            .exitCode,
        ).toBe(0);
      }
      const key = readFileSync(rsa, 'utf8');
      expect(opensshKey(key.replaceAll('\n', '\r\n'))).toBe(key);
      writeFileSync(rsa, opensshKey(key), { mode: 0o600 });
      expect(Bun.spawnSync(['ssh-keygen', '-y', '-f', rsa]).exitCode).toBe(0);
      expect(() => opensshKey(readFileSync(other, 'utf8'))).toThrow('RSA');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
