import { z } from 'zod';
import { githubId, githubRepo, githubSha } from './github-action-policy.ts';
import type { PersonalGithubView } from './personal-github.ts';
import { redact } from './redact.ts';
import { evidenceDigest } from './workflow-review-contract.ts';

const label = z
  .string()
  .regex(/^[a-z0-9][a-z0-9.-]{0,30}$/)
  .refine((value) => redact(value) === value);
const result = z.enum(['pass', 'fail', 'unknown']);
const criterion = z.strictObject({
  target: label,
  check: label,
  expected: label,
});
const release = {
  target: label,
  deployed: githubSha,
  digest: evidenceDigest.optional(),
};
const event = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('revision'),
    pull: githubId,
    implementer: label,
    reviewer: label,
    checks: z.array(label).min(1).max(32),
    criteria: z.array(criterion).min(1).max(32),
  }),
  z.strictObject({
    kind: z.literal('ci'),
    check: label,
    run: githubId,
    runNumber: githubId,
    attempt: githubId,
    result,
  }),
  z.strictObject({
    kind: z.literal('approval'),
    scope: z.enum(['merge', 'deploy', 'rollback', 'permissions']),
    target: label,
    approver: label,
  }),
  z.strictObject({ kind: z.literal('merge'), commit: githubSha }),
  z.strictObject({ kind: z.literal('rollout'), ...release }),
  z.strictObject({
    kind: z.literal('verify'),
    rolloutVersion: githubId.describe(
      'Version of the current rollout event for this target.',
    ),
    ...release,
    check: label,
    verifier: label,
    observed: label,
    result,
  }),
  z.strictObject({ kind: z.literal('rollback'), ...release }),
]);
const issueKey = z.strictObject({
  repository: githubRepo.max(141),
  issue: githubId,
});
export const deliveryLookup = issueKey.extend({
  before: z.int().positive().optional(),
});
export const deliveryFollow = issueKey.extend({
  action: z.enum(['follow', 'cancel']),
  build: label
    .optional()
    .describe(
      'Optional post-merge push workflow filename, e.g. containers.yml.',
    ),
  expectedVersion: githubId,
  expectedControl: z
    .uuid()
    .nullable()
    .describe('Current follow.control from lookup, or null if never followed.'),
});
export const deliveryUpdate = issueKey.extend({
  expectedVersion: z.int().nonnegative(),
  requestKey: z.uuid().toLowerCase(),
  revision: githubSha.describe('Full PR head SHA, including after merge.'),
  at: z.iso
    .datetime({ precision: 3 })
    .describe('Observation time in UTC with milliseconds.'),
  event,
  workflow: z
    .strictObject({
      run: z.uuid(),
      evidence: z
        .strictObject({ node: label, key: label, digest: evidenceDigest })
        .optional(),
    })
    .optional(),
});
export type DeliveryUpdate = z.infer<typeof deliveryUpdate>;
type Issue = z.infer<typeof issueKey>;
export type DeliveryScope = Issue & { owner: string; checkout: string };
export function deliveryScope(
  owner: string,
  github: PersonalGithubView | undefined,
  { repository, issue }: Issue,
): DeliveryScope | null {
  if (
    !github ||
    ![repository, github.checkout].every((repo) =>
      github.repos.some((entry) => entry.repo === repo),
    )
  )
    return null;
  return { owner, checkout: github.checkout, repository, issue };
}
type Event = DeliveryUpdate['event'];
type Plan = Extract<Event, { kind: 'revision' }>;
type Verification = Extract<Event, { kind: 'verify' }>;
export type Receipt = Pick<
  DeliveryUpdate,
  'at' | 'event' | 'revision' | 'workflow'
> & { version: number; writer: string; successor: boolean | null };
type Deployment = {
  release: Extract<Event, { kind: 'rollout' | 'rollback' }>;
  at: string;
  version: number;
  matches: boolean;
  unproven: boolean;
  observations: Map<string, Verification & { at: string }>;
};
const key = ({ target, check }: { target: string; check: string }) =>
  `${target}/${check}`;

