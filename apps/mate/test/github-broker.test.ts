import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { GithubBroker, type GithubBrokerPolicy } from '../src/github-broker.ts';

const repo = 'owner/repo';
const identity = { id: 32, full_name: 'Owner/Repo' };
const baseSha = 'a'.repeat(40);
const headSha = 'b'.repeat(40);
const nextSha = 'c'.repeat(40);
const snapshot = { repo, number: 4, baseSha, headSha };
const base = { repo: identity, ref: 'main', sha: baseSha };
const head = { repo: identity, ref: 'crew/run1', sha: headSha };
const defaultPull = {
  number: 4,
  title: 'Small change',
  draft: false,
  merged: false,
  state: 'open',
  mergeable_state: 'clean',
  changed_files: 1,
  base,
  head,
  user: { id: 55, type: 'Bot', login: 'crew[bot]' },
};
const guard = {
  base: 'main',
  bot: { authorId: 55, branchPrefix: 'crew' },
  allowedPaths: ['src'],
};
const entries = [
  {
    repo,
    repositoryId: 32,
    read: true,
    label: { base: 'main', labels: ['crew-approved'] },
    draft: guard,
    rebase: guard,
    merge: {
      ...guard,
      appCannotBypassRules: true,
      reviewerIds: [20],
      minimumApprovals: 1,
      checks: [{ name: 'verify', appId: 92 }],
    },
    rerun: {
      ...guard,
      workflows: [{ id: 17, path: '.github/workflows/ci.yml' }],
    },
  },
] satisfies GithubBrokerPolicy;

type Reply = (path: string, method: string, body?: object) => unknown;
function fixture(
  override?: Reply,
  provenance = true,
  policy: GithubBrokerPolicy = entries,
) {
  const permissions: Record<string, string>[] = [];
  const writes: { path: string; method: string; body?: object }[] = [];
  const broker = new GithubBroker(
    {
      async withRepositorySession(_repo, scope, use) {
        permissions.push(scope);
        return use({
          gitAuthorization() {
            throw Error('unexpected git credential');
          },
          async request(path, requestedMethod, body) {
            const method = requestedMethod ?? 'GET';
            if (method !== 'GET') writes.push({ path, method, body });
            const result = override?.(path, method, body);
            if (result !== undefined) return result;
            if (path === '') return identity;
            if (path === '/pulls/4') return defaultPull;
            if (path === '/pulls' && method === 'POST')
              return { number: 11, draft: true, base, head };
            if (path === '/pulls/4/merge')
              return { merged: true, sha: nextSha };
            if (path === '/branches/main')
              return {
                name: 'main',
                protected: true,
                commit: { sha: baseSha },
              };
            if (path.startsWith('/rules/branches/'))
              return [
                {
                  type: 'pull_request',
                  parameters: {
                    dismiss_stale_reviews_on_push: true,
                    require_last_push_approval: true,
                    required_approving_review_count: 1,
                  },
                },
                {
                  type: 'required_status_checks',
                  parameters: {
                    strict_required_status_checks_policy: true,
                    required_status_checks: [
                      { context: 'verify', integration_id: 92 },
                    ],
                  },
                },
              ];
            if (path.startsWith('/pulls/4/reviews'))
              return [
                {
                  id: 1,
                  user: { id: 20, type: 'User' },
                  commit_id: headSha,
                  state: 'APPROVED',
                },
              ];
            if (path.endsWith('/check-runs?filter=latest&per_page=100&page=1'))
              return {
                check_runs: [
                  {
                    id: 2,
                    name: 'verify',
                    head_sha: headSha,
                    status: 'completed',
                    conclusion: 'success',
                    app: { id: 92 },
                  },
                ],
              };
            if (path.startsWith('/compare/'))
              return {
                status: 'ahead',
                merge_base_commit: { sha: baseSha },
                files: [{ filename: 'src/file.ts', status: 'modified' }],
              };
            if (path === '/git/ref/heads/main')
              return {
                ref: 'refs/heads/main',
                object: { type: 'commit', sha: baseSha },
              };
            if (path === '/git/ref/heads/crew/run1')
              return {
                ref: 'refs/heads/crew/run1',
                object: { type: 'commit', sha: headSha },
              };
            if (path === '/actions/runs/100')
              return {
                id: 100,
                run_attempt: 2,
                workflow_id: 17,
                path: '.github/workflows/ci.yml@refs/pull/4/merge',
                event: 'pull_request',
                head_sha: headSha,
                head_branch: head.ref,
                status: 'completed',
                conclusion: 'failure',
                repository: identity,
                head_repository: identity,
                pull_requests: [{ number: 4, base, head }],
              };
            if (path === '/actions/workflows/17')
              return { id: 17, path: '.github/workflows/ci.yml' };
            if (method !== 'GET') return null;
            throw Error(`unexpected request ${path}`);
          },
        });
      },
    },
    { policy, verifyProvenance: async () => provenance },
  );
  return { broker, permissions, writes };
}

