import { expect, test } from 'bun:test';
import {
  githubJanitorReader,
  inspectJanitor,
  type JanitorBinding,
  verifyJanitorAttribution,
} from '../src/janitor.ts';

const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const changed = 'c'.repeat(40);
const repo = { id: 1, full_name: 'crew/repo' };
const binding: JanitorBinding = {
  repository: repo.full_name,
  sourceSha: base,
  repositoryId: repo.id,
  number: 2,
  botUserId: 3,
  head: 'bot/example',
  headSha: head,
  base: 'main',
  checks: [{ name: 'ci', appId: 4 }],
  retry: { runId: 5, workflowId: 6 },
};

function fixture(
  options: {
    provenance?: unknown;
    race?: boolean;
    prHead?: string;
    checkHead?: string;
    checkApp?: number;
    runAttempt?: number;
    runHead?: string;
    count?: number;
    actualRepoId?: number;
    defer?: boolean;
    author?: number;
  } = {},
) {
  const reads: string[] = [];
  const sessions: unknown[] = [];
  let headReads = 0;
  const app = {
    async withRepositorySession(name, permissions, use) {
      sessions.push(permissions);
      expect(name).toBe(repo.full_name);
      expect(
        Object.values(permissions).every((grant) => grant === 'read'),
      ).toBe(true);
      const read = async (path: string) => {
        reads.push(path);
        if (path === '')
          return { ...repo, id: options.actualRepoId ?? repo.id };
        if (path === '/pulls/2')
          return {
            number: 2,
            title: 'Proposal',
            changed_files: 2,
            state: 'open',
            draft: false,
            merged: false,
            mergeable: true,
            mergeable_state: options.runAttempt ? 'unstable' : 'behind',
            user: { id: options.author ?? 3, login: 'bot[bot]', type: 'Bot' },
            head: { ref: binding.head, sha: options.prHead ?? head, repo },
            base: { ref: binding.base, sha: base, repo },
          };
        if (path === '/git/ref/heads/bot/example')
          return {
            ref: 'refs/heads/bot/example',
            object: {
              type: 'commit',
              sha: ++headReads > 1 && options.race ? changed : head,
            },
          };
        if (path === '/git/ref/heads/main')
          return {
            ref: 'refs/heads/main',
            object: { type: 'commit', sha: base },
          };
        if (path === `/commits/${head}/check-runs?filter=latest&per_page=100`)
          return {
            total_count: options.count ?? 1,
            check_runs: [
              {
                id: 7,
                name: 'ci',
                head_sha: options.checkHead ?? head,
                app: { id: options.checkApp ?? 4 },
                status: 'completed',
                conclusion: options.runAttempt ? 'failure' : 'success',
              },
            ],
          };
        if (path === '/actions/runs/5')
          return {
            id: 5,
            workflow_id: 6,
            run_attempt: options.runAttempt,
            head_sha: options.runHead ?? head,
            head_branch: binding.head,
            repository: repo,
            head_repository: repo,
            event: 'pull_request',
            status: 'completed',
            conclusion: 'failure',
          };
        throw new Error('Unexpected read');
      };
      return use({
        gitAuthorization: () => {
          throw new Error('Git auth is forbidden in shadow mode');
        },
        async request<T>(path: string, method = 'GET') {
          expect(method).toBe('GET');
          return (await read(path)) as T;
        },
      });
    },
  } satisfies Parameters<typeof githubJanitorReader>[0];
  const result = options.defer
    ? undefined
    : inspectJanitor(
        repo.full_name,
        options.provenance === undefined ? binding : options.provenance,
        githubJanitorReader(app),
      );
  return { reads, result: result!, sessions, app };
}

test('Janitor reports rebase only on confirmed refs and App-pinned head checks', async () => {
  await expect(fixture().result).resolves.toMatchObject({
    decision: 'would-rebase',
    checks: 'passed',
    headSha: head,
    baseSha: base,
    mutations: 0,
  });
  await expect(fixture({ checkApp: 99 }).result).resolves.toMatchObject({
    decision: 'report-only',
    checks: 'unconfirmed',
  });
  await expect(fixture({ checkHead: changed }).result).resolves.toMatchObject({
    decision: 'incomplete-check-evidence',
  });
  await expect(fixture({ count: 101 }).result).resolves.toMatchObject({
    decision: 'incomplete-check-evidence',
  });
  await expect(fixture({ race: true }).result).resolves.toMatchObject({
    decision: 'refs-or-pr-changed',
  });
});

test('Janitor does not discover provenance from bot identity or a changed head', async () => {
  const unbound = fixture({ provenance: null });
  await expect(unbound.result).resolves.toMatchObject({
    decision: 'no-trusted-pr-provenance',
  });
  expect(unbound.reads).toEqual([]);
  await expect(fixture({ prHead: changed }).result).resolves.toMatchObject({
    decision: 'pr-provenance-mismatch',
  });
});

test('Janitor only reports a retry for the first failed bound workflow attempt', async () => {
  await expect(fixture({ runAttempt: 1 }).result).resolves.toMatchObject({
    decision: 'would-retry-once',
    runAttempt: 1,
    mutations: 0,
  });
  await expect(fixture({ runAttempt: 2 }).result).resolves.toMatchObject({
    decision: 'retry-budget-exhausted',
    runAttempt: 2,
  });
  await expect(
    fixture({ runAttempt: 1, runHead: changed }).result,
  ).resolves.toMatchObject({ decision: 'report-only', runAttempt: null });
});

test('Janitor uses the actual read-pull broker with trusted repository ID', async () => {
  const accepted = fixture();
  await expect(accepted.result).resolves.toMatchObject({
    decision: 'would-rebase',
  });
  expect(accepted.sessions).toContainEqual({ pull_requests: 'read' });
  const rejected = fixture({ actualRepoId: 42 });
  await expect(rejected.result).resolves.toMatchObject({
    decision: 'read-unavailable',
    mutations: 0,
  });
  expect(rejected.reads).toEqual(['']);
});

test('PR attribution independently checks the pinned source, head, repository identity and stable refs using only GETs', async () => {
  const verified = async () => true;
  const subject = { number: 2, headSha: head, checks: binding.checks };
  const valid = fixture({ defer: true, author: 88 });
  await expect(
    verifyJanitorAttribution(
      valid.app,
      repo.full_name,
      base,
      subject,
      verified,
    ),
  ).resolves.toMatchObject({
    repositoryId: repo.id,
    botUserId: 88,
    sourceSha: base,
    baseSha: base,
    headSha: head,
  });
  await expect(
    verifyJanitorAttribution(
      fixture({ defer: true, checkApp: 99 }).app,
      repo.full_name,
      base,
      subject,
      verified,
    ),
  ).resolves.toBeNull();
  expect(valid.sessions).toContainEqual({ pull_requests: 'read' });
  await expect(
    verifyJanitorAttribution(
      fixture({ defer: true }).app,
      repo.full_name,
      changed,
      subject,
      verified,
    ),
  ).resolves.toBeNull();
  await expect(
    verifyJanitorAttribution(
      fixture({ defer: true }).app,
      repo.full_name,
      base,
      { ...subject, headSha: changed },
      verified,
    ),
  ).resolves.toBeNull();
  await expect(
    verifyJanitorAttribution(
      fixture({ defer: true, actualRepoId: 99 }).app,
      repo.full_name,
      base,
      subject,
      verified,
    ),
  ).resolves.toBeNull();
  await expect(
    verifyJanitorAttribution(
      fixture({ defer: true, race: true }).app,
      repo.full_name,
      base,
      subject,
      verified,
    ),
  ).resolves.toBeNull();
});
