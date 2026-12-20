import { expect, test } from 'bun:test';
import { diagnostics, followUp, running, signals } from './diagnose.js';

test('a missing API is a gap, not a healthy rollout', () => {
  const d = diagnostics(() => {
    throw Error('private');
  });
  expect(d.cluster('k8s', 'offsite', 'example', 'deployment/app')).toEqual({});
  expect(d.gaps).toEqual(['example/deployment/app']);
});
test('one log read per failed run, with no raw log output', () => {
  let reads = 0;
  const d = diagnostics((args) => {
    if (args[1] === 'api') return '{}';
    if (args[1] === 'run') {
      reads++;
      return 'error: private';
    }
    return JSON.stringify({
      files: [],
      statusCheckRollup: Array(2).fill({
        conclusion: 'FAILURE',
        detailsUrl: 'https://github.com/example/repo/actions/runs/123/job/4',
      }),
    });
  });
  expect(d.inspect('1').failures).toEqual([{ id: '123', signals: ['error:'] }]);
  expect(reads).toBe(1);
  expect(signals('Cache hit\napps/foo/test.ts:32 TS1234 private')).toEqual([
    'apps/foo/test.ts:32 TS1234',
  ]);
});
test('require every desired replica to be ready on the exact digest', () => {
  const pod = {
    containers: [{ name: 'app', ready: true, imageID: 'example@sha256:abc' }],
  };
  expect(running([pod], 'app', 'sha256:abc', 1)).toBe(true);
  expect(running([pod], 'app', 'sha256:abc', 2)).toBe(false);
  expect(running([pod], 'app', 'sha256:def', 1)).toBe(false);
  expect(running([], 'app', 'sha256:abc', 0)).toBe(false);
});
test('PR follow-up never infers permission from passing CI', () => {
  const pr = {
    number: 42,
    state: 'OPEN',
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    unresolved: [],
  };
  const green = [{ status: 'SUCCESS' }];
  expect(followUp(pr, green, []).action).toBe(
    'verify authorization and required plans',
  );
  expect(followUp(pr, green, ['review threads']).action).toBe('incomplete');
  expect(followUp(pr, [{ status: 'IN_PROGRESS' }], []).wake).toEqual({
    pr: 42,
  });
  expect(followUp({ ...pr, unresolved: [{}] }, green, []).action).toBe(
    'address review',
  );
  expect(followUp(pr, [{ status: 'FAILURE' }], []).action).toBe(
    'investigate checks',
  );
});

test('Old School diagnostics use the existing offsite context', () => {
  const calls = [];
  const d = diagnostics((args) => {
    calls.push(args);
    throw Error();
  });
  d.cluster('k8s', 'oldschool', 'example', 'deployment/app');
  expect(calls[0].slice(0, 3)).toEqual(['kubectl', '--context', 'offsite']);
});