describe('GitHub action broker', () => {
  test('default deny, unknown action and no credential minted', async () => {
    const { broker, permissions } = fixture(undefined, true, []);
    await expect(
      broker.execute({ ...snapshot, action: 'merge' }),
    ).rejects.toThrow('not granted');
    await expect(
      // @ts-expect-error Exercise the untyped worker boundary.
      broker.execute({ ...snapshot, action: 'octokit.request' }),
    ).rejects.toThrow();
    expect(permissions).toEqual([]);
  });

  test('read is scoped and returns no tokens or raw payload', async () => {
    const { broker, permissions } = fixture();
    const result = await broker.execute({
      repo,
      action: 'read-pull',
      number: 4,
    });
    expect(result).toEqual({
      kind: 'pull',
      number: 4,
      title: 'Small change',
      state: 'open',
      draft: false,
      merged: false,
      base: 'main',
      baseSha,
      head: 'crew/run1',
      headSha,
    });
    expect(permissions).toEqual([{ pull_requests: 'read' }]);
  });

  test('adds one exact label to the checked pull and denies other labels', async () => {
    const { broker, permissions, writes } = fixture();
    await expect(
      broker.execute({
        ...snapshot,
        action: 'add-label',
        label: 'crew-approved',
      }),
    ).resolves.toMatchObject({ kind: 'label-added' });
    await expect(
      broker.execute({ ...snapshot, action: 'add-label', label: 'admin' }),
    ).rejects.toThrow('label is not granted');
    expect(writes).toEqual([
      {
        path: '/issues/4/labels',
        method: 'POST',
        body: { labels: ['crew-approved'] },
      },
    ]);
    expect(permissions.at(-1)).toEqual({
      contents: 'read',
      pull_requests: 'read',
      issues: 'write',
    });
  });

  test('merge is SHA bound, uses only scoped write permission and requires actual rules', async () => {
    const { broker, permissions, writes } = fixture();
    await expect(
      broker.execute({ ...snapshot, action: 'merge' }),
    ).resolves.toMatchObject({ kind: 'merged', sha: nextSha });
    expect(writes).toEqual([
      {
        path: '/pulls/4/merge',
        method: 'PUT',
        body: { sha: headSha, merge_method: 'squash' },
      },
    ]);
    expect(permissions).toEqual([
      { contents: 'read', pull_requests: 'read', checks: 'read' },
      { contents: 'write', pull_requests: 'read', checks: 'read' },
    ]);
  });

  const mergeDenials: [string, Reply][] = [
    [
      'redirected or replaced repository',
      (p) => (p === '' ? { ...identity, id: 99 } : undefined),
    ],
    [
      'draft',
      (p) => (p === '/pulls/4' ? { ...defaultPull, draft: true } : undefined),
    ],
    [
      'fork',
      (p) =>
        p === '/pulls/4'
          ? { ...defaultPull, head: { ...head, repo: { ...identity, id: 99 } } }
          : undefined,
    ],
    [
      'moved base',
      (p) =>
        p === '/git/ref/heads/main'
          ? { ref: 'refs/heads/main', object: { type: 'commit', sha: nextSha } }
          : undefined,
    ],
    ['missing rules', (p) => (p.startsWith('/rules/') ? [] : undefined)],
    [
      'stale approval',
      (p) =>
        p.includes('/reviews?')
          ? [
              {
                id: 1,
                user: { id: 20, type: 'User' },
                commit_id: nextSha,
                state: 'APPROVED',
              },
            ]
          : undefined,
    ],
    [
      'wrong check app',
      (p) =>
        p.includes('/check-runs?')
          ? {
              check_runs: [
                {
                  id: 2,
                  name: 'verify',
                  head_sha: headSha,
                  status: 'completed',
                  conclusion: 'success',
                  app: { id: 93 },
                },
              ],
            }
          : undefined,
    ],
    [
      'rename from denied source',
      (p) =>
        p.startsWith('/compare/')
          ? {
              status: 'ahead',
              merge_base_commit: { sha: baseSha },
              files: [
                {
                  filename: 'src/file.ts',
                  previous_filename: '.github/workflows/ci.yml',
                  status: 'renamed',
                },
              ],
            }
          : undefined,
    ],
  ];
  for (const [name, override] of mergeDenials) {
    test(`denies merge without write on ${name}`, async () => {
      const { broker, writes, permissions } = fixture(override);
      await expect(
        broker.execute({ ...snapshot, action: 'merge' }),
      ).rejects.toThrow();
      expect(writes).toEqual([]);
      expect(permissions.some((p) => Object.values(p).includes('write'))).toBe(
        false,
      );
    });
  }

  test('rebase and merge do not trust the GitHub bot display identity alone', async () => {
    const { broker, permissions } = fixture(undefined, false);
    for (const action of ['merge', 'rebase-bot'] as const) {
      await expect(broker.execute({ ...snapshot, action })).rejects.toThrow(
        'no matching trusted provenance',
      );
    }
    expect(permissions.some((p) => Object.values(p).includes('write'))).toBe(
      false,
    );
  });

  test('reruns only the configured failed workflow attempt', async () => {
    const { broker, writes } = fixture();
    const input = {
      ...snapshot,
      action: 'rerun-failed' as const,
      runId: 100,
      attempt: 2,
    };
    await expect(broker.execute({ ...input, attempt: 1 })).rejects.toThrow();
    await expect(broker.execute(input)).resolves.toMatchObject({
      kind: 'rerun-requested',
      runId: 100,
    });
    expect(writes).toEqual([
      { path: '/actions/runs/100/rerun-failed-jobs', method: 'POST' },
    ]);
  });

  test('creates a draft only, with no contents write', async () => {
    const { broker, writes, permissions } = fixture();
    await expect(
      broker.execute({
        repo,
        action: 'create-draft',
        head: head.ref,
        baseSha,
        headSha,
        title: 'Proposed',
      }),
    ).resolves.toMatchObject({ kind: 'draft-created' });
    expect(writes).toEqual([
      {
        path: '/pulls',
        method: 'POST',
        body: {
          draft: true,
          base: 'main',
          head: head.ref,
          title: 'Proposed',
          maintainer_can_modify: false,
        },
      },
    ]);
    expect(permissions.at(-1)).toEqual({
      contents: 'read',
      pull_requests: 'write',
    });
  });
});

