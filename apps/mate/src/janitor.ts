import { z } from 'zod';
import {
  githubId,
  githubRef,
  githubRepo,
  githubSha,
} from './github-action-policy.ts';
import type { GithubApp } from './github-app.ts';
import { GithubBroker } from './github-broker.ts';

const identity = z.object({ id: githubId, full_name: z.string() });
const side = z.object({
  ref: githubRef,
  sha: githubSha,
  repo: identity.nullable(),
});
const pull = z.object({
  number: githubId,
  state: z.enum(['open', 'closed']),
  draft: z.boolean(),
  merged: z.boolean(),
  mergeable: z.boolean().nullable(),
  mergeable_state: z.string(),
  user: z.object({ id: githubId }),
  head: side,
  base: side,
});
const checkRun = z.object({
  id: githubId,
  head_sha: githubSha,
  name: z.string(),
  app: z.object({ id: githubId }).nullable(),
  status: z.string(),
  conclusion: z.string().nullable(),
});
const run = z.object({
  id: githubId,
  workflow_id: githubId,
  run_attempt: githubId,
  head_sha: githubSha,
  head_branch: githubRef,
  repository: identity,
  head_repository: identity.nullable(),
  event: z.string(),
  status: z.string(),
  conclusion: z.string().nullable(),
});
export const janitorBinding = z.strictObject({
  repository: githubRepo,
  sourceSha: githubSha,
  repositoryId: githubId,
  number: githubId,
  botUserId: githubId,
  head: githubRef,
  headSha: githubSha,
  base: githubRef,
  baseSha: githubSha.optional(),
  checks: z
    .array(z.strictObject({ name: z.string().min(1), appId: githubId }))
    .min(1)
    .max(100),
  retry: z.strictObject({ runId: githubId, workflowId: githubId }).optional(),
});
export type JanitorBinding = z.input<typeof janitorBinding>;
type Read = (path: string) => Promise<unknown>;
const brokerPull = z.object({
  kind: z.literal('pull'),
  number: githubId,
  state: z.string(),
  draft: z.boolean(),
  merged: z.boolean(),
  head: githubRef,
  base: githubRef,
  headSha: githubSha,
  baseSha: githubSha,
});
export type JanitorReader = <T>(
  binding: JanitorBinding,
  use: (read: Read, readPull: () => Promise<unknown>) => Promise<T>,
) => Promise<T>;

export function githubJanitorReader(
  app: Pick<GithubApp, 'withRepositorySession'>,
): JanitorReader {
  return (binding, use) => {
    const { repository: repo, repositoryId, number } = binding;
    const broker = new GithubBroker(app, {
      policy: [{ repo, repositoryId, read: true }],
    });
    return app.withRepositorySession(
      repo,
      {
        contents: 'read',
        pull_requests: 'read',
        checks: 'read',
        actions: 'read',
      },
      (session) =>
        use(
          (path) => session.request(path, 'GET'),
          () => broker.execute({ action: 'read-pull', repo, number }),
        ),
    );
  };
}

const report = (decision: string) => ({
  mode: 'shadow',
  cleanup: 'report-only',
  mutations: 0,
  decision,
});

