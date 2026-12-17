import { AutomationConsoleError } from './automation-console-rest.ts';
import { resolvePinnedDependency } from './automation-console-source.ts';
import type { GithubApp } from './github-app.ts';
import { verifyJanitorAttribution } from './janitor.ts';
import type { PostgresJanitorLedger } from './janitor-ledger.ts';
import { workflowDigest } from './workflow.ts';
import {
  dependencyApprovalNode,
  dependencyApprovalWorkflow,
  dependencyCandidate,
  dependencyShadowWorkflow,
} from './workflow-dependency.ts';
import type { PostgresWorkflowEngine, WorkflowRun } from './workflow-ledger.ts';
import {
  type DependencyDecision,
  dependencyDecision,
} from './workflow-review-contract.ts';

export const isDependencyRun = ({ name, version }: WorkflowRun) =>
  name === dependencyShadowWorkflow.name &&
  (version === dependencyShadowWorkflow.version ||
    version === dependencyApprovalWorkflow.version);

export class WorkflowReview {
  constructor(
    private readonly engine: PostgresWorkflowEngine,
    private readonly ledger: PostgresJanitorLedger,
    private readonly source: {
      repository: string;
      github?: Pick<GithubApp, 'withRepositorySession'>;
    } | null,
    private readonly authorized: (owner: string) => boolean,
  ) {}

