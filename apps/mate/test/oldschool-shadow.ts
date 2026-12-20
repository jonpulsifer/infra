import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { TLSSocket } from 'node:tls';
import type { TurnCredentials } from '../src/credentials.ts';
import { liveAssignment, offsite, withLivePeer } from './oldschool-live.ts';

export const agentURI = 'spiffe://oldschool.lolwtf.ca/crew/agent';
type Assignment = ReturnType<typeof liveAssignment>;
type Owner = { human: string; agent: string; turn: TurnCredentials };
type Observe = (
  decide: (peer: TLSSocket) => 'would-match' | 'deny',
  peer: TLSSocket,
) => Promise<void>;

// Only the controller's direct transport supplies the socket, never the worker.
export function shadowSession(
  owner: Owner,
  current: () => Owner | undefined,
  read: () => Assignment,
  forward: (
    assignment: Assignment,
    run: (peer: TLSSocket) => Promise<void>,
  ) => Promise<void>,
  observe: Observe,
) {
  const { human, agent, turn } = owner;
  const before = read();
  const {
    claimUID,
    workerUID,
    uid,
    target: { pod, sandbox },
  } = before;
  const unchanged = (a: Assignment) =>
    a.claimUID === claimUID &&
    a.workerUID === workerUID &&
    a.uid === uid &&
    a.target.pod === pod &&
    a.target.sandbox === sandbox;
  return forward(before, async (bound) => {
    let active = true;
    try {
      await observe((peer) => {
        try {
          if (
            claimUID &&
            workerUID &&
            uid &&
            pod &&
            sandbox &&
            active &&
            bound === peer &&
            unchanged(read())
          ) {
            const now = current();
            if (
              human.trim() &&
              agent.trim() &&
              now?.human === human &&
              now.agent === agent &&
              now.turn === turn &&
              turn.isSealed === false &&
              !peer.destroyed &&
              peer.authorized === true &&
              peer.getPeerCertificate().subjectaltname === `URI:${agentURI}`
            )
              return 'would-match';
          }
        } catch {}
        active = false;
        return 'deny';
      }, bound);
    } finally {
      active = false;
    }
  });
}

async function direct(
  assignment: Assignment,
  run: (peer: TLSSocket) => Promise<void>,
) {
  const child = spawn(
    'kubectl',
    [
      '--context',
      'offsite',
      '-n',
      'spire-smoke',
      'port-forward',
      '--address',
      '127.0.0.1',
      `pod/${assignment.target.pod}`,
      ':8443',
    ],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  );
  const lines = createInterface({ input: child.stdout });
  const timeout = setTimeout(() => child.kill('SIGKILL'), 60000);
  try {
    const port = await new Promise<number>((resolve, reject) => {
      const fail = () => reject(new Error('Direct forward unavailable'));
      child.once('error', fail);
      child.once('exit', fail);
      lines.once('line', (line) => {
        const m = /^Forwarding from 127\.0\.0\.1:(\d+) -> 8443$/.exec(line);
        if (m) resolve(Number(m[1]));
        else fail();
      });
    });
    await withLivePeer({ ...assignment, port, uri: agentURI }, async (peer) => {
      if (child.exitCode !== null || child.signalCode !== null || child.killed)
        throw new Error('Forward closed');
      await run(peer);
    });
  } finally {
    clearTimeout(timeout);
    lines.close();
    child.kill('SIGKILL');
  }
}
export function liveShadow(
  claim: string,
  owner: Owner,
  current: () => Owner | undefined,
  observe: Observe,
) {
  if (!claim) throw new Error('Expected claim required');
  return shadowSession(
    owner,
    current,
    () => liveAssignment(offsite, claim),
    direct,
    observe,
  );
}
