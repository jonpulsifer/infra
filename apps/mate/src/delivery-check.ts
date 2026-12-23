import { z } from 'zod';
import type { Delivery } from './delivery.ts';
import type { DeliverySource } from './delivery-store.ts';
import { githubId, githubSha } from './github-action-policy.ts';

export type DeliveryView = NonNullable<ReturnType<Delivery['view']>>;
const pull = z.object({
  head: z.object({ sha: githubSha }),
  base: z.object({ ref: z.string() }),
  state: z.enum(['open', 'closed']),
  merged: z.boolean(),
  merge_commit_sha: githubSha.nullable(),
});
export const workflowRun = z.object({
  id: githubId,
  event: z.string(),
  pull_requests: z.array(z.object({ number: githubId })),
  head_sha: githubSha,
  path: z.string(),
  run_number: githubId,
  run_attempt: githubId,
  status: z.string(),
  conclusion: z.string().nullable(),
});
const runs = z.object({
  total_count: z.int().nonnegative(),
  workflow_runs: z.array(workflowRun).max(100),
});
const linked = z.array(
  z.object({ number: githubId, head: z.object({ sha: githubSha }) }),
);
export async function matchesPull(
  run: z.infer<typeof workflowRun>,
  number: number,
  lookup: (path: string) => Promise<unknown>,
) {
  if (run.event !== 'pull_request') return false;
  if (run.pull_requests.length)
    return (
      run.pull_requests.length === 1 && run.pull_requests[0]?.number === number
    );
  const matches = linked.parse(
    await lookup(`/commits/${run.head_sha}/pulls?per_page=2`),
  );
  return (
    matches.length === 1 &&
    matches[0]?.number === number &&
    matches[0].head.sha === run.head_sha
  );
}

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

function latest(
  data: unknown,
  sha: string,
  checks: string[],
  event: 'pull_request' | 'push',
) {
  const page = runs.parse(data);
  if (page.total_count !== page.workflow_runs.length)
    throw Error('Incomplete run list');
  const ordered = page.workflow_runs
    .filter((run) => run.head_sha === sha && run.event === event)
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
  if (state === 'rolled-back') return implement('rollback');
  const problem = pending.find(
    (p) =>
      p.reason.startsWith('fail:') ||
      p.reason.startsWith('unknown:') ||
      p.reason === 'ancestry unavailable',
  );
  if (merged && problem)
    return { step: 'investigate', responsible: problem.owner };
  return source.withRepositorySession(
    checkout,
    { pull_requests: 'read', actions: 'read' },
    async (api) => {
      const read = async (path: string) => {
        if (!(await current())) throw Error('Follow-up changed');
        return api.request(path);
      };
      const pr = async () => pull.parse(await read(`/pulls/${plan.pull}`));
      const attention = (info: z.infer<typeof pull>) => {
        if (info.head.sha !== revision) return implement('changed');
        if (!merged && info.merged) return implement('merged');
        if (!info.merged && info.state === 'closed') return implement('closed');
        if (merged && (!info.merged || info.merge_commit_sha !== merged))
          return implement('changed');
      };
      const initial = await pr();
      const stop = attention(initial);
      if (stop) return stop;
      const results = latest(
        await read(
          `/actions/runs?head_sha=${revision}&event=pull_request&per_page=100`,
        ),
        revision,
        plan.checks,
        'pull_request',
      );
      let linkedPull: Promise<unknown> | undefined;
      for (const run of results) {
        if (
          run &&
          !(await matchesPull(
            run,
            plan.pull,
            (path) => (linkedPull ??= read(path)),
          ))
        )
          throw Error('Ambiguous workflow run');
      }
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
            run?.run_number !== view.checks[i]?.runNumber ||
            run?.run_attempt !== view.checks[i]?.attempt,
        )
      )
        return implement('receipts');
      const final = await pr();
      const changed = attention(final);
      if (changed) return changed;
      if (final.base.ref !== initial.base.ref) return implement('changed');
      if (!merged)
        return owner(
          view.mergeApprovals.includes(final.base.ref) ? 'merge' : 'approval',
        );
      if (state === 'verified') return owner('verified');
      if (pending.some((p) => p.reason === 'independent check missing'))
        return { step: 'review', responsible: plan.reviewer };
      if (!build) return implement('rollout');
      const [run] = latest(
        await read(`/actions/runs?head_sha=${merged}&event=push&per_page=100`),
        merged,
        [build],
        'push',
      );
      if (run?.status !== 'completed') return implement('build');
      return implement(
        run.conclusion === 'success' ? 'rollout' : 'buildFailed',
      );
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
    if (delay === undefined) {
      if (!['checks', 'build', 'rollout', 'retry'].includes(step))
        return { step, responsible, due: null };
      return { step: 'stalled' as const, responsible, due: null };
    }
    return { step, responsible, due: now + delay * 60_000 };
  }
  return { step, responsible, due: null };
}
