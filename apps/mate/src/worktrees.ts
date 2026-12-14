import { posix } from 'node:path';
import type { Context } from '@earendil-works/chord/context';
import type { ExecutionEnv } from '@earendil-works/pi-durable/env';
import { redact } from './redact.ts';

export const WORKTREES_DIR = '.mate-worktrees';
export const WORKTREE_BRANCH_PREFIX = 'mate/sub/';
const DIFF_PREVIEW_MAX = 8_192;
const SLUG_MAX = 40;

export type WorktreeIntegrateStrategy = 'merge' | 'squash' | 'cherry-pick';

export interface WorktreeInfo {
  readonly id: string;
  readonly path: string;
  readonly branch: string;
  readonly baseSha: string;
  readonly repoRoot: string;
}

export interface WorktreeInspection {
  readonly branch: string;
  readonly headSha: string;
  readonly baseSha: string;
  readonly commitsAhead: number;
  readonly dirtyFiles: readonly string[];
  readonly diffStat: string;
  readonly diffPreview: string;
}

export interface WorktreeIntegrateResult {
  readonly ok: boolean;
  readonly strategy: WorktreeIntegrateStrategy;
  readonly branch: string;
  readonly headSha: string;
  readonly summary: string;
  readonly conflicts?: readonly string[];
}

export interface ListedWorktree {
  readonly path: string;
  readonly branch: string | null;
  readonly headSha: string | null;
}

export function sanitizeWorktreeSlug(raw: string): string {
  const clean = raw
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/g, '-')
    .replaceAll(/-+/g, '-')
    .replaceAll(/^-|-$/g, '')
    .slice(0, SLUG_MAX)
    .replaceAll(/-$/g, '');
  return clean || 'worktree';
}

async function execText(
  env: ExecutionEnv,
  argv: readonly string[],
  context: Context,
  cwd?: string,
): Promise<{ exitCode: number; output: string }> {
  let output = '';
  const result = await env.exec(
    argv,
    {
      ...(cwd ? { cwd } : {}),
      onOutput: (chunk) => {
        if (output.length < 256 * 1024) output += chunk;
      },
    },
    context,
  );
  if (!result.ok) {
    throw new Error(`${argv.join(' ')} failed: ${result.error.message}`);
  }
  return { exitCode: result.value.exitCode, output };
}

async function gitCommonDir(
  env: ExecutionEnv,
  repoRoot: string,
  context: Context,
): Promise<string> {
  const { exitCode, output } = await execText(
    env,
    ['git', '-C', repoRoot, 'rev-parse', '--git-common-dir'],
    context,
    repoRoot,
  );
  if (exitCode !== 0) {
    throw new Error(
      `not a git repository at ${repoRoot}: ${output.trim() || 'git failed'}`,
    );
  }
  const raw = output.trim();
  return posix.isAbsolute(raw) ? raw : posix.resolve(repoRoot, raw);
}

export async function ensureWorktreeExclude(
  env: ExecutionEnv,
  repoRoot: string,
  context: Context,
): Promise<void> {
  const common = await gitCommonDir(env, repoRoot, context);
  const infoDir = posix.join(common, 'info');
  const excludePath = posix.join(infoDir, 'exclude');
  await env.createDir(infoDir, { recursive: true }, context);
  const existing = await env.readTextFile(excludePath, context);
  const current = existing.ok ? existing.value : '';
  const lines = current.split(/\r?\n/).map((line) => line.trim());
  if (lines.includes(`${WORKTREES_DIR}/`) || lines.includes(WORKTREES_DIR)) {
    return;
  }
  const prefix = current && !current.endsWith('\n') ? '\n' : '';
  const wrote = await env.writeFile(
    excludePath,
    `${current}${prefix}${WORKTREES_DIR}/\n`,
    context,
  );
  if (!wrote.ok) {
    throw new Error(`could not update ${excludePath}: ${wrote.error.message}`);
  }
}

export async function listWorktrees(
  env: ExecutionEnv,
  repoRoot: string,
  context: Context,
): Promise<ListedWorktree[]> {
  const { exitCode, output } = await execText(
    env,
    ['git', '-C', repoRoot, 'worktree', 'list', '--porcelain'],
    context,
    repoRoot,
  );
  if (exitCode !== 0) return [];
  const prefix = `${posix.join(repoRoot, WORKTREES_DIR)}/`;
  const blocks = output.split(/\n\n+/);
  const items: ListedWorktree[] = [];
  for (const block of blocks) {
    let path: string | null = null;
    let branch: string | null = null;
    let headSha: string | null = null;
    for (const rawLine of block.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.startsWith('worktree ')) path = line.slice('worktree '.length);
      else if (line.startsWith('HEAD ')) headSha = line.slice('HEAD '.length);
      else if (line.startsWith('branch ')) {
        const ref = line.slice('branch '.length);
        branch = ref.startsWith('refs/heads/')
          ? ref.slice('refs/heads/'.length)
          : ref;
      }
    }
    if (path?.startsWith(prefix)) {
      items.push({ path, branch, headSha });
    }
  }
  return items;
}

