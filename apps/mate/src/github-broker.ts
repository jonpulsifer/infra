import { z } from 'zod';
import {
  type GithubAction,
  GithubActionSchema,
  type GithubBrokerPolicy,
  GithubBrokerPolicySchema,
  type GithubProvenanceSubject,
  githubId,
  githubPathsAllowed,
  githubRef,
  githubSha,
} from './github-action-policy.ts';
import type { GithubApp, GithubRepositorySession } from './github-app.ts';
import { rebaseGithubBranch } from './github-rebase.ts';
import {
  readGithubRef,
  readPinnedGithubFile,
  requireGithub,
} from './github-repository-trust.ts';

export {
  type GithubAction,
  GithubActionSchema,
  type GithubBrokerPolicy,
  GithubBrokerPolicySchema,
  type GithubProvenanceSubject,
} from './github-action-policy.ts';
export { GithubBrokerDenied } from './github-repository-trust.ts';

const repository = z.object({ id: githubId, full_name: z.string() });
const side = z.object({
  ref: githubRef,
  sha: githubSha,
  repo: repository.nullable(),
});
const pull = z.object({
  number: githubId,
  state: z.enum(['open', 'closed']),
  title: z.string(),
  draft: z.boolean(),
  merged: z.boolean(),
  head: side,
  base: side,
  user: z.object({ id: githubId, login: z.string(), type: z.string() }),
  changed_files: z.number().int().min(0),
  mergeable_state: z.string(),
});
const file = z
  .object({
    filename: z.string(),
    previous_filename: z.string().optional(),
    status: z.enum([
      'added',
      'removed',
      'modified',
      'renamed',
      'changed',
      'copied',
      'unchanged',
    ]),
  })
  .refine(
    (v) =>
      !['renamed', 'copied'].includes(v.status) ||
      v.previous_filename !== undefined,
  );
const files = z.array(file);
const comparison = z.object({
  status: z.enum(['ahead', 'diverged']),
  merge_base_commit: z.object({ sha: githubSha }),
  files: files.max(299),
});

async function compare(
  api: GithubRepositorySession,
  base: string,
  head: string,
) {
  return comparison.parse(
    await api.request(`/compare/${base}...${head}?per_page=1`),
  );
}
const maximumPages = 10;
const pageSize = 100;
type RepoPolicy = z.output<typeof GithubBrokerPolicySchema>[number];
type Guard = NonNullable<RepoPolicy['draft']>;
type Pull = z.infer<typeof pull>;
type Permissions = Record<string, 'read' | 'write'>;

export interface GithubBrokerOptions {
  /** Effective server-owned policy for one workflow principal. Default: deny everything. */
  readonly policy?: GithubBrokerPolicy;
  /** Verify a durable server-owned attestation, not worker input or GitHub author alone. */
  readonly verifyProvenance?: (
    subject: GithubProvenanceSubject,
  ) => Promise<boolean>;
}

async function pages<S extends z.ZodType>(
  api: GithubRepositorySession,
  path: string,
  schema: z.ZodArray<S>,
  key?: string,
) {
  const entries: z.output<S>[] = [];
  for (let page = 1; page <= maximumPages; page++) {
    const body = await api.request(
      `${path}${path.includes('?') ? '&' : '?'}per_page=${pageSize}&page=${page}`,
    );
    const batch = schema.parse(
      key ? z.object({ [key]: schema }).parse(body)[key] : body,
    );
    requireGithub(batch.length <= pageSize, 'invalid page');
    entries.push(...batch);
    if (batch.length < pageSize) return entries;
  }
  requireGithub(false, 'GitHub listing exceeds broker limit');
}

async function getPull(
  api: GithubRepositorySession,
  number: number,
  id: number,
) {
  const pr = pull.parse(await api.request(`/pulls/${number}`));
  requireGithub(
    pr.number === number && pr.base.repo?.id === id,
    'unexpected pull request',
  );
  return pr;
}

function allowedFiles(list: z.output<typeof files>, guard: Guard) {
  requireGithub(
    githubPathsAllowed(
      list.flatMap((f) =>
        f.previous_filename ? [f.filename, f.previous_filename] : [f.filename],
      ),
      guard.allowedPaths,
    ),
    'changed paths are outside policy',
  );
}

function sameRepo(repo: z.infer<typeof repository> | null, policy: RepoPolicy) {
  return (
    repo?.id === policy.repositoryId &&
    repo.full_name.toLowerCase() === policy.repo
  );
}

