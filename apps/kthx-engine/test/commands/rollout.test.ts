import { expect, test } from 'bun:test';
import { rolloutEvidence } from '../../src/commands/deploys/rollout.ts';

const release = 'HelmRelease/apps/web';
function event(
  id: number,
  phase: string | null,
  resource: string | null = release,
) {
  return {
    id,
    createdAt: new Date(id * 1000),
    eventType: phase === null ? ('log' as const) : ('status' as const),
    resource,
    phase,
    reason: null,
  };
}

test('resource logs are not checks and adapter and reconciler Live are one transition', () => {
  const events = [
    event(1, 'APPLYING'),
    { ...event(2, null), line: 'applied' },
    {
      ...event(3, null),
      line: 'install succeeded for the previous generation',
    },
    { ...event(4, null), line: 'running upgrade' },
    event(5, 'LIVE'),
    event(6, 'LIVE', null),
  ];
  const { resources, timeline } = rolloutEvidence(events, 'LIVE');
  expect(resources).toEqual([{ name: release, status: 'done' }]);
  expect(timeline.map(({ id, phase }) => [id, phase])).toEqual([
    [1, 'APPLYING'],
    [5, 'LIVE'],
  ]);
});

test('a retry can re-enter a phase and an old success log never clears waiting', () => {
  const events = [
    event(1, 'APPLYING'),
    event(2, 'WAITING'),
    event(3, 'APPLYING'),
    event(4, 'WAITING'),
    { ...event(5, null), line: 'install succeeded' },
  ];
  const { resources, timeline } = rolloutEvidence(events, 'WAITING');
  expect(timeline.map((e) => e.phase)).toEqual([
    'APPLYING',
    'WAITING',
    'APPLYING',
    'WAITING',
  ]);
  expect(resources).toEqual([{ name: release, status: 'waiting' }]);
  expect(rolloutEvidence(events, 'LIVE').resources).toEqual([
    { name: release, status: 'unconfirmed' },
  ]);
});

test('on failure only the resource with a recorded failure fails', () => {
  const { resources, timeline } = rolloutEvidence(
    [
      event(1, 'APPLYING'),
      event(2, 'APPLYING', 'worker'),
      event(3, 'APPLYING', 'job'),
      event(4, 'LIVE'),
      { ...event(5, 'FAILED', 'worker'), reason: 'TIMEOUT' },
      event(6, null, 'worker'),
      event(7, 'FAILED', null),
    ],
    'FAILED',
  );
  expect(resources).toEqual([
    { name: release, status: 'done' },
    { name: 'worker', status: 'failed', detail: 'TIMEOUT' },
    { name: 'job', status: 'unconfirmed' },
  ]);
  expect(timeline.map((e) => e.phase)).toEqual(['APPLYING', 'LIVE', 'FAILED']);
});