export async function inspectJanitor(
  repository: string,
  provenance: unknown,
  withReader?: JanitorReader,
  verifyDependency?: (read: Read) => Promise<boolean>,
) {
  const parsed = janitorBinding.safeParse(provenance);
  if (!parsed.success || parsed.data.repository !== repository)
    return report('no-trusted-pr-provenance');
  if (!withReader) return report('read-unavailable');
  const p = parsed.data;
  try {
    return await withReader(p, async (read, readBrokerPull) => {
      const sameRepo = (repo: z.infer<typeof identity> | null) =>
        repo?.id === p.repositoryId &&
        repo.full_name.toLowerCase() === repository;
      const pullPath = `/pulls/${p.number}`;
      const readPull = async () => {
        const broker = brokerPull.parse(await readBrokerPull());
        const raw = pull.parse(await read(pullPath));
        if (
          !(
            broker.number === raw.number &&
            broker.state === raw.state &&
            broker.draft === raw.draft &&
            broker.merged === raw.merged &&
            broker.head === raw.head.ref &&
            broker.base === raw.base.ref &&
            broker.headSha === raw.head.sha &&
            broker.baseSha === raw.base.sha
          )
        )
          return null;
        return raw;
      };
      const readRef = async (ref: string) => {
        const path = ref.split('/').map(encodeURIComponent).join('/');
        const found = z
          .object({
            ref: z.string(),
            object: z.object({ sha: githubSha, type: z.literal('commit') }),
          })
          .parse(await read(`/git/ref/heads/${path}`));
        if (found.ref !== `refs/heads/${ref}`) throw new Error('Wrong ref');
        return found.object.sha;
      };
      const current = (pr: z.infer<typeof pull>) =>
        pr.number === p.number &&
        pr.state === 'open' &&
        !pr.merged &&
        !pr.draft &&
        pr.user.id === p.botUserId &&
        p.head !== p.base &&
        sameRepo(pr.head.repo) &&
        sameRepo(pr.base.repo) &&
        pr.head.ref === p.head &&
        pr.base.ref === p.base &&
        pr.head.sha === p.headSha &&
        (p.baseSha === undefined || pr.base.sha === p.baseSha);
      const pr = await readPull();
      if (!pr || !sameRepo(identity.parse(await read(''))) || !current(pr))
        return report('pr-provenance-mismatch');
      const pinsMatch = async () => {
        const [head, base] = await Promise.all([
          readRef(p.head),
          readRef(p.base),
        ]);
        return head === pr.head.sha && base === pr.base.sha;
      };
      if (!(await pinsMatch())) return report('refs-changed');
      const checks = z
        .object({
          total_count: z.number().int().nonnegative(),
          check_runs: z.array(checkRun).max(100),
        })
        .parse(
          await read(
            `/commits/${pr.head.sha}/check-runs?filter=latest&per_page=100`,
          ),
        );
      if (
        checks.total_count !== checks.check_runs.length ||
        new Set(checks.check_runs.map((c) => c.id)).size !==
          checks.total_count ||
        checks.check_runs.some((c) => c.head_sha !== pr.head.sha)
      )
        return report('incomplete-check-evidence');
      const matches = p.checks.map(({ name, appId }) =>
        checks.check_runs.filter((c) => c.name === name && c.app?.id === appId),
      );
      if (verifyDependency) {
        if (matches.some((matched) => matched.length !== 1))
          return report('unverified-check-identity');
        if (!(await verifyDependency(read)))
          return report('dependency-delta-mismatch');
      }
      const results = matches.map((matched) => {
        const first = matched.length === 1 ? matched[0] : undefined;
        return first?.status === 'completed' ? first.conclusion : null;
      });
      const checksState = results.every((result) => result === 'success')
        ? 'passed'
        : results.some((result) => result === null)
          ? 'unconfirmed'
          : 'not-passed';
      let decision = 'report-only';
      let runAttempt: number | null = null;
      if (
        pr.mergeable === true &&
        pr.mergeable_state === 'behind' &&
        checksState === 'passed'
      ) {
        decision = 'would-rebase';
      } else if (
        pr.mergeable === true &&
        ['clean', 'blocked', 'unstable'].includes(pr.mergeable_state) &&
        checksState === 'not-passed' &&
        p.retry &&
        results.some((r) => r === 'failure' || r === 'timed_out')
      ) {
        const r = run.parse(await read(`/actions/runs/${p.retry.runId}`));
        if (
          r.id === p.retry.runId &&
          r.workflow_id === p.retry.workflowId &&
          r.head_sha === pr.head.sha &&
          r.head_branch === p.head &&
          r.event === 'pull_request' &&
          sameRepo(r.repository) &&
          sameRepo(r.head_repository) &&
          r.status === 'completed' &&
          ['failure', 'timed_out'].includes(r.conclusion ?? '')
        ) {
          runAttempt = r.run_attempt;
          decision =
            runAttempt === 1 ? 'would-retry-once' : 'retry-budget-exhausted';
        }
      }
      const final = await readPull();
      if (
        !final ||
        !current(final) ||
        final.base.sha !== pr.base.sha ||
        final.mergeable_state !== pr.mergeable_state ||
        final.mergeable !== pr.mergeable ||
        !(await pinsMatch())
      )
        return report('refs-or-pr-changed');
      return {
        ...report(decision),
        pull: pr.number,
        sourceSha: p.sourceSha,
        headSha: pr.head.sha,
        baseSha: pr.base.sha,
        checks: checksState,
        runAttempt,
      };
    });
  } catch {
    return report('read-unavailable');
  }
}

export async function verifyJanitorAttribution(
  app: Pick<GithubApp, 'withRepositorySession'>,
  repository: string,
  sourceSha: string,
  request: Pick<JanitorBinding, 'number' | 'headSha' | 'checks'>,
  verifyDependency: (read: Read) => Promise<boolean>,
): Promise<JanitorBinding | null> {
  const binding = await app.withRepositorySession(
    repository,
    { contents: 'read', pull_requests: 'read' },
    async (session) => {
      const repo = identity.parse(await session.request('', 'GET'));
      const pr = pull.parse(
        await session.request(`/pulls/${request.number}`, 'GET'),
      );
      if (
        repo.full_name.toLowerCase() !== repository ||
        pr.number !== request.number ||
        pr.head.sha !== request.headSha ||
        pr.head.sha === sourceSha ||
        pr.base.sha !== sourceSha
      )
        return null;
      return janitorBinding.parse({
        repository,
        repositoryId: repo.id,
        sourceSha,
        number: pr.number,
        botUserId: pr.user.id,
        head: pr.head.ref,
        headSha: pr.head.sha,
        base: pr.base.ref,
        baseSha: pr.base.sha,
        checks: request.checks,
      });
    },
  );
  if (!binding) return null;
  const verified = await inspectJanitor(
    repository,
    binding,
    githubJanitorReader(app),
    verifyDependency,
  );
  return 'headSha' in verified ? binding : null;
}
