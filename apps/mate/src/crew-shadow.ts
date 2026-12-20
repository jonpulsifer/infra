import { type AgentStream, verifiedAgent } from './agent-tls.ts';
import type { ExecutorTarget } from './executor-env.ts';
import type { ExecStream } from './kube.ts';

export type CrewSample = {
  provider: 'github' | 'kthx' | 'checkout' | 'other';
  actual: 'allow' | 'deny';
  shadow: 'would-match' | 'deny' | 'unavailable';
};
export interface CrewAssignment extends ExecutorTarget {
  readonly claimUID: string;
  readonly workerUID: string;
  readonly podUID: string;
  readonly human: string;
  readonly agent: string;
  readonly turn: object;
}
export interface CrewObserver {
  checkout: boolean;
  owns(assignment: CrewAssignment): boolean;
  record(sample: CrewSample): void;
}
const evidence = new WeakMap<
  ExecStream,
  (observer: Pick<CrewObserver, 'owns'>) => CrewSample['shadow']
>();

export function matchesAssignment(
  bound: CrewAssignment,
  now: CrewAssignment | undefined,
) {
  const keys = [
    'sandbox',
    'pod',
    'claimUID',
    'workerUID',
    'podUID',
    'human',
    'agent',
  ] as const;
  const uids = [bound.claimUID, bound.workerUID, bound.podUID];
  const validChain =
    new Set(uids).size === 3 &&
    uids.every(
      (uid) =>
        typeof uid === 'string' &&
        /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(uid),
    );
  return (
    !!now &&
    validChain &&
    !!bound.turn &&
    now.turn === bound.turn &&
    keys.every(
      (k) =>
        typeof bound[k] === 'string' &&
        !!bound[k].trim() &&
        bound[k] === now[k],
    )
  );
}
export function crewShadowStream(
  stream: AgentStream,
  assignment: CrewAssignment,
  current: () => CrewAssignment | undefined,
): AgentStream {
  if (!verifiedAgent(stream) || evidence.has(stream) || !stream.isCurrent())
    throw new Error('expected fresh authenticated agent');
  const bound = Object.freeze({ ...assignment });
  let stale = false;
  evidence.set(stream, (observer) => {
    if (stale) return 'deny';
    stale = true;
    const now = current();
    if (!now) return 'unavailable';
    if (
      !matchesAssignment(bound, now) ||
      !observer.owns(bound) ||
      !stream.isCurrent()
    )
      return 'deny';
    stale = false;
    return 'would-match';
  });
  return stream;
}

export function measureCrewShadow(
  stream: ExecStream,
  observer: Pick<CrewObserver, 'owns'>,
): CrewSample['shadow'] {
  try {
    return evidence.get(stream)?.(observer) ?? 'unavailable';
  } catch {
    return 'unavailable';
  }
}

export function beginCrewObservation(
  stream: ExecStream,
  observer: CrewObserver | undefined,
  kind: unknown,
) {
  if (!observer) return;
  const provider = observer.checkout
    ? 'checkout'
    : kind === 'kthx'
      ? 'kthx'
      : kind === 'github' || kind === 'git'
        ? 'github'
        : 'other';
  const before = measureCrewShadow(stream, observer);
  return (allowed: boolean) => {
    const shadow =
      before === 'would-match' ? measureCrewShadow(stream, observer) : before;
    try {
      observer.record({ provider, actual: allowed ? 'allow' : 'deny', shadow });
    } catch {}
  };
}