export class Delivery {
  private plan?: Plan;
  private readonly roles = new Map<string, 'review' | 'implementation'>();
  private readonly activeChecks = new Set<string>();
  private readonly checks = new Map<string, Extract<Event, { kind: 'ci' }>>();
  private readonly targets = new Map<string, Deployment>();
  private readonly timeline: (Receipt & { summary: string })[] = [];
  revision = '';
  merged: string | null = null;
  private mergeApprovalRecorded = false;
  constructor(rows: Receipt[]) {
    for (const row of rows) this.apply(row);
  }
  get version() {
    return this.timeline.length;
  }
  get pull() {
    return this.plan?.pull;
  }
  apply(row: Receipt) {
    const last = this.timeline.at(-1);
    if (row.version !== this.version + 1 || (last && row.at < last.at))
      throw Error('Out of order evidence');
    const role = row.event.kind === 'verify' ? 'review' : 'implementation';
    const previous = this.roles.get(row.writer);
    if (previous && previous !== role)
      throw Error('Separate implementation and review threads required');
    const summary = this.record(row);
    this.roles.set(row.writer, role);
    this.timeline.push({ ...row, summary });
  }
  private record({
    event: e,
    revision,
    successor,
    version,
    at,
  }: Receipt): string {
    if (e.kind === 'revision') {
      if (
        revision === this.revision ||
        e.reviewer === e.implementer ||
        new Set(e.checks).size !== e.checks.length ||
        new Set(e.criteria.map(key)).size !== e.criteria.length
      )
        throw Error('Invalid plan');
      this.plan = e;
      this.revision = revision;
      this.merged = null;
      this.mergeApprovalRecorded = false;
      this.activeChecks.clear();
      this.targets.clear();
      return `PR ${e.pull} · ${revision.slice(0, 12)} · ${e.implementer} → ${e.reviewer}`;
    }
    const plan = this.plan;
    if (!plan || revision !== this.revision) throw Error('Inactive revision');
    switch (e.kind) {
      case 'ci': {
        if (!plan.checks.includes(e.check)) throw Error('Unexpected check');
        const runKey = `${revision}/${e.check}`;
        const previous = this.checks.get(runKey);
        if (
          previous &&
          (e.runNumber < previous.runNumber ||
            (e.runNumber === previous.runNumber &&
              (e.run !== previous.run ||
                e.attempt < previous.attempt ||
                (e.attempt === previous.attempt &&
                  previous.result !== 'unknown'))))
        )
          throw Error('Stale workflow result');
        this.checks.set(runKey, e);
        this.activeChecks.add(e.check);
        return `${e.check} · ${e.result} · run ${e.run}`;
      }
      case 'approval':
        if (e.scope === 'merge') this.mergeApprovalRecorded = true;
        return `${e.approver} · ${e.scope} · ${e.target}`;
      case 'merge':
        if (this.merged) throw Error('Merge already recorded');
        this.merged = e.commit;
        return e.commit.slice(0, 12);
    }
    if (!this.merged || !plan.criteria.some((c) => c.target === e.target))
      throw Error('Unknown delivery target');
    const build = `${e.target} · ${e.deployed.slice(0, 12)}${e.digest ? ` · sha256:${e.digest.slice(0, 12)}` : ''}`;
    if (e.kind !== 'verify') {
      const matches =
        e.kind === 'rollout' &&
        (e.deployed === this.merged || successor === true);
      this.targets.set(e.target, {
        release: e,
        at,
        version,
        matches,
        unproven: successor === null,
        observations: new Map(),
      });
      return build + (successor ? ' · proven successor' : '');
    }
    const current = this.targets.get(e.target);
    const expected = plan.criteria.find((c) => key(c) === key(e))?.expected;
    if (
      !current?.matches ||
      e.rolloutVersion !== current.version ||
      at <= (current.observations.get(e.check)?.at ?? current.at) ||
      !expected ||
      current.release.deployed !== e.deployed ||
      current.release.digest !== e.digest ||
      e.verifier !== plan.reviewer ||
      (e.result === 'pass' && e.observed !== expected)
    )
      throw Error('Verification does not match the review plan');
    current.observations.set(e.check, { ...e, at });
    return `${build} · ${e.verifier} · ${e.check}: expected ${expected}, observed ${e.observed} · ${e.result}`;
  }
  view(checkout: string, before = this.version + 1) {
    const plan = this.plan;
    if (!plan) return null;
    const pending: {
      target: string;
      check: string;
      reason: string;
      owner: string;
    }[] = [];
    for (const check of plan.checks) {
      const result = this.activeChecks.has(check)
        ? this.checks.get(`${this.revision}/${check}`)?.result
        : undefined;
      if (result !== 'pass')
        pending.push({
          target: 'ci',
          check,
          reason: result ?? 'missing',
          owner: plan.implementer,
        });
    }
    const ciPending = pending.length > 0;
    if (!this.merged)
      pending.push({
        target: checkout,
        check: 'merge',
        reason: 'missing',
        owner: 'owner',
      });
    let rollback = false;
    for (const { target, check } of plan.criteria) {
      const deployment = this.targets.get(target);
      const observed = deployment?.observations.get(check);
      if (observed?.result === 'pass') continue;
      const rolledBack = deployment?.release.kind === 'rollback';
      rollback ||= rolledBack;
      const reason = !deployment
        ? 'awaiting rollout'
        : rolledBack
          ? 'rolled back'
          : deployment.unproven
            ? 'ancestry unavailable'
            : !deployment.matches
              ? 'revision mismatch'
              : observed
                ? `${observed.result}: ${observed.observed}`
                : 'independent check missing';
      pending.push({
        target,
        check,
        reason,
        owner: deployment?.matches ? plan.reviewer : plan.implementer,
      });
    }
    const state = rollback
      ? 'rolled-back'
      : ciPending
        ? 'checks-pending'
        : !this.merged
          ? 'merge-pending'
          : pending.length
            ? 'verification-pending'
            : 'verified';
    const end = Math.min(this.version, before - 1);
    const start = Math.max(0, end - 20);
    return {
      version: this.version,
      checkout,
      pull: plan.pull,
      revision: this.revision,
      merged: this.merged,
      mergeApprovalRecorded: this.mergeApprovalRecorded,
      checks: plan.checks.map((check) =>
        this.activeChecks.has(check)
          ? this.checks.get(`${this.revision}/${check}`)
          : null,
      ),
      plan,
      state,
      pending,
      history: this.timeline
        .slice(start, end)
        .reverse()
        .map(({ version, at, event, revision, workflow, summary }) => ({
          version,
          at,
          kind: event.kind,
          summary,
          revision,
          event,
          workflow: workflow ?? null,
        })),
      ...(start ? { before: start + 1 } : {}),
    };
  }
}