async function currentRefs(
  api: GithubRepositorySession,
  base: string,
  baseSha: string,
  head?: string,
  headSha?: string,
) {
  requireGithub(
    (await readGithubRef(api, base)) === baseSha,
    'base ref changed',
  );
  if (head)
    requireGithub(
      (await readGithubRef(api, head)) === headSha,
      'head ref changed',
    );
}

function botBranch(guard: Guard, branch: string) {
  requireGithub(
    branch !== guard.base && branch.startsWith(`${guard.bot.branchPrefix}/`),
    'head is outside bot branch namespace',
  );
}

/**
 * Server-only connector. Build it from trusted, principal-specific policy; never
 * accept policy, App sessions or provenance hooks from a workflow. Callers must
 * route worker requests here rather than through the legacy token issuer.
 * Do not enable rebase without Git on the broker host, or merge if the App can
 * bypass the enforced base rules.
 */
export class GithubBroker {
  private readonly policy: ReadonlyMap<string, RepoPolicy>;
  private readonly verifyProvenance: NonNullable<
    GithubBrokerOptions['verifyProvenance']
  >;

  constructor(
    private readonly app: Pick<GithubApp, 'withRepositorySession'>,
    options: GithubBrokerOptions = {},
  ) {
    this.policy = new Map(
      GithubBrokerPolicySchema.parse(options.policy ?? []).map((row) => [
        row.repo,
        row,
      ]),
    );
    this.verifyProvenance = options.verifyProvenance ?? (async () => false);
  }

  private session<T>(
    policy: RepoPolicy,
    permissions: Permissions,
    use: (api: GithubRepositorySession) => Promise<T>,
  ) {
    return this.app.withRepositorySession(
      policy.repo,
      permissions,
      async (api) => {
        const identity = repository.parse(await api.request(''));
        requireGithub(
          sameRepo(identity, policy),
          'repository identity changed',
        );
        return use(api);
      },
    );
  }

  private async attest(subject: GithubProvenanceSubject) {
    requireGithub(
      (await this.verifyProvenance(subject)) === true,
      'no matching trusted provenance',
    );
  }

  async execute(input: GithubAction) {
    const action = GithubActionSchema.parse(input);
    const policy = this.policy.get(action.repo);
    requireGithub(policy, 'repository is not granted');
    switch (action.action) {
      case 'read-pull': {
        requireGithub(policy.read, 'pull request read is not granted');
        return this.session(policy, { pull_requests: 'read' }, async (api) => {
          const pr = await getPull(api, action.number, policy.repositoryId);
          return {
            kind: 'pull' as const,
            number: pr.number,
            title: pr.title,
            state: pr.state,
            draft: pr.draft,
            merged: pr.merged,
            base: pr.base.ref,
            baseSha: pr.base.sha,
            head: pr.head.ref,
            headSha: pr.head.sha,
          };
        });
      }
      case 'read-trusted-file': {
        const pin = policy.trust;
        requireGithub(pin, 'trusted file read is not granted');
        requireGithub(
          pin.paths.includes(action.path),
          'trusted file read is not granted',
        );
        return this.session(policy, { contents: 'read' }, (api) =>
          readPinnedGithubFile(api, pin, action.path),
        );
      }
      case 'create-draft':
        return this.draft(policy, action);
      case 'add-label': {
        const grant = policy.label;
        requireGithub(grant, 'label is not granted');
        requireGithub(
          grant.labels.includes(action.label),
          'label is not granted',
        );
        const permissions = {
          contents: 'read',
          pull_requests: 'read',
        } as const;
        const verify = async (api: GithubRepositorySession) => {
          const pr = await getPull(api, action.number, policy.repositoryId);
          requireGithub(
            pr.state === 'open' &&
              !pr.merged &&
              sameRepo(pr.base.repo, policy) &&
              pr.base.ref === grant.base &&
              pr.head.sha === action.headSha &&
              pr.base.sha === action.baseSha,
            'pull request snapshot does not match',
          );
          await currentRefs(api, grant.base, action.baseSha);
        };
        await this.session(policy, permissions, verify);
        return this.session(
          policy,
          { ...permissions, issues: 'write' },
          async (api) => {
            await verify(api);
            await api.request(`/issues/${action.number}/labels`, 'POST', {
              labels: [action.label],
            });
            return {
              kind: 'label-added' as const,
              number: action.number,
              label: action.label,
            };
          },
        );
      }
      case 'rerun-failed':
        return this.guardPull(policy, action, policy.rerun);
      case 'rebase-bot':
        return this.guardPull(policy, action, policy.rebase);
      case 'merge':
        return this.guardPull(policy, action, policy.merge);
    }
  }

