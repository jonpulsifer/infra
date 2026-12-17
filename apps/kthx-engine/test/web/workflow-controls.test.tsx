import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  type DependencyReview,
  WorkflowReview,
} from '../../src/web/views/mate/workflow-review.tsx';
import { WorkflowSchedules } from '../../src/web/views/mate/workflow-schedules.tsx';

function review(overrides: Partial<DependencyReview>) {
  const data: DependencyReview = {
    candidateDigest: 'a'.repeat(64),
    sourceSha: 'b'.repeat(40),
    candidate: {
      repository: 'owner/repo',
      package: 'example',
      from: '1.0.0',
      to: '1.0.1',
      evidence: {},
    },
    keep: null,
    security: false,
    attest: false,
    decisions: [],
    ...overrides,
  };
  return renderToStaticMarkup(
    <WorkflowReview
      id="example"
      busy={false}
      act={async () => {}}
      refresh={async () => {}}
      review={data}
    />,
  );
}

test('operator choices reflect run eligibility and default to escalation', () => {
  const closed = review({});
  expect(closed).not.toContain('<form');
  const security = review({ security: true });
  expect(security).toContain('Review report SHA-256');
  expect(security).toMatch(/<option[^>]*value="escalate"[^>]*selected/);
  expect(security).not.toContain('Keep dependency');
  const keep = review({ keep: 'stdlib' });
  expect(keep).toContain('Keep dependency');
  expect(keep).not.toContain('Record security review');
  const attest = review({ attest: true });
  expect(attest).toContain('name="attested"');
  expect(attest).toContain('name="headSha"');
  expect(attest).toContain('name="checks"');
});

test('history shows the actor and renders untrusted rationale as text', () => {
  const page = review({
    decisions: [
      {
        actor: 'operator',
        at: '2026-01-01T00:00:00Z',
        decision: { kind: 'KEEP_DEPENDENCY', reason: '<script>test</script>' },
        binding: null,
      },
    ],
  });
  expect(page).toContain('operator');
  expect(page).toContain('&lt;script&gt;');
  expect(page).not.toContain('<script>');
});

test('only runnable versions appear as scheduled workflow choices', () => {
  const page = renderToStaticMarkup(
    <WorkflowSchedules
      catalogue={{
        versions: [
          { name: 'text', version: 1, digest: 'a', runnable: true },
          { name: 'restricted', version: 1, digest: 'b', runnable: false },
        ],
        runs: [],
        dependencyReportAvailable: false,
        repository: null,
      }}
    />,
  );
  expect(page).toContain('text v1');
  expect(page).not.toContain('restricted');
  expect(page).not.toContain('Dependency report');
  expect(page).toContain('Daily at (UTC)');
});