export async function createWorktree(
  env: ExecutionEnv,
  options: {
    readonly repoRoot: string;
    readonly slug: string;
    readonly baseRef?: string;
    readonly id?: string;
  },
  context: Context,
): Promise<WorktreeInfo> {
  const cleanSlug = sanitizeWorktreeSlug(options.slug);
  const id = options.id ?? cleanSlug;
  const path = posix.join(options.repoRoot, WORKTREES_DIR, cleanSlug);
  const branch = `${WORKTREE_BRANCH_PREFIX}${cleanSlug}`;
  const baseTarget = options.baseRef?.trim() || 'HEAD';
  const resolved = await execText(
    env,
    ['git', '-C', options.repoRoot, 'rev-parse', '--verify', baseTarget],
    context,
    options.repoRoot,
  );
  if (resolved.exitCode !== 0) {
    throw new Error(
      `could not resolve base ref ${baseTarget}: ${resolved.output.trim()}`,
    );
  }
  const baseSha = resolved.output.trim();
  const existing = (await listWorktrees(env, options.repoRoot, context)).find(
    (item) => item.path === path,
  );
  if (existing) {
    return {
      id,
      path,
      branch: existing.branch ?? branch,
      baseSha,
      repoRoot: options.repoRoot,
    };
  }
  await ensureWorktreeExclude(env, options.repoRoot, context);
  const dir = await env.createDir(
    posix.join(options.repoRoot, WORKTREES_DIR),
    { recursive: true },
    context,
  );
  if (!dir.ok) {
    throw new Error(
      `could not create worktrees directory: ${dir.error.message}`,
    );
  }
  const branchCheck = await execText(
    env,
    [
      'git',
      '-C',
      options.repoRoot,
      'show-ref',
      '--verify',
      '--quiet',
      `refs/heads/${branch}`,
    ],
    context,
    options.repoRoot,
  );
  const argv =
    branchCheck.exitCode === 0
      ? ['git', '-C', options.repoRoot, 'worktree', 'add', path, branch]
      : [
          'git',
          '-C',
          options.repoRoot,
          'worktree',
          'add',
          '-b',
          branch,
          path,
          baseSha,
        ];
  const added = await execText(env, argv, context, options.repoRoot);
  if (added.exitCode !== 0) {
    throw new Error(
      `git worktree add failed for ${branch}: ${added.output.trim()}`,
    );
  }
  return {
    id,
    path,
    branch,
    baseSha,
    repoRoot: options.repoRoot,
  };
}