  private async draft(
    policy: RepoPolicy,
    action: Extract<GithubAction, { action: 'create-draft' }>,
  ) {
    const guard = policy.draft;
    requireGithub(guard, 'draft creation is not granted');
    botBranch(guard, action.head);
    const verify = (api: GithubRepositorySession) =>
      currentRefs(api, guard.base, action.baseSha, action.head, action.headSha);
    await this.session(policy, { contents: 'read' }, async (api) => {
      await verify(api);
      await this.attest({
        action: action.action,
        repo: policy.repo,
        repositoryId: policy.repositoryId,
        pullNumber: null,
        botUserId: guard.bot.authorId,
        head: action.head,
        headSha: action.headSha,
        base: guard.base,
        baseSha: action.baseSha,
      });
      const diff = await compare(api, action.baseSha, action.headSha);
      requireGithub(
        diff.status === 'ahead' &&
          diff.merge_base_commit.sha === action.baseSha,
        'draft head is not based on the current base',
      );
      allowedFiles(diff.files, guard);
    });
    return this.session(
      policy,
      { contents: 'read', pull_requests: 'write' },
      async (api) => {
        await verify(api);
        const pr = z
          .object({
            number: githubId,
            draft: z.literal(true),
            head: side,
            base: side,
          })
          .parse(
            await api.request('/pulls', 'POST', {
              head: action.head,
              base: guard.base,
              title: action.title,
              body: action.body,
              draft: true,
              maintainer_can_modify: false,
            }),
          );
        requireGithub(
          sameRepo(pr.head.repo, policy) &&
            sameRepo(pr.base.repo, policy) &&
            pr.head.ref === action.head &&
            pr.base.ref === guard.base &&
            pr.head.sha === action.headSha &&
            pr.base.sha === action.baseSha,
          'draft created but GitHub returned a changed snapshot',
        );
        return {
          kind: 'draft-created' as const,
          number: pr.number,
          headSha: action.headSha,
        };
      },
    );
  }

  private async guardPull(
    policy: RepoPolicy,
    action: Extract<
      GithubAction,
      { action: 'merge' | 'rebase-bot' | 'rerun-failed' }
    >,
    guard: Guard | undefined,
  ) {
    requireGithub(guard, 'action is not granted');
    const refetch = async (api: GithubRepositorySession) => {
      const pr = await getPull(api, action.number, policy.repositoryId);
      requireGithub(
        pr.state === 'open' &&
          !pr.merged &&
          sameRepo(pr.head.repo, policy) &&
          sameRepo(pr.base.repo, policy) &&
          pr.base.ref === guard.base &&
          pr.head.sha === action.headSha &&
          pr.base.sha === action.baseSha &&
          pr.user.type === 'Bot' &&
          pr.user.id === guard.bot.authorId &&
          /^[a-z0-9-]+\[bot\]$/i.test(pr.user.login),
        'pull request is not the authorized bot snapshot',
      );
      botBranch(guard, pr.head.ref);
      await currentRefs(
        api,
        guard.base,
        action.baseSha,
        pr.head.ref,
        action.headSha,
      );
      return pr;
    };
    const read: Permissions = { contents: 'read', pull_requests: 'read' };
    if (action.action === 'merge') read.checks = 'read';
    if (action.action === 'rerun-failed') read.actions = 'read';
    const attest = (pr: Pull) =>
      this.attest({
        action: action.action,
        repo: policy.repo,
        repositoryId: policy.repositoryId,
        pullNumber: action.number,
        botUserId: guard.bot.authorId,
        head: pr.head.ref,
        headSha: action.headSha,
        base: guard.base,
        baseSha: action.baseSha,
        ...(action.action === 'rerun-failed'
          ? { runId: action.runId, attempt: action.attempt }
          : {}),
      });
    const verify = async (api: GithubRepositorySession) => {
      const pr = await refetch(api);
      await attest(pr);
      const diff = await compare(api, action.baseSha, action.headSha);
      requireGithub(
        diff.files.length === pr.changed_files &&
          new Set(diff.files.map((f) => f.filename)).size === diff.files.length,
        'incomplete changed files',
      );
      allowedFiles(diff.files, guard);
      if (action.action === 'merge') {
        requireGithub(policy.merge, 'merge is not granted');
        requireGithub(
          diff.status === 'ahead' &&
            diff.merge_base_commit.sha === action.baseSha,
          'merge head is not up to date with the protected base',
        );
        await verifyMerge(api, action, pr, policy.merge);
      }
      if (action.action === 'rerun-failed') {
        requireGithub(policy.rerun, 'rerun is not granted');
        await verifyRun(api, action, pr, policy.rerun);
      }
      return pr;
    };
    const checked = await this.session(policy, read, verify);
    if (action.action === 'rebase-bot') {
      return this.session(policy, read, async (api) => {
        const headSha = await rebaseGithubBranch(
          {
            repo: policy.repo,
            base: guard.base,
            baseSha: action.baseSha,
            head: checked.head.ref,
            headSha: action.headSha,
            allowedPaths: guard.allowedPaths,
            authorId: guard.bot.authorId,
            botLogin: checked.user.login,
          },
          api,
          (write) =>
            this.session(
              policy,
              { ...read, contents: 'write' },
              async (writer) => {
                const now = await refetch(writer);
                requireGithub(
                  now.head.ref === checked.head.ref,
                  'head ref changed',
                );
                await attest(now);
                await write(writer);
              },
            ),
        );
        return {
          kind: 'rebased' as const,
          number: action.number,
          previousHeadSha: action.headSha,
          headSha,
        };
      });
    }
    return this.session(
      policy,
      {
        ...read,
        ...(action.action === 'merge'
          ? { contents: 'write' }
          : { actions: 'write' }),
      },
      async (api) => {
        const now = await verify(api);
        const final = await refetch(api);
        requireGithub(
          now.head.ref === checked.head.ref &&
            final.head.ref === now.head.ref &&
            final.draft === now.draft &&
            final.mergeable_state === now.mergeable_state &&
            final.changed_files === now.changed_files,
          'pull request changed during checks',
        );
        if (action.action === 'merge') {
          const result = z
            .object({ merged: z.literal(true), sha: githubSha })
            .parse(
              await api.request(`/pulls/${action.number}/merge`, 'PUT', {
                sha: action.headSha,
                merge_method: 'squash',
              }),
            );
          return {
            kind: 'merged' as const,
            number: action.number,
            sha: result.sha,
          };
        }
        requireGithub(policy.rerun, 'rerun is not granted');
        await verifyRun(api, action, final, policy.rerun);
        await api.request(
          `/actions/runs/${action.runId}/rerun-failed-jobs`,
          'POST',
        );
        return {
          kind: 'rerun-requested' as const,
          runId: action.runId,
          attempt: action.attempt,
        };
      },
    );
  }
}

