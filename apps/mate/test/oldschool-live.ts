import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { connect, type TLSSocket } from 'node:tls';
import type { KubeObject } from '../src/kube.ts';
import {
  type Claim,
  claimReady,
  isReady,
  ownsWorker,
  runningWorkerPod,
  type Sandbox,
} from '../src/sandboxes.ts';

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
function checked(obj: KubeObject, name: string) {
  const m = obj.metadata;
  if (
    typeof name !== 'string' ||
    !name ||
    m.name !== name ||
    m.namespace !== ns ||
    m.deletionTimestamp ||
    typeof m.uid !== 'string' ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(m.uid)
  )
    throw new Error('Invalid assignment metadata');
  return m.uid;
}
type Pod = KubeObject<
  { serviceAccountName?: string; containers?: { name: string }[] },
  { phase?: string; conditions?: { type: string; status: string }[] }
>;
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
  const claimUID = checked(claim, 'sandbox-check');
  if (
    claim.kind !== 'SandboxClaim' ||
    (expected !== undefined && expected !== claimUID)
  )
    throw new Error('Unexpected claim');
  const sandbox = claim.status?.sandbox?.name;
  if (
    !claimReady(claim) ||
    typeof sandbox !== 'string' ||
    !/^[a-z0-9][a-z0-9.-]*$/.test(sandbox)
  )
    throw new Error('Claim not ready');
  const worker = source.worker(sandbox);
  const workerUID = checked(worker, sandbox);
  const selector = worker.status?.selector;
  if (
    worker.kind !== 'Sandbox' ||
    worker.metadata.ownerReferences?.filter((o) => o.controller === true)
      .length !== 1 ||
    typeof selector !== 'string' ||
    !selector.trim() ||
    !ownsWorker(claim, worker) ||
    !isReady(worker)
  )
    throw new Error('No ready assigned worker');
  const pods = source.pods(selector).items;
  const [pod] = pods;
  if (
    pods.length !== 1 ||
    !pod ||
    pod.kind !== 'Pod' ||
    !runningWorkerPod(workerUID, pod) ||
    pod.metadata.ownerReferences?.filter((o) => o.controller === true)
      .length !== 1 ||
    pod.spec.serviceAccountName !== 'sandbox-check' ||
    !Array.isArray(pod.spec.containers) ||
    pod.spec.containers.filter((c) => c.name === container).length !== 1 ||
    !pod.metadata.ownerReferences?.some(
      (o) =>
        o.controller === true &&
        o.uid === workerUID &&
        o.name === sandbox &&
        o.kind === 'Sandbox',
    ) ||
    pod.status?.conditions?.find((c) => c.type === 'Ready')?.status !== 'True'
  )
    throw new Error('Expected one ready owned pod');
  const uid = checked(pod, pod.metadata.name);
  return {
    claimUID,
    workerUID,
    uid,
    target: { sandbox, pod: pod.metadata.name },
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
