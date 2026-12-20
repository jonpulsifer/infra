import { expect, setSystemTime, test } from 'bun:test';
import { PROTOCOL_VERSION } from '@repo/mate-hands/protocol';
import { identityPair, agentPair as pair } from '../test/oldschool-peer.ts';
import { RecordingLog } from '../test/support.ts';
import { authenticateAgent, verifiedAgent } from './agent-tls.ts';
import { ExecutorClient } from './executor.ts';

const uri = 'spiffe://oldschool.lolwtf.ca/crew/agent';
const valid = identityPair(uri);

test('executor hello and ping use the authenticated stream', async () => {
  const { raw, server } = pair(valid);
  const methods: string[] = [];
  let pending = '';
  server.on('data', (chunk) => {
    pending += chunk.toString();
    const lines = pending.split('\n');
    pending = lines.pop() ?? '';
    for (const line of lines) {
      const { id, method } = JSON.parse(line);
      methods.push(method);
      server.write(
        `${JSON.stringify({ id, result: method === 'hello' ? { protocol: PROTOCOL_VERSION, epoch: 1, watchdogMs: 30000, limits: { maxRequestBytes: 4096 } } : null })}\n`,
      );
    }
  });
  const stream = await authenticateAgent(raw, valid.ca.toString(), 1000);
  expect(verifiedAgent(stream)).toBe(true);
  expect(verifiedAgent({ ...stream })).toBe(false);
  const client = await ExecutorClient.connect(stream, {
    epoch: 1,
    log: new RecordingLog(),
  });
  await client.call('ping', {});
  expect(methods).toEqual(['hello', 'ping']);
  expect(stream.isCurrent()).toBe(true);
  raw.close();
  await client.closed;
  expect(stream.isCurrent()).toBe(false);
});
for (const name of ['wrong URI', 'extra SAN', 'other issuer', 'empty bundle'])
  test(name, async () => {
    const credentials =
      name === 'wrong URI'
        ? identityPair(`${uri}/other`)
        : name === 'extra SAN'
          ? identityPair(`${uri},DNS:localhost`)
          : valid;
    const { raw } = pair(credentials);
    const ca =
      name === 'empty bundle'
        ? ''
        : name === 'other issuer'
          ? identityPair(uri).ca.toString()
          : credentials.ca.toString();
    await expect(authenticateAgent(raw, ca, 1000)).rejects.toThrow(
      'agent TLS closed',
    );
    await raw.closed;
  });
test('silent peer times out', async () => {
  const { raw } = pair(valid);
  await expect(
    authenticateAgent(
      { ...raw, stdout: new ReadableStream() },
      valid.ca.toString(),
      20,
    ),
  ).rejects.toThrow('timeout');
  await raw.closed;
});
test('expiry invalidates the stream before another write', async () => {
  const { raw } = pair(valid);
  const stream = await authenticateAgent(raw, valid.ca.toString());
  try {
    setSystemTime(new Date(stream.expiresAt));
    await expect(
      stream.stdin.getWriter().write(new Uint8Array([1])),
    ).rejects.toThrow('closed');
    expect((await stream.closed).reason).toBe('agent TLS expired');
  } finally {
    setSystemTime();
    stream.close();
  }
});
test('raw close interrupts handshake', async () => {
  const { raw } = pair(valid);
  const connecting = authenticateAgent(raw, valid.ca.toString());
  raw.close();
  await expect(connecting).rejects.toThrow('agent TLS closed');
});
test('idle expiry closes without application traffic', async () => {
  const { raw } = pair(valid);
  const stream = await authenticateAgent(raw, valid.ca.toString());
  try {
    setSystemTime(new Date(stream.expiresAt));
    expect((await stream.closed).reason).toBe('agent TLS expired');
    await raw.closed;
  } finally {
    setSystemTime();
    stream.close();
  }
});
