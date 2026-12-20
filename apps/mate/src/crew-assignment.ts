import type { Kube, KubeList, KubeObject } from './kube.ts';
import { EXTENSIONS_API } from './sandbox-shape.ts';
import type { Claim, Sandbox } from './sandboxes.ts';

const sandboxAPI = 'agents.x-k8s.io/v1beta1';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const label = /^[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?$/;
function validName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.length <= 253 &&
    name.split('.').every((part) => label.test(part))
  );
}

type Ready = { conditions?: { type: string; status: string }[] };
export type CrewPod = KubeObject<
  {
    serviceAccountName?: string;
    containers?: { name: string }[];
  },
  Ready & { phase?: string }
>;

export interface CrewClaim {
  namespace: string;
  name: string;
  uid: string;
  serviceAccount: string;
  container: string;
}

function checked(
  obj: KubeObject<unknown, Ready>,
  namespace: string,
  kind: string,
  name: string,
  parent?: KubeObject,
) {
  const m = obj.metadata;
  const ready = obj.status?.conditions?.filter((c) => c.type === 'Ready');
  if (
    obj.kind !== kind ||
    !validName(name) ||
    m.name !== name ||
    m.namespace !== namespace ||
    m.deletionTimestamp ||
    typeof m.uid !== 'string' ||
    !uuid.test(m.uid) ||
    ready?.length !== 1 ||
    ready[0]?.status !== 'True'
  )
    throw Error(`Invalid assigned ${kind}`);
  if (parent) {
    const owners = m.ownerReferences?.filter((o) => o.controller === true);
    const owner = owners?.[0];
    if (
      owners?.length !== 1 ||
      !owner ||
      owner.kind !== parent.kind ||
      owner.name !== parent.metadata.name ||
      owner.uid !== parent.metadata.uid
    )
      throw Error(`Unexpected ${kind} controller`);
  }
  return m.uid;
}

export function assignedSandbox(ref: CrewClaim, claim: Claim) {
  const uid = checked(claim, ref.namespace, 'SandboxClaim', ref.name);
  const name = claim.status?.sandbox?.name;
  if (uid !== ref.uid || !validName(name)) throw Error('Unexpected claim');
  return name;
}

export function assignedSelector(
  ref: CrewClaim,
  claim: Claim,
  worker: Sandbox,
) {
  checked(worker, ref.namespace, 'Sandbox', assignedSandbox(ref, claim), claim);
  const selector = worker.status?.selector;
  if (typeof selector !== 'string' || !selector.trim())
    throw Error('Missing worker selector');
  return selector;
}

export function crewAssignment(
  ref: CrewClaim,
  claim: Claim,
  worker: Sandbox,
  items: CrewPod[],
) {
  assignedSelector(ref, claim, worker);
  const [pod] = items;
  if (
    !Array.isArray(items) ||
    items.length !== 1 ||
    !pod ||
    pod.status?.phase !== 'Running' ||
    pod.spec.serviceAccountName !== ref.serviceAccount ||
    !Array.isArray(pod.spec.containers) ||
    pod.spec.containers.filter((c) => c.name === ref.container).length !== 1
  )
    throw Error('Expected one ready owned pod');
  const podUID = checked(pod, ref.namespace, 'Pod', pod.metadata.name, worker);
  const workerUID = worker.metadata.uid;
  if (!workerUID || new Set([ref.uid, workerUID, podUID]).size !== 3)
    throw Error('Invalid assignment UIDs');
  return {
    claimUID: ref.uid,
    sandbox: worker.metadata.name,
    workerUID,
    pod: pod.metadata.name,
    podUID,
  };
}

export async function resolveCrewAssignment(
  kube: Pick<Kube, 'json'>,
  trusted: CrewClaim,
) {
  const ref = { ...trusted };
  if (
    typeof ref.namespace !== 'string' ||
    !label.test(ref.namespace) ||
    !validName(ref.name) ||
    typeof ref.uid !== 'string' ||
    !uuid.test(ref.uid) ||
    !validName(ref.serviceAccount) ||
    typeof ref.container !== 'string' ||
    !label.test(ref.container)
  )
    throw Error('Invalid trusted claim');
  const ns = `namespaces/${ref.namespace}`;
  const claim = await kube.json<Claim>(
    `/apis/${EXTENSIONS_API}/${ns}/sandboxclaims/${ref.name}`,
  );
  const name = assignedSandbox(ref, claim);
  const worker = await kube.json<Sandbox>(
    `/apis/${sandboxAPI}/${ns}/sandboxes/${name}`,
  );
  const labelSelector = assignedSelector(ref, claim, worker);
  const pods = await kube.json<
    KubeList<CrewPod> & {
      kind?: string;
      apiVersion?: string;
      metadata: { continue?: string };
    }
  >(`/api/v1/${ns}/pods`, { query: { labelSelector } });
  if (pods.metadata?.continue) throw Error('Incomplete pod list');
  // Typed PodList responses can omit kind on individual items.
  const items =
    pods.kind === 'PodList' && pods.apiVersion === 'v1'
      ? pods.items.map((pod) => ({ ...pod, kind: pod.kind ?? 'Pod' }))
      : pods.items;
  return crewAssignment(ref, claim, worker, items);
}
