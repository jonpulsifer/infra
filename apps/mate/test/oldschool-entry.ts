import {
  type AssignmentSource,
  liveAssignment,
  offsite,
} from './oldschool-live.ts';

export function render(expected: string, source: AssignmentSource) {
  if (!expected) throw new Error('Expected claim UID required');
  const first = liveAssignment(source, expected);
  const current = liveAssignment(source, expected);
  if (first.uid !== current.uid || first.workerUID !== current.workerUID)
    throw new Error('Assignment changed');
  return `---
apiVersion: spire.spiffe.io/v1alpha1
kind: ClusterStaticEntry
metadata:
  name: sandbox-check
spec:
  className: pilot
  parentID: /agents/oldschool
  spiffeID: /crew/pod/${current.uid}
  x509SVIDTTL: 3m
  selectors:
    - k8s:ns:spire-smoke
    - k8s:sa:sandbox-check
    - k8s:pod-uid:${current.uid}
    - k8s:container-name:fetch
`;
}

if (import.meta.main) {
  const [mode, expected, ...extra] = Bun.argv.slice(2);
  if (!expected || extra.length || (mode !== '--offline' && mode !== '--live'))
    throw new Error(
      'Usage: oldschool-entry.ts (--offline | --live) EXPECTED_CLAIM_UID',
    );
  try {
    let source = offsite;
    if (mode === '--offline') {
      const snapshot = await Bun.stdin.json();
      source = {
        claim: () => snapshot.claim,
        worker: () => snapshot.worker,
        pods: () => snapshot.pods,
      };
    }
    process.stdout.write(render(expected, source));
  } catch {
    console.error('Cannot verify sandbox-check assignment');
    process.exitCode = 1;
  }
}
