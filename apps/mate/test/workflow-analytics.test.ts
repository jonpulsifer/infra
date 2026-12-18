import { expect, test } from 'bun:test';
import {
  type AnalyticsAttempt,
  type RunSample,
  workflowReport,
} from '../src/workflow-analytics.ts';

const from = '2026-12-16T00:00:00Z';
const to = '2026-12-18T00:00:00Z';
const startedAt = '2026-12-16T00:00:01Z';
const finishedAt = '2026-12-16T00:00:02Z';
const attempt: AnalyticsAttempt = {
  node: 'plan',
  kind: 'agent',
  handler: 'planner@1',
  model: 'provider/model',
  number: 1,
  startedAt,
  finishedAt,
  outcome: 'completed',
  retryDelayMs: null,
  totalTokens: 8,
  costUsd: 0,
  apiEquivalentUsd: null,
  costEstimated: false,
};
const run: RunSample = {
  id: 'run-a',
  name: 'plan',
  version: 1,
  status: 'completed',
  startedAt,
  attempts: [attempt],
  events: [
    {
      node: 'plan',
      event: 'advanced',
      at: finishedAt,
      target: 'review',
      status: 'human',
    },
    {
      node: 'review',
      event: 'human_signal',
      at: '2026-12-16T00:00:07Z',
      target: null,
      status: null,
    },
    {
      node: 'review',
      event: 'advanced',
      at: '2026-12-16T00:00:07Z',
      target: null,
      status: 'completed',
    },
  ],
};

test('separates cost sources and uses the start cohort for workflow outcomes', () => {
  const failed: RunSample = {
    ...run,
    id: 'run-b',
    version: 2,
    startedAt: '2026-12-17T00:00:00Z',
    status: 'failed',
    events: [],
    attempts: [
      {
        ...attempt,
        model: null,
        outcome: 'invalid_result',
        costUsd: null,
        costEstimated: null,
        retryDelayMs: 250,
      },
      { ...attempt, number: 2, costUsd: 0.5, costEstimated: true },
    ],
  };
  const report = workflowReport([failed, run], from, to);
  expect(report.overview).toMatchObject({
    runs: 2,
    completed: 1,
    failed: 1,
    terminalCompletionRate: 0.5,
    retries: 1,
    reported: { samples: 1, value: 0 },
    estimated: { samples: 1, value: 0.5 },
    reportedPerCompletion: 0,
    estimatedPerCompletion: 0.5,
    duration: { samples: 1, p90Ms: 6000 },
  });
  expect(report.trends.map(({ day, completed }) => [day, completed])).toEqual([
    ['2026-12-17', 0],
    ['2026-12-16', 1],
  ]);
  expect(report.workflows[0]?.estimatedPerCompletion).toBeNull();
  expect(report.steps[0]).toMatchObject({
    retries: 1,
    failed: 1,
    latency: { samples: 2, p90Ms: 1000 },
    retryDelay: { samples: 1, value: 250 },
  });
  expect(
    report.attribution.map(({ workflow, model, attempts }) => [
      workflow,
      model,
      attempts,
    ]),
  ).toEqual([
    ['plan v2', null, 1],
    ['plan v2', 'provider/model', 1],
    ['plan v1', 'provider/model', 1],
  ]);
  expect(report.approvals).toMatchObject({
    signals: 1,
    pending: 0,
    resolved: { samples: 1, p90Ms: 5000 },
    rejections: null,
  });
  expect(report.runs[0]).not.toHaveProperty('attempts');
  expect(report.overview.runIds).toEqual([failed.id, run.id]);
  expect(report.workflows[0]?.runIds).toEqual([failed.id]);
  expect(report.runs[0]).not.toHaveProperty('events');
});

test('flags truncated cohorts and keeps unobserved costs and waits unknown', () => {
  const pending: RunSample = {
    ...run,
    status: 'human',
    events: [],
    attempts: [],
  };
  const report = workflowReport(
    Array.from({ length: 501 }, (_, i) => ({ ...pending, id: String(i) })),
    from,
    to,
  );
  expect(report.truncated).toBe(true);
  expect(report.runs).toHaveLength(500);
  expect(report.overview).toMatchObject({
    runs: 500,
    open: 500,
    reported: { samples: 0, value: null },
    reportedPerCompletion: null,
  });
  expect(report.approvals).toMatchObject({
    pending: 500,
    oldestPendingMs: null,
    rejections: null,
  });
});
