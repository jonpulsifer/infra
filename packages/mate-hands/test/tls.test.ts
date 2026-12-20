import { afterEach, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { connect } from 'node:tls';
import { PROTOCOL_VERSION } from '../src/protocol.ts';
import { pipePair } from '../src/tls.ts';
import { MAIN, removeScratch, scratch } from './support.ts';

afterEach(removeScratch);
test('TLS stdio permits probes but refuses commands and file access', async () => {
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
    const lines = createInterface({ input: client });
    const response = once(lines, 'line');
    client.write('{"id":1,"method":"hello","params":{}}\n');
    const [answer] = await response;
    expect(JSON.parse(answer).result).toMatchObject({
      epoch: 37,
      protocol: PROTOCOL_VERSION,
    });
    expect(JSON.parse(answer).result.credSocket).toBeUndefined();
    const path = `${scratch('stamp')}/.git-credentials`;
    const refused = once(lines, 'line');
    client.write(
      JSON.stringify({
        id: 2,
        method: 'writeFiles',
        params: {
          files: [{ path, content: 'marker', mode: 0o600 }],
          dirMode: 0o700,
        },
      }) + '\n',
    );
    expect(JSON.parse((await refused)[0])).toMatchObject({
      id: 2,
      error: { message: 'writeFiles disabled on TLS stdio' },
    });
    for (const [method, params] of [
      ['exec', { command: `touch '${path}'` }],
      ['readBinaryFile', { path }],
      ['reader.open', { path }],
      ['writeFile', { path, content: 'marker' }],
      ['previewRequest', {}],
    ] as const) {
      const reply = once(lines, 'line');
      client.write(`${JSON.stringify({ id: 3, method, params })}\n`);
      expect(JSON.parse((await reply)[0])).toMatchObject({
        id: 3,
        error: { message: `${method} disabled on TLS stdio` },
      });
    }
    const pong = once(lines, 'line');
    client.write('{"id":4,"method":"ping"}\n');
    expect(JSON.parse((await pong)[0])).toEqual({ id: 4, result: null });
    expect(await Bun.file(path).exists()).toBe(false);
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