describe('repository trust', () => {
  const text = '# Trusted instructions\n';
  const sha = createHash('sha1')
    .update(`blob ${Buffer.byteLength(text)}\0${text}`)
    .digest('hex');
  const policy = [
    {
      repo,
      repositoryId: 32,
      trust: { base: 'main', revision: baseSha, paths: ['AGENTS.md'] },
    },
  ];
  const trust =
    (mode: string): Reply =>
    (path) => {
      if (path === `/git/commits/${baseSha}`)
        return { sha: baseSha, tree: { sha: nextSha } };
      if (path === `/git/trees/${nextSha}`)
        return {
          sha: nextSha,
          truncated: false,
          tree: [
            {
              path: 'AGENTS.md',
              mode,
              type: 'blob',
              sha,
              size: Buffer.byteLength(text),
            },
          ],
        };
      if (path === `/git/blobs/${sha}`)
        return {
          sha,
          encoding: 'base64',
          size: Buffer.byteLength(text),
          content: Buffer.from(text).toString('base64'),
        };
    };
  test('uses pinned Git data, not branch contents or caller revisions', async () => {
    const { broker, permissions } = fixture(trust('100644'), true, policy);
    await expect(
      broker.execute({ repo, action: 'read-trusted-file', path: 'AGENTS.md' }),
    ).resolves.toEqual({
      kind: 'trusted-file',
      path: 'AGENTS.md',
      base: 'main',
      revision: baseSha,
      blobSha: sha,
      content: text,
    });
    await expect(
      broker.execute({
        repo,
        action: 'read-trusted-file',
        path: 'skills/SKILL.md',
      }),
    ).rejects.toThrow('not granted');
    expect(permissions).toEqual([{ contents: 'read' }]);
  });
  test('rejects symlink paths', async () => {
    const { broker } = fixture(trust('120000'), true, policy);
    await expect(
      broker.execute({ repo, action: 'read-trusted-file', path: 'AGENTS.md' }),
    ).rejects.toThrow('not a regular document');
  });
});