const review = z.object({
  id: githubId,
  state: z.enum([
    'APPROVED',
    'CHANGES_REQUESTED',
    'COMMENTED',
    'DISMISSED',
    'PENDING',
  ]),
  user: z.object({ id: githubId, type: z.string() }).nullable(),
  commit_id: githubSha.nullable(),
});
const check = z.object({
  id: githubId,
  name: z.string(),
  head_sha: githubSha,
  status: z.string(),
  conclusion: z.string().nullable(),
  app: z.object({ id: githubId }).nullable(),
});

async function verifyMerge(
  api: GithubRepositorySession,
  action: Extract<GithubAction, { action: 'merge' }>,
  pr: Pull,
  grant: NonNullable<RepoPolicy['merge']>,
) {
  requireGithub(
    !pr.draft && pr.mergeable_state === 'clean',
    'pull request is not ready to merge',
  );
  // GitHub's merge endpoint binds head SHA only. Require protected base and deploy without App bypasses.
  z.object({
    name: z.literal(grant.base),
    protected: z.literal(true),
    commit: z.object({ sha: z.literal(action.baseSha) }),
  }).parse(await api.request(`/branches/${encodeURIComponent(grant.base)}`));
  const rules = await pages(
    api,
    `/rules/branches/${encodeURIComponent(grant.base)}`,
    z.array(z.object({ type: z.string(), parameters: z.unknown() })),
  );
  const reviewRule = z.object({
    dismiss_stale_reviews_on_push: z.literal(true),
    require_last_push_approval: z.literal(true),
    required_approving_review_count: z.number().min(grant.minimumApprovals),
  });
  const statusRule = z.object({
    strict_required_status_checks_policy: z.literal(true),
    required_status_checks: z.array(
      z.object({
        context: z.string(),
        integration_id: githubId.nullable().optional(),
      }),
    ),
  });
  requireGithub(
    rules.some(
      (r) =>
        r.type === 'pull_request' && reviewRule.safeParse(r.parameters).success,
    ),
    'protected base needs a strict review rule',
  );
  const enforcedChecks = rules.flatMap((r) => {
    if (r.type !== 'required_status_checks') return [];
    const result = statusRule.safeParse(r.parameters);
    return result.success ? result.data.required_status_checks : [];
  });
  requireGithub(
    grant.checks.every((c) =>
      enforcedChecks.some(
        (r) => r.context === c.name && r.integration_id === c.appId,
      ),
    ),
    'protected base needs strict required checks pinned to their Apps',
  );
  const reviews = await pages(
    api,
    `/pulls/${pr.number}/reviews`,
    z.array(review),
  );
  requireGithub(
    new Set(reviews.map((r) => r.id)).size === reviews.length,
    'duplicate review page',
  );
  const latest = new Map<number, z.output<typeof review>>();
  // GitHub returns reviews chronologically; an older pending ID can be submitted later.
  for (const r of reviews) {
    if (!r.user || r.state === 'COMMENTED' || r.state === 'PENDING') continue;
    // A dismissal cannot restore an earlier approval.
    latest.set(r.user.id, r);
  }
  requireGithub(
    ![...latest.values()].some((r) => r.state === 'CHANGES_REQUESTED'),
    'changes were requested',
  );
  const approved = [...latest.entries()].filter(
    ([id, r]) =>
      id !== pr.user.id &&
      grant.reviewerIds.includes(id) &&
      r.user?.type === 'User' &&
      r.state === 'APPROVED' &&
      r.commit_id === action.headSha,
  );
  requireGithub(
    approved.length >= grant.minimumApprovals,
    'not enough current approvals from trusted reviewers',
  );
  const checks = await pages(
    api,
    `/commits/${action.headSha}/check-runs?filter=latest`,
    z.array(check),
    'check_runs',
  );
  requireGithub(
    new Set(checks.map((c) => c.id)).size === checks.length,
    'duplicate check page',
  );
  for (const rule of grant.checks) {
    const matching = checks.filter(
      (c) => c.name === rule.name && c.app?.id === rule.appId,
    );
    requireGithub(
      matching.length === 1 &&
        matching[0]?.head_sha === action.headSha &&
        matching[0].status === 'completed' &&
        matching[0].conclusion === 'success',
      'required check is not successful for this head and App',
    );
  }
}