  async #context(run: WorkflowRun) {
    const { owner, id } = run;
    const original = (await this.engine.handoffs(owner, id)).find(
      ({ node, phase }) =>
        node === dependencyShadowWorkflow.entry && phase === 'input',
    );
    const parsed = dependencyCandidate.safeParse(original?.data);
    if (!parsed.success) return null;
    const candidate = parsed.data;
    const candidateDigest = workflowDigest(candidate);
    const sourceSha = await this.ledger.source(owner, id, candidateDigest);
    if (!sourceSha || sourceSha !== candidate.evidence.sourceCommit)
      return null;
    const decisions = await this.ledger.decisions(owner, id, candidateDigest);
    const evidence = await this.engine.evidence(owner, id);
    const alternative = candidate.alternative;
    const necessity = evidence.find(
      ({ node, key }) => node === 'necessity' && key === 'necessity',
    );
    const keep =
      (alternative === 'stdlib' || alternative === 'subtraction') &&
      necessity?.data &&
      typeof necessity.data === 'object' &&
      'decision' in necessity.data &&
      (necessity.data.decision === 'REPORT_ALTERNATIVE' ||
        necessity.data.decision === 'ALREADY_REPORTED')
        ? alternative
        : null;
    const security =
      run.node === dependencyApprovalNode &&
      run.status === 'human' &&
      run.version === dependencyApprovalWorkflow.version &&
      candidate.advisory === 'present';
    const reviewable = candidate.repository === this.source?.repository;
    return {
      candidate,
      candidateDigest,
      sourceSha,
      decisions,
      keep,
      security,
      reviewable,
    };
  }

  async detail(run: WorkflowRun) {
    const context = await this.#context(run);
    if (!context) return null;
    const {
      candidate,
      candidateDigest,
      sourceSha,
      decisions,
      keep,
      security,
      reviewable,
    } = context;
    const has = (kind: DependencyDecision['kind']) =>
      decisions.some(({ decision }) => decision.kind === kind);
    return {
      candidateDigest,
      sourceSha,
      candidate: {
        repository: candidate.repository,
        package: candidate.package,
        from: candidate.from,
        to: candidate.to,
        evidence: candidate.evidence,
      },
      decisions,
      keep: has('KEEP_DEPENDENCY') ? null : keep,
      security: security && !has('SECURITY_REVIEW'),
      attest:
        reviewable &&
        Boolean(this.source?.github) &&
        !has('TRUSTED_PR') &&
        !(await this.ledger.janitorStarted(run.owner, run.id)),
    };
  }

  async resume(owner: string, id: string, candidateDigest: string) {
    if (!this.authorized(owner))
      throw new AutomationConsoleError(403, 'Crew superadmin required.');
    await this.engine.signal({
      owner,
      runId: id,
      actor: owner,
      node: dependencyApprovalNode,
      requestKey: `security-review:${candidateDigest}`,
      output: { acknowledgment: 'recorded' },
    });
  }

  async record(owner: string, id: string, input: DependencyDecision) {
    if (!this.authorized(owner))
      throw new AutomationConsoleError(403, 'Crew superadmin required.');
    const decision = dependencyDecision.parse(input);
    const run = await this.engine.get(owner, id);
    if (!run || !isDependencyRun(run))
      throw new AutomationConsoleError(404, 'Dependency report not found.');
    const context = await this.#context(run);
    if (!context || context.candidateDigest !== decision.candidateDigest)
      throw new AutomationConsoleError(
        409,
        'The decision does not match the pinned candidate evidence.',
      );
    const {
      candidate,
      candidateDigest,
      sourceSha,
      decisions,
      keep,
      security,
      reviewable,
    } = context;
    const prior = decisions.find(
      ({ decision: saved }) => decision.kind === saved.kind,
    );
    if (prior) {
      if (workflowDigest(prior.decision) === workflowDigest(decision))
        return { id };
      throw new AutomationConsoleError(
        409,
        'That decision has already been recorded.',
      );
    }
    if (decision.kind === 'KEEP_DEPENDENCY' && !keep)
      throw new AutomationConsoleError(
        409,
        'No reported alternative is available to retain.',
      );
    if (decision.kind === 'SECURITY_REVIEW' && !security)
      throw new AutomationConsoleError(
        409,
        'This run is not waiting for security review.',
      );
    let binding: Awaited<ReturnType<typeof verifyJanitorAttribution>> = null;
    if (decision.kind === 'TRUSTED_PR') {
      if (await this.ledger.janitorStarted(owner, id))
        throw new AutomationConsoleError(409, 'Janitor has already started.');
      if (!reviewable || !this.source?.github)
        throw new AutomationConsoleError(
          503,
          'Scoped repository reads are unavailable.',
        );
      binding = await verifyJanitorAttribution(
        this.source.github,
        candidate.repository,
        sourceSha,
        decision,
        async (read) => {
          const repo = { read: <T>(path: string) => read(path) as Promise<T> };
          const base = await resolvePinnedDependency(
            repo,
            sourceSha,
            candidate.package,
          );
          if (
            !base ||
            base.locked.version !== candidate.from ||
            base.manifest !== candidate.evidence.manifest ||
            base.lockfile !== candidate.evidence.lockfile ||
            base.locked.version === candidate.to
          )
            return false;
          const head = await resolvePinnedDependency(
            repo,
            decision.headSha,
            candidate.package,
          );
          return Boolean(
            head?.lockfile && head.locked.version === candidate.to,
          );
        },
      ).catch(() => null);
      if (!binding)
        throw new AutomationConsoleError(
          422,
          'The PR could not be verified against the pinned dependency change and check identities.',
        );
    }
    if (!this.authorized(owner))
      throw new AutomationConsoleError(403, 'Crew superadmin required.');
    const recorded = await this.ledger.record({
      owner,
      runId: id,
      decision,
      sourceSha,
      subject:
        decision.kind === 'KEEP_DEPENDENCY' && keep
          ? {
              owner,
              repository: candidate.repository,
              package: candidate.package,
              alternative: keep,
            }
          : undefined,
      binding: binding ?? undefined,
    });
    if (!recorded) {
      const saved = (
        await this.ledger.decisions(owner, id, candidateDigest)
      ).find(({ decision: entry }) => entry.kind === decision.kind);
      if (!saved || workflowDigest(saved.decision) !== workflowDigest(decision))
        throw new AutomationConsoleError(
          409,
          'The decision was not recorded because it already exists or no longer applies.',
        );
    }
    return { id };
  }
}
