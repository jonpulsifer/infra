import { z } from 'zod';
import type { Delivery } from './delivery.ts';
import type { DeliverySource } from './delivery-store.ts';
import { githubId, githubSha } from './github-action-policy.ts';

export type DeliveryView = NonNullable<ReturnType<Delivery['view']>>;
const pull = z.object({
  head: z.object({ sha: githubSha }),
  state: z.enum(['open', 'closed']),
  merged: z.boolean(),
});
const runs = z.object({
  total_count: z.int().nonnegative(),
  workflow_runs: z
    .array(
      z.object({
        id: githubId,
        head_sha: githubSha,
        path: z.string(),
        run_number: githubId,
        run_attempt: githubId,
        status: z.string(),
        conclusion: z.string().nullable(),
      }),
    )
    .max(100),
});

export const followSteps = {
  queued: 'Check the latest delivery evidence',
  checks: 'Waiting for required checks',
  failed: 'Investigate failed checks',
  receipts: 'Record the latest check results',
  approval: 'Review checks and decide whether to approve the merge',
  merge: 'Check merge authorization and status',
  merged: 'Record the observed merge',
  changed: 'Review the changed PR head before following again',
  closed: 'Review the PR closed without merge',
  build: 'Waiting for the release build',
  buildFailed: 'Investigate the release build',
  rollout: 'Waiting for rollout evidence',
  review: 'Request independent verification',
  investigate: 'Investigate incomplete or failed verification',
  rollback: 'Review rollback and recovery',
  verified: 'Delivery verified',
  retry: 'Retry unavailable checks',
  unavailable: 'Checks unavailable; investigate and resume',
  stalled: 'No progress; review evidence and resume',
  suspended: 'Check access and resume from the planning thread',
  replaced: 'Revision replaced; follow the new revision separately',
  cancelled: 'Follow-up cancelled',
};
export type Step = keyof typeof followSteps;
export type Decision = { step: Step; responsible: string };

function latest(data: unknown, sha: string, checks: string[]) {
  const page = runs.parse(data);
  if (page.total_count !== page.workflow_runs.length)
    throw Error('Incomplete run list');
  const ordered = page.workflow_runs
    .filter((run) => run.head_sha === sha)
    .sort(
      (a, b) => b.run_number - a.run_number || b.run_attempt - a.run_attempt,
    );
  return checks.map((check) =>
    ordered.find((run) => run.path === `.github/workflows/${check}`),
  );
}

export async function checkDelivery(
  view: DeliveryView,
  source: DeliverySource,
  current: () => Promise<boolean>,
  build: string | null,
): Promise<Decision> {
  const { plan, state, pending, merged, revision, checkout } = view;
  const owner = (step: Step) => ({ step, responsible: 'owner' });
  const implement = (step: Step) => ({ step, responsible: plan.implementer });
  if (state === 'verified') return owner('verified');
  if (state === 'rolled-back') return implement('rollback');
  if (merged) {
    if (state === 'checks-pending')
      return implement(
        pending.some((p) => p.reason === 'fail') ? 'failed' : 'receipts',
      );
    const problem = pending.find(
      (p) =>
        p.reason.startsWith('fail:') ||
        p.reason.startsWith('unknown:') ||
        p.reason === 'ancestry unavailable',
    );
    if (problem) return { step: 'investigate', responsible: problem.owner };
    if (pending.some((p) => p.reason === 'independent check missing'))
      return { step: 'review', responsible: plan.reviewer };
    if (!build) return implement('rollout');
    return source.withRepositorySession(
      checkout,
      { actions: 'read' },
      async (api) => {
        if (!(await current())) throw Error('Follow-up changed');
        const [run] = latest(
          await api.request(
            `/actions/runs?head_sha=${merged}&event=push&per_page=100`,
          ),
          merged,
          [build],
        );
        if (run?.status !== 'completed') return implement('build');
        return implement(
          run.conclusion === 'success' ? 'rollout' : 'buildFailed',
        );
      },
    );
  }
  return source.withRepositorySession(
    checkout,
    { pull_requests: 'read', actions: 'read' },
    async (api) => {
      if (!(await current())) throw Error('Follow-up changed');
      const pr = pull.parse(await api.request(`/pulls/${plan.pull}`));
      if (pr.head.sha !== revision) return implement('changed');
      if (pr.merged) return implement('merged');
      if (pr.state === 'closed') return implement('closed');
      if (!(await current())) throw Error('Follow-up changed');
      const results = latest(
        await api.request(`/actions/runs?head_sha=${revision}&per_page=100`),
        revision,
        plan.checks,
      );
      if (
        results.some(
          (run) => run?.status === 'completed' && run.conclusion !== 'success',
        )
      )
        return implement('failed');
      if (results.some((run) => run?.status !== 'completed'))
        return implement('checks');
      if (
        state === 'checks-pending' ||
        results.some(
          (run, i) =>
            run?.id !== view.checks[i]?.run ||
            run?.run_attempt !== view.checks[i]?.attempt,
        )
      )
        return implement('receipts');
      return owner(view.mergeApprovalRecorded ? 'merge' : 'approval');
    },
  );
}

const waits = [2, 5, 10, 15, 30, 30];
export function nextStep(
  decision: Decision,
  attempt: number,
  failures: number,
  now: number,
) {
  const { step, responsible } = decision;
  if (step === 'retry' && failures >= 3)
    return { step: 'unavailable' as const, responsible, due: null };
  if (
    [
      'checks',
      'build',
      'buildFailed',
      'rollout',
      'approval',
      'merge',
      'failed',
      'receipts',
      'retry',
    ].includes(step)
  ) {
    const delay = waits[attempt];
    if (delay === undefined)
      return { step: 'stalled' as const, responsible, due: null };
    return { step, responsible, due: now + delay * 60_000 };
  }
  return { step, responsible, due: null };
}
