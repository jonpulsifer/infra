import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { PROTOCOL_VERSION } from '@repo/mate-hands/protocol';
import { Credentials } from '../src/credentials.ts';
import { EXECUTOR_BINARY } from '../src/executor.ts';
import type { ExecOptions, ExecStream } from '../src/kube.ts';
import { OPERATOR } from './executor-support.ts';
import { agentPair, identityPair } from './oldschool-peer.ts';
import { RecordingLog } from './support.ts';

const identity = identityPair('spiffe://oldschool.lolwtf.ca/crew/agent');
function fixture(exec: (opts: ExecOptions) => Promise<ExecStream>) {
  const creds = new Credentials({
    kube: { exec } as never,
    namespace: 'isolated',
    config: { crewBrokerShadow: true, turnTimeoutMs: 60000 } as never,
    log: new RecordingLog(),
  });
  const turn = creds.turn(OPERATOR, {
    identity: {
      kind: 'agent',
      email: 'coder@example.test',
      displayName: 'Coder',
      agentId: 'coder',
      createdByHuman: 'owner',
    },
  });
  const assignment = {
    turn,
    agent: 'coder',
    human: 'owner',
    sandbox: 'sb',
    pod: 'worker',
    claimUID: crypto.randomUUID(),
    workerUID: crypto.randomUUID(),
    podUID: crypto.randomUUID(),
  };
  const opts = {
    epoch: 37,
    container: 'harness',
    bundle: () => identity.ca.toString(),
    readAssignment: async () => assignment,
    current: () => assignment,
  };
  return { turn, assignment, opts };
}

test('credential-free probe interoperates with mate-hands TLS stdio', async () => {
  const dir = join(import.meta.dir, '../../../packages/mate-hands');
  const state = mkdtempSync(join(tmpdir(), 'crew-probe-'));
  const events: string[] = [];
  let stop: (() => void) | undefined;
  let exited: Promise<unknown> | undefined;
  const { turn, assignment, opts } = fixture(
    async ({ command, pod, namespace, container }) => {
      events.push('exec');
      expect({ command, pod, namespace, container }).toEqual({
        command: [EXECUTOR_BINARY, '--epoch', '37', '--tls-stdio'],
        pod: 'worker',
        namespace: 'isolated',
        container: 'harness',
      });
      const child = spawn(
        process.execPath,
        [
          '--preload',
          join(dir, 'test/identity.ts'),
          join(dir, 'src/main.ts'),
          ...command.slice(1),
          '--state-dir',
          state,
        ],
        {
          stdio: ['pipe', 'pipe', 'ignore', 'pipe'],
          env: { PATH: process.env.PATH, MATE_TEST_IDENTITY_PIPE: '1' },
        },
      );
      stop = () => {
        child.kill();
      };
      exited = once(child, 'exit');
      const { stdin, stdout } = child;
      if (!stdin || !stdout) throw Error('missing child stdio');
      const pipe = child.stdio[3];
      if (!(pipe instanceof Writable)) throw Error('missing identity pipe');
      pipe.end(
        JSON.stringify({
          cert: identity.worker.cert.toString(),
          key: identity.worker.key,
        }),
      );
      return {
        stdout: Readable.toWeb(stdout) as unknown as ExecStream['stdout'],
        stdin: Writable.toWeb(stdin) as ExecStream['stdin'],
        closed: exited.then(() => ({ code: 1000, reason: '', status: null })),
        close() {
          events.push('close');
          stdin.end();
        },
      };
    },
  );
  try {
    const result = await turn.probeCrewShadow({
      ...opts,
      async readAssignment() {
        events.push('read');
        return assignment;
      },
    });
    expect(result).toEqual({
      epoch: 37,
      protocol: PROTOCOL_VERSION,
      shadow: 'would-match',
    });
    expect(events).toEqual(['read', 'exec', 'read', 'read', 'close']);
    await expect(turn.probeCrewShadow(opts)).rejects.toThrow('unavailable');
    expect(turn.stamped).toBe(false);
  } finally {
    stop?.();
    await exited;
    rmSync(state, { recursive: true, force: true });
  }
}, 15000);

for (const scenario of ['socket', 'reassignment', 'stale', 'timeout'])
  test(`probe rejects ${scenario}`, async () => {
    const { server, raw } = agentPair(identity);
    const { turn, assignment, opts } = fixture(async () => raw);
    let greeted = false;
    server.once('data', (chunk) => {
      const { id } = JSON.parse(chunk.toString());
      greeted = true;
      server.write(
        `${JSON.stringify({ id, result: { protocol: PROTOCOL_VERSION, epoch: 37, watchdogMs: 30000, ...(scenario === 'socket' ? { credSocket: '' } : {}) } })}\n`,
      );
    });
    const moved = { ...assignment, podUID: crypto.randomUUID() };
    const result = turn.probeCrewShadow({
      ...opts,
      timeoutMs: scenario === 'timeout' ? 500 : 10000,
      async readAssignment() {
        if (greeted && scenario === 'timeout')
          return new Promise<never>(() => {});
        return greeted && scenario === 'reassignment' ? moved : assignment;
      },
      current: () => (scenario === 'stale' ? moved : assignment),
    });
    if (scenario === 'stale') expect((await result).shadow).toBe('deny');
    else
      await expect(result).rejects.toThrow(
        scenario === 'timeout'
          ? 'probe expired'
          : scenario === 'socket'
            ? 'credential socket'
            : 'assignment changed',
      );
    await raw.closed;
    expect(greeted).toBe(true);
  });

for (const scenario of ['seal', 'replace'])
  test(`probe fences ${scenario} after TLS before hello`, async () => {
    const { server, raw } = agentPair(identity);
    const { turn, assignment, opts } = fixture(async () => raw);
    let greeted = false;
    server.once('data', () => {
      greeted = true;
    });
    let reads = 0;
    const probe = turn.probeCrewShadow({
      ...opts,
      async readAssignment() {
        if (++reads === 1) return assignment;
        if (scenario === 'seal') {
          turn.seal();
          return new Promise<never>(() => {});
        }
        return { ...assignment, workerUID: crypto.randomUUID() };
      },
    });
    await expect(turn.probeCrewShadow(opts)).rejects.toThrow('unavailable');
    await expect(probe).rejects.toThrow(
      scenario === 'seal' ? 'probe expired' : 'assignment changed',
    );
    await raw.closed;
    expect(reads).toBe(2);
    expect(greeted).toBe(false);
  });

test('probe drains retired trust before hello', async () => {
  const { raw, server } = agentPair(identity);
  const { turn, assignment, opts } = fixture(async () => raw);
  let greeted = false;
  server.once('data', () => {
    greeted = true;
  });
  let reads = 0;
  await expect(
    turn.probeCrewShadow({
      ...opts,
      async readAssignment() {
        ++reads;
        return assignment;
      },
      bundle: () => (reads === 1 ? opts.bundle() : ''),
    }),
  ).rejects.toThrow('assignment changed');
  await raw.closed;
  expect(greeted).toBe(false);
});
