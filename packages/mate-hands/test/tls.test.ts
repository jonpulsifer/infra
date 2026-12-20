import { afterEach, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { connect } from 'node:tls';
import { PROTOCOL_VERSION } from '../src/protocol.ts';
import { pipePair } from '../src/tls.ts';
import { MAIN, removeScratch, scratch } from './support.ts';

afterEach(removeScratch);
test('TLS stdio carries hello', async () => {
  const child = spawn(process.execPath, [
    '--preload',
    `${import.meta.dir}/identity.ts`,
    MAIN,
    '--epoch',
    '37',
    '--tls-stdio',
    '--state-dir',
    scratch('state'),
  ]);
  try {
    const [cert] = await once(createInterface({ input: child.stderr }), 'line');
    const socket = pipePair(child.stdout, child.stdin);
    const client = connect({
      socket,
      servername: 'localhost',
      ca: Buffer.from(cert, 'base64'),
    });
    await once(client, 'secureConnect');
    const response = once(createInterface({ input: client }), 'line');
    client.write('{"id":1,"method":"hello","params":{}}\n');
    const [answer] = await response;
    expect(JSON.parse(answer).result).toMatchObject({
      epoch: 37,
      protocol: PROTOCOL_VERSION,
    });
    const exited = once(child, 'exit');
    client.end();
    expect((await exited)[0]).toBe(0);
  } finally {
    child.kill();
  }
});

test('TLS stdio refuses plaintext before claiming state', async () => {
  const state = scratch('state');
  const child = Bun.spawn(
    [
      process.execPath,
      '--preload',
      `${import.meta.dir}/identity.ts`,
      MAIN,
      '--epoch',
      '37',
      '--tls-stdio',
      '--state-dir',
      state,
    ],
    { stdin: 'pipe', stderr: 'pipe', stdout: 'pipe' },
  );
  try {
    child.stdin.write('{"id":1,"method":"hello","params":{}}\n');
    child.stdin.end();
    expect(await child.exited).toBe(1);
    expect(await child.stderr.text()).toContain('TLS stdio setup failed');
    expect(await child.stdout.text()).not.toContain('protocol');
    expect([...new Bun.Glob('*').scanSync(state)]).toEqual([]);
  } finally {
    child.kill();
  }
});
