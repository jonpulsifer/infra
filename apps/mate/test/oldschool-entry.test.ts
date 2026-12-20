import { expect, test } from 'bun:test';
import { resolveCrewAssignment } from '../src/crew-assignment.ts';
import type { RequestOptions } from '../src/kube.ts';
import { render } from './oldschool-entry.ts';
import { liveAssignment } from './oldschool-live.ts';

function object(kind: string, name: string, n: number) {
  return {
    kind,
    apiVersion: 'v1',
    metadata: {
      name,
      namespace: 'spire-smoke',
      uid: `00000000-0000-4000-8000-00000000000${n}`,
      deletionTimestamp: '',
      ownerReferences: [] as {
        kind: string;
        name: string;
        uid: string;
        controller: boolean;
      }[],
    },
    spec: {
      serviceAccountName: 'sandbox-check',
      containers: [{ name: 'fetch' }],
    },
    status: {
      conditions: [{ type: 'Ready', status: 'True' }],
      phase: 'Running',
      sandbox: { name: 'worker' },
      selector: 'sandbox=worker',
    },
  };
}
function fixture() {
  const claim = object('SandboxClaim', 'sandbox-check', 1);
  const worker = object('Sandbox', 'worker', 2);
  const pod = object('Pod', 'pod', 3);
  for (const [parent, child] of [
    [claim, worker],
    [worker, pod],
  ] as const)
    child.metadata.ownerReferences.push({
      kind: parent.kind,
      name: parent.metadata.name,
      uid: parent.metadata.uid,
      controller: true,
    });
  const items = [pod];
  return {
    claim,
    worker,
    pod,
    items,
    source: {
      claim: () => claim,
      worker: () => worker,
      pods: () => ({ items }),
    },
  };
}
test('only the assigned fetch identity', () => {
  const { claim, pod, source } = fixture();
  const uid = pod.metadata.uid;
  expect(Bun.YAML.parse(render(claim.metadata.uid, source))).toEqual({
    apiVersion: 'spire.spiffe.io/v1alpha1',
    kind: 'ClusterStaticEntry',
    metadata: { name: 'sandbox-check' },
    spec: {
      className: 'pilot',
      parentID: '/agents/oldschool',
      spiffeID: `/crew/pod/${uid}`,
      x509SVIDTTL: '3m',
      selectors: [
        'k8s:ns:spire-smoke',
        'k8s:sa:sandbox-check',
        `k8s:pod-uid:${uid}`,
        'k8s:container-name:fetch',
      ],
    },
  });
});
const denied: Record<string, (f: ReturnType<typeof fixture>) => void> = {
  missingUID: (f) => {
    f.claim.metadata.uid = '';
  },
  notRunning: (f) => {
    f.pod.status.phase = 'Pending';
  },
  workerUnready: (f) => {
    f.worker.status.conditions = [];
  },
  badUID: (f) => {
    f.pod.metadata.uid = 'invalid';
  },
  spare: (f) => {
    f.worker.metadata.ownerReferences = [];
  },
  stale: (f) => {
    f.claim.metadata.uid = f.pod.metadata.uid;
  },
  namespace: (f) => {
    f.pod.metadata.namespace = 'mate';
  },
  account: (f) => {
    f.pod.spec.serviceAccountName = 'smoke';
  },
  container: (f) => {
    f.pod.spec.containers = [];
  },
  ambiguous: (f) => {
    f.items.push(f.pod);
  },
  deleted: (f) => {
    f.worker.metadata.deletionTimestamp = 'now';
  },
  pending: (f) => {
    f.pod.status.conditions = [];
  },
  unready: (f) => {
    f.claim.status.conditions = [];
  },
  wrongOwner: (f) => {
    f.pod.metadata.ownerReferences = [];
  },
  changed: (f) => {
    let reads = 0;
    f.source.pods = () => {
      if (++reads === 2) f.pod.metadata.uid = f.worker.metadata.uid;
      return { items: f.items };
    };
  },
};
for (const [reason, mutate] of Object.entries(denied))
  test(`reject ${reason}`, () => {
    const f = fixture();
    const expected = f.claim.metadata.uid;
    mutate(f);
    expect(() => render(expected, f.source)).toThrow();
  });

test('direct proof pins the trusted claim and harness, not fetch', () => {
  const { source, pod, claim } = fixture();
  const expected = claim.metadata.uid;
  const read = () => liveAssignment(source, expected, 'harness');
  expect(read).toThrow();
  pod.spec.containers = [{ name: 'harness' }];
  expect(read().uid).toBe(pod.metadata.uid);
  expect(() => liveAssignment(source, expected)).toThrow();
  expect(() =>
    liveAssignment(source, crypto.randomUUID(), 'harness'),
  ).toThrow();
});

test('trusted claim confines GETs and selector to its namespace', async () => {
  const { claim, worker, pod, items } = fixture();
  const ref = {
    namespace: 'spire-smoke',
    name: 'sandbox-check',
    uid: claim.metadata.uid,
    serviceAccount: 'sandbox-check',
    container: 'fetch',
  };
  const calls: unknown[] = [];
  const responses = [
    claim,
    worker,
    {
      kind: 'PodList',
      apiVersion: 'v1',
      items: items.map((p) => ({ ...p, kind: undefined })),
      metadata: {},
    },
  ];
  const kube = {
    async json<T>(path: string, opts?: RequestOptions) {
      calls.push([path, opts]);
      return responses.shift() as T;
    },
  };
  expect(await resolveCrewAssignment(kube, ref)).toEqual({
    claimUID: ref.uid,
    sandbox: 'worker',
    workerUID: worker.metadata.uid,
    pod: 'pod',
    podUID: pod.metadata.uid,
  });
  expect(calls).toEqual([
    [
      '/apis/extensions.agents.x-k8s.io/v1beta1/namespaces/spire-smoke/sandboxclaims/sandbox-check',
      undefined,
    ],
    [
      '/apis/agents.x-k8s.io/v1beta1/namespaces/spire-smoke/sandboxes/worker',
      undefined,
    ],
    [
      '/api/v1/namespaces/spire-smoke/pods',
      { query: { labelSelector: 'sandbox=worker' } },
    ],
  ]);
  await expect(
    resolveCrewAssignment(kube, { ...ref, name: '../escape' }),
  ).rejects.toThrow();
  expect(calls).toHaveLength(3);
  responses.push(claim);
  await expect(
    resolveCrewAssignment(kube, { ...ref, uid: crypto.randomUUID() }),
  ).rejects.toThrow();
  expect(calls).toHaveLength(4);
});
