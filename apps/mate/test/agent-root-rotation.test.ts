import { expect, test } from 'bun:test';
import { PROTOCOL_VERSION } from '@repo/mate-hands/protocol';
import { authenticateAgent } from '../src/agent-tls.ts';
import { ExecutorClient } from '../src/executor.ts';
import { agentPair, identityPair } from './oldschool-peer.ts';
import { RecordingLog } from './support.ts';

const uri = 'spiffe://oldschool.lolwtf.ca/crew/agent';
type Identity = ReturnType<typeof identityPair>;

async function connect(identity: Identity, bundle: string) {
  const { raw, server } = agentPair(identity);
  let pending = '';
  server.on('data', (chunk) => {
    pending += chunk.toString();
    const lines = pending.split('\n');
    pending = lines.pop() ?? '';
    for (const line of lines) {
      const { id, method } = JSON.parse(line);
      const result =
        method === 'hello'
          ? {
              protocol: PROTOCOL_VERSION,
              epoch: 1,
              watchdogMs: 30000,
              limits: { maxRequestBytes: 4096 },
            }
          : null;
      server.write(`${JSON.stringify({ id, result })}\n`);
    }
  });
  const stream = await authenticateAgent(raw, bundle, 2000);
  const client = await ExecutorClient.connect(stream, {
    epoch: 1,
    log: new RecordingLog(),
  });
  return { client, stream };
}

async function denied(identity: Identity, bundle: string) {
  const { raw } = agentPair(identity);
  try {
    await expect(authenticateAgent(raw, bundle, 2000)).rejects.toThrow(
      'agent TLS closed',
    );
    await raw.closed;
  } finally {
    raw.close();
  }
}

test('executor root rollover refreshes trust on reconnect, not on established streams', async () => {
  const old = identityPair(uri);
  const next = identityPair(uri);
  const initial = old.ca.toString();
  const newOnly = next.ca.toString();
  const overlap = `${initial}\n${newOnly}`;
  const sessions: Awaited<ReturnType<typeof connect>>[] = [];
  async function open(identity: Identity, bundle: string) {
    const session = await connect(identity, bundle);
    sessions.push(session);
    await session.client.call('ping', {});
    return session;
  }
  try {
    const original = await open(old, initial);
    await denied(next, initial);
    const draining = await open(old, overlap);
    const replacement = await open(next, overlap);
    await denied(identityPair(uri), overlap);
    await denied(old, newOnly);
    await open(next, newOnly);
    for (const { client, stream } of [original, draining]) {
      await client.call('ping', {});
      await client.close();
      expect(stream.isCurrent()).toBe(false);
    }
    await replacement.client.call('ping', {});
    await denied(old, newOnly);
  } finally {
    for (const { client } of sessions) await client.close();
  }
}, 15000);
