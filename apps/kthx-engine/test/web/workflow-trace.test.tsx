import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { WorkflowTrace } from '../../src/web/views/mate/workflow-trace.tsx';

test('workflow trace labels retries, estimated costs, and unknown usage', () => {
  const at = '2026-01-01T00:00:00.000Z';
  const attempt = { node: 'review', started_at: at, finished_at: at };
  const markup = renderToStaticMarkup(
    <WorkflowTrace
      trace={[
        {
          sequence: '1',
          at,
          node: 'approval',
          event: 'human_signal',
          attempt: null,
        },
      ]}
      attempts={[
        {
          ...attempt,
          number: 1,
          outcome: 'lease_expired',
          latencyMs: 50,
          retryDelayMs: 100,
          totalTokens: null,
          costUsd: null,
          costEstimated: null,
        },
        {
          ...attempt,
          number: 2,
          outcome: 'completed',
          latencyMs: 20,
          retryDelayMs: null,
          totalTokens: 42,
          costUsd: 0.002,
          costEstimated: true,
        },
        {
          ...attempt,
          number: 1,
          node: 'other',
          outcome: 'completed',
          latencyMs: 0,
          retryDelayMs: null,
          totalTokens: 0,
          costUsd: 0,
          costEstimated: false,
        },
      ]}
    />,
  );
  expect(markup).toContain('Human response recorded');
  expect(markup).toContain('retry 1');
  expect(markup).toContain('50 ms');
  expect(markup).toContain('100 ms');
  expect(markup).toContain('Unknown');
  expect(markup).toContain('0.002 (estimated)');
  expect(markup).toContain('<td>0</td><td>0</td>');
});
