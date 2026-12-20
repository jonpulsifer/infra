import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { connect, type TLSSocket } from 'node:tls';
import {
  assignedSandbox,
  assignedSelector,
  crewAssignment,
  type CrewPod as Pod,
} from '../src/crew-assignment.ts';
import type { Claim, Sandbox } from '../src/sandboxes.ts';

function get<T>(namespace: string, ...args: string[]): T {
  try {
    return JSON.parse(
      execFileSync(
        'kubectl',
        ['--context', 'offsite', '-n', namespace, 'get', ...args, '-o', 'json'],
        {
          encoding: 'utf8',
          timeout: 4000,
          stdio: ['ignore', 'pipe', 'ignore'],
        },
      ),
    );
  } catch {
    throw new Error(`Cannot read ${namespace}/${args[0]}`);
  }
}
const ns = 'spire-smoke';
export interface AssignmentSource {
  claim(): Claim;
  worker(name: string): Sandbox;
  pods(selector: string): { items: Pod[] };
}
export const offsite: AssignmentSource = {
  claim: () => get<Claim>(ns, 'sandboxclaim', 'sandbox-check'),
  worker: (name) => get<Sandbox>(ns, 'sandbox', name),
  pods: (selector) => get<{ items: Pod[] }>(ns, 'pods', '-l', selector),
};
export function liveAssignment(
  source: AssignmentSource = offsite,
  expected?: string,
  container: 'fetch' | 'harness' = 'fetch',
) {
  const claim = source.claim();
  const ref = {
    namespace: ns,
    name: 'sandbox-check',
    uid: expected ?? claim.metadata.uid ?? '',
    serviceAccount: 'sandbox-check',
    container,
  };
  const sandbox = assignedSandbox(ref, claim);
  const worker = source.worker(sandbox);
  const pods = source.pods(assignedSelector(ref, claim, worker));
  const {
    claimUID,
    workerUID,
    podUID: uid,
    pod,
  } = crewAssignment(ref, claim, worker, pods.items);
  return {
    claimUID,
    workerUID,
    uid,
    target: { sandbox, pod },
    uri: `spiffe://oldschool.lolwtf.ca/crew/pod/${uid}`,
  };
}
export function liveBundle() {
  const ca = get<{ data: Record<string, string> }>(
    'spire-agent',
    'configmap',
    'spire-bundle',
  ).data['bundle.crt'];
  if (!ca?.includes('-----BEGIN CERTIFICATE-----'))
    throw new Error('Missing SPIRE bundle');
  return ca;
}

export async function withLivePeer(
  live: ReturnType<typeof liveAssignment> & { port: number },
  run: (peer: TLSSocket) => Promise<void>,
) {
  const { port, uri } = live;
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Invalid proof port');
  const ca = liveBundle();
  const peer = connect({
    host: '127.0.0.1',
    port,
    ca,
    rejectUnauthorized: true,
    checkServerIdentity: (_, cert) =>
      cert.subjectaltname === `URI:${uri}`
        ? undefined
        : new Error('Wrong worker'),
  });
  const timer = setTimeout(() => peer.destroy(new Error('TLS timeout')), 5000);
  try {
    await once(peer, 'secureConnect');
    clearTimeout(timer);
    peer.on('error', () => peer.destroy());
    if (
      !peer.authorized ||
      peer.getPeerCertificate().subjectaltname !== `URI:${uri}`
    )
      throw new Error('Unverified worker');
    const current = liveAssignment();
    if (
      current.uid !== live.uid ||
      current.workerUID !== live.workerUID ||
      current.claimUID !== live.claimUID
    )
      throw new Error('Assignment changed');
    await run(peer);
  } finally {
    clearTimeout(timer);
    peer.destroy();
  }
}
