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
    !name ||
    m.name !== name ||
    m.namespace !== ns ||
    m.deletionTimestamp ||
    !m.uid ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(m.uid)
  )
    throw new Error('Invalid assignment metadata');
  return m.uid;
}
export function liveAssignment() {
  const claim = get<Claim>(ns, 'sandboxclaim', 'sandbox-check');
  const claimUID = checked(claim, 'sandbox-check');
  const sandbox = claim.status?.sandbox?.name;
  if (!claimReady(claim) || !sandbox) throw new Error('Claim not ready');
  const worker = get<Sandbox>(ns, 'sandbox', sandbox);
  const workerUID = checked(worker, sandbox);
  const selector = worker.status?.selector;
  if (!selector || !ownsWorker(claim, worker) || !isReady(worker))
    throw new Error('No ready assigned worker');
  type Pod = KubeObject<
    Record<string, unknown>,
    { phase?: string; conditions?: { type: string; status: string }[] }
  >;
  const pods = get<{ items: Pod[] }>(ns, 'pods', '-l', selector).items.filter(
    (p) => runningWorkerPod(workerUID, p),
  );
  const [pod] = pods;
  if (
    pods.length !== 1 ||
    !pod ||
    !pod.metadata.ownerReferences?.some(
      (o) =>
        o.controller &&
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
export async function withLivePeer(
  live: ReturnType<typeof liveAssignment> & { port: number },
  run: (peer: TLSSocket) => Promise<void>,
) {
  const { port, uri } = live;
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Invalid proof port');
  const ca = get<{ data: Record<string, string> }>(
    'spire-agent',
    'configmap',
    'spire-bundle',
  ).data['bundle.crt'];
  if (!ca?.includes('-----BEGIN CERTIFICATE-----'))
    throw new Error('Missing SPIRE bundle');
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
