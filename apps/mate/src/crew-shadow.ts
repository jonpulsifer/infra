import { Readable, Writable } from 'node:stream';
import type { TLSSocket } from 'node:tls';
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
  (observer: CrewObserver) => CrewSample['shadow']
>();

export function crewShadowStream(
  peer: TLSSocket,
  assignment: CrewAssignment,
  current: () => CrewAssignment | undefined,
  lifecycle: Pick<ExecStream, 'closed' | 'close'>,
): ExecStream {
  const stream: ExecStream = Object.freeze({
    stdout: Readable.toWeb(peer) as unknown as ExecStream['stdout'],
    stdin: Writable.toWeb(peer) as ExecStream['stdin'],
    closed: lifecycle.closed,
    close: () => lifecycle.close(),
  });
  const bound = { ...assignment };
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
  let stale = false;
  evidence.set(stream, (observer) => {
    if (stale) return 'deny';
    stale = true;
    const now = current();
    if (!now) return 'unavailable';
    if (
      !validChain ||
      !bound.turn ||
      now.turn !== bound.turn ||
      !keys.every(
        (k) =>
          typeof bound[k] === 'string' &&
          bound[k].trim() &&
          bound[k] === now[k],
      ) ||
      !observer.owns(bound) ||
      peer.destroyed ||
      !peer.readable ||
      !peer.writable ||
      peer.authorized !== true ||
      peer.getPeerCertificate().subjectaltname !==
        'URI:spiffe://oldschool.lolwtf.ca/crew/agent'
    )
      return 'deny';
    stale = false;
    return 'would-match';
  });
  return stream;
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
  function check(): CrewSample['shadow'] {
    try {
      return (observer && evidence.get(stream)?.(observer)) || 'unavailable';
    } catch {
      return 'unavailable';
    }
  }
  const before = check();
  return (allowed: boolean) => {
    const shadow = before === 'would-match' ? check() : before;
    try {
      observer.record({ provider, actual: allowed ? 'allow' : 'deny', shadow });
    } catch {}
  };
}
