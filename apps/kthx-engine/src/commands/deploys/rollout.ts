import type { AttemptEvent } from '../../db/schema.ts';
import {
  type DeployPhase,
  type DeployView,
  isInFlight,
  type ResourceCheck,
} from '../views.ts';

type Observation = Pick<
  AttemptEvent,
  'id' | 'createdAt' | 'eventType' | 'phase' | 'resource' | 'reason'
>;

function resourceStatus(
  event: Observation,
  settled: boolean,
): ResourceCheck['status'] {
  if (event.reason || event.phase === 'FAILED' || event.phase === 'FAULTY')
    return 'failed';
  if (event.phase === 'LIVE' || event.phase === 'done') return 'done';
  if (settled) return 'unconfirmed';
  return event.phase === 'APPLYING' ? 'running' : 'waiting';
}

export function rolloutEvidence(
  events: readonly Observation[],
  phase: DeployPhase,
) {
  const timeline: NonNullable<DeployView['timeline']>[number][] = [];
  const latest = new Map<string, Observation>();
  for (const event of events) {
    if (event.eventType !== 'status' || !event.phase) continue;
    if (event.resource) latest.set(event.resource, event);
    if (timeline.at(-1)?.phase !== event.phase) {
      timeline.push({
        id: event.id,
        phase: event.phase,
        at: event.createdAt.toISOString(),
      });
    }
  }
  const settled = !isInFlight(phase);
  const resources = Array.from(
    latest,
    ([name, event]): ResourceCheck => ({
      name,
      status: resourceStatus(event, settled),
      ...(event.reason ? { detail: event.reason } : {}),
    }),
  );
  return { timeline, resources };
}