async function verifyRun(
  api: GithubRepositorySession,
  action: Extract<GithubAction, { action: 'rerun-failed' }>,
  pr: Pull,
  grant: NonNullable<RepoPolicy['rerun']>,
) {
  const run = z
    .object({
      id: githubId,
      run_attempt: githubId,
      workflow_id: githubId,
      path: z.string(),
      event: z.literal('pull_request'),
      head_sha: githubSha,
      head_branch: githubRef,
      status: z.literal('completed'),
      conclusion: z.enum(['failure', 'timed_out']),
      repository,
      head_repository: repository,
      pull_requests: z.array(
        z.object({
          number: githubId,
          head: z.object({
            sha: githubSha,
            ref: githubRef,
            repo: z.object({ id: githubId }),
          }),
          base: z.object({
            sha: githubSha,
            ref: githubRef,
            repo: z.object({ id: githubId }),
          }),
        }),
      ),
    })
    .parse(await api.request(`/actions/runs/${action.runId}`));
  // GitHub returns the workflow path with an optional @ref suffix in run metadata.
  const runPath = run.path.split('@', 1)[0];
  const workflow = z
    .object({ id: githubId, path: z.string() })
    .parse(await api.request(`/actions/workflows/${run.workflow_id}`));
  const allowed = grant.workflows.some(
    (w) =>
      w.id === run.workflow_id &&
      w.id === workflow.id &&
      w.path === runPath &&
      w.path === workflow.path,
  );
  requireGithub(
    allowed &&
      run.id === action.runId &&
      run.run_attempt === action.attempt &&
      run.head_sha === action.headSha &&
      run.head_branch === pr.head.ref &&
      run.repository.id === pr.base.repo?.id &&
      run.head_repository.id === pr.head.repo?.id &&
      run.pull_requests.length === 1 &&
      run.pull_requests.some(
        (p) =>
          p.number === pr.number &&
          p.head.sha === action.headSha &&
          p.head.ref === pr.head.ref &&
          p.head.repo.id === pr.head.repo?.id &&
          p.base.sha === action.baseSha &&
          p.base.ref === pr.base.ref &&
          p.base.repo.id === pr.base.repo?.id,
      ),
    'run does not match the authorized failed workflow and PR',
  );
}

/** This and GithubAction are the only wire types that a worker needs. */
export type GithubBrokerResult = Awaited<ReturnType<GithubBroker['execute']>>;