export async function inspectWorktree(
  env: ExecutionEnv,
  worktree: Pick<WorktreeInfo, 'path' | 'branch' | 'baseSha'>,
  context: Context,
): Promise<WorktreeInspection> {
  const [headRes, aheadRes, statusRes, committedStatRes, dirtyStatRes] =
    await Promise.all([
      execText(
        env,
        ['git', '-C', worktree.path, 'rev-parse', 'HEAD'],
        context,
        worktree.path,
      ),
      execText(
        env,
        [
          'git',
          '-C',
          worktree.path,
          'rev-list',
          '--count',
          `${worktree.baseSha}..HEAD`,
        ],
        context,
        worktree.path,
      ),
      execText(
        env,
        ['git', '-C', worktree.path, 'status', '--porcelain'],
        context,
        worktree.path,
      ),
      execText(
        env,
        [
          'git',
          '-C',
          worktree.path,
          'diff',
          '--stat',
          `${worktree.baseSha}..HEAD`,
        ],
        context,
        worktree.path,
      ),
      execText(
        env,
        ['git', '-C', worktree.path, 'diff', '--stat'],
        context,
        worktree.path,
      ),
    ]);
  const headSha = headRes.exitCode === 0 ? headRes.output.trim() : '';
  const commitsAhead =
    aheadRes.exitCode === 0
      ? Number.parseInt(aheadRes.output.trim(), 10) || 0
      : 0;
  const dirtyFiles = statusRes.output
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter(Boolean);
  const diffRange =
    commitsAhead > 0
      ? await execText(
          env,
          ['git', '-C', worktree.path, 'diff', `${worktree.baseSha}..HEAD`],
          context,
          worktree.path,
        )
      : { exitCode: 0, output: '' };
  const dirtyDiff =
    dirtyFiles.length > 0
      ? await execText(
          env,
          ['git', '-C', worktree.path, 'diff'],
          context,
          worktree.path,
        )
      : { exitCode: 0, output: '' };
  const rawPreview = [diffRange.output.trim(), dirtyDiff.output.trim()]
    .filter(Boolean)
    .join('\n');
  const redactedPreview = redact(rawPreview);
  const diffPreview =
    redactedPreview.length > DIFF_PREVIEW_MAX
      ? `${redactedPreview.slice(0, DIFF_PREVIEW_MAX - 1)}…`
      : redactedPreview;
  const diffStat = [
    committedStatRes.output.trim(),
    dirtyStatRes.output.trim()
      ? `Uncommitted:\n${dirtyStatRes.output.trim()}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
  return {
    branch: worktree.branch,
    headSha,
    baseSha: worktree.baseSha,
    commitsAhead,
    dirtyFiles,
    diffStat,
    diffPreview,
  };
}

export async function integrateWorktree(
  env: ExecutionEnv,
  options: {
    readonly repoRoot: string;
    readonly worktree: Pick<WorktreeInfo, 'path' | 'branch' | 'baseSha'>;
    readonly strategy: WorktreeIntegrateStrategy;
  },
  context: Context,
): Promise<WorktreeIntegrateResult> {
  const { repoRoot, worktree, strategy } = options;
  const inspection = await inspectWorktree(env, worktree, context);
  if (inspection.dirtyFiles.length > 0) {
    return {
      ok: false,
      strategy,
      branch: worktree.branch,
      headSha: inspection.headSha,
      summary: `worktree has uncommitted changes; commit or discard them before integrating: ${inspection.dirtyFiles.join(', ')}`,
    };
  }
  if (inspection.commitsAhead === 0) {
    return {
      ok: true,
      strategy,
      branch: worktree.branch,
      headSha: inspection.headSha,
      summary: `branch ${worktree.branch} has no new commits ahead of ${worktree.baseSha.slice(0, 7)}`,
    };
  }
  const argv =
    strategy === 'merge'
      ? [
          'git',
          '-C',
          repoRoot,
          'merge',
          '--no-ff',
          '--no-edit',
          worktree.branch,
        ]
      : strategy === 'squash'
        ? ['git', '-C', repoRoot, 'merge', '--squash', worktree.branch]
        : [
            'git',
            '-C',
            repoRoot,
            'cherry-pick',
            `${worktree.baseSha}..${inspection.headSha}`,
          ];
  const merged = await execText(env, argv, context, repoRoot);
  if (merged.exitCode === 0) {
    return {
      ok: true,
      strategy,
      branch: worktree.branch,
      headSha: inspection.headSha,
      summary:
        merged.output.trim() ||
        `integrated ${inspection.commitsAhead} commit(s) from ${worktree.branch} via ${strategy}`,
    };
  }
  const conflictRes = await execText(
    env,
    ['git', '-C', repoRoot, 'diff', '--name-only', '--diff-filter=U'],
    context,
    repoRoot,
  );
  const conflicts = conflictRes.output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (strategy === 'merge') {
    await execText(
      env,
      ['git', '-C', repoRoot, 'merge', '--abort'],
      context,
      repoRoot,
    ).catch(() => {});
  } else if (strategy === 'cherry-pick') {
    await execText(
      env,
      ['git', '-C', repoRoot, 'cherry-pick', '--abort'],
      context,
      repoRoot,
    ).catch(() => {});
  } else {
    await execText(
      env,
      ['git', '-C', repoRoot, 'reset', '--merge'],
      context,
      repoRoot,
    ).catch(() => {});
  }
  return {
    ok: false,
    strategy,
    branch: worktree.branch,
    headSha: inspection.headSha,
    ...(conflicts.length > 0 ? { conflicts } : {}),
    summary:
      conflicts.length > 0
        ? `${strategy} conflicted in ${conflicts.join(', ')}; aborted cleanly`
        : `${strategy} failed: ${merged.output.trim() || 'unknown git error'}`,
  };
}

export async function removeWorktree(
  env: ExecutionEnv,
  options: {
    readonly repoRoot: string;
    readonly worktreePath: string;
    readonly branch?: string;
    readonly deleteBranch?: boolean;
  },
  context: Context,
): Promise<void> {
  const removed = await execText(
    env,
    [
      'git',
      '-C',
      options.repoRoot,
      'worktree',
      'remove',
      '--force',
      options.worktreePath,
    ],
    context,
    options.repoRoot,
  );
  if (removed.exitCode !== 0) {
    await env
      .remove(options.worktreePath, { recursive: true, force: true }, context)
      .catch(() => {});
  }
  await execText(
    env,
    ['git', '-C', options.repoRoot, 'worktree', 'prune'],
    context,
    options.repoRoot,
  ).catch(() => {});
  if (options.deleteBranch && options.branch) {
    await execText(
      env,
      ['git', '-C', options.repoRoot, 'branch', '-D', options.branch],
      context,
      options.repoRoot,
    ).catch(() => {});
  }
}
