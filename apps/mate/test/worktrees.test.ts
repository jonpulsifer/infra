import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import {
  createWorktree,
  inspectWorktree,
  integrateWorktree,
  listWorktrees,
  removeWorktree,
  sanitizeWorktreeSlug,
} from '../src/worktrees.ts';

const dirs: string[] = [];

function git(repoRoot: string, ...args: string[]): string {
  const res = spawnSync('git', ['-C', repoRoot, ...args], {
    encoding: 'utf8',
  });
  if (res.status !== 0) {
    throw new Error(
      `git ${args.join(' ')} failed: ${res.stderr || res.stdout}`,
    );
  }
  return res.stdout.trim();
}

function makeRepo(): { root: string; env: NodeExecutionEnv; baseSha: string } {
  const root = mkdtempSync(join(tmpdir(), 'mate-worktrees-'));
  dirs.push(root);
  git(root, 'init', '-b', 'main');
  git(root, 'config', 'user.name', 'Test User');
  git(root, 'config', 'user.email', 'test@example.com');
  writeFileSync(join(root, 'README.md'), 'root\n');
  git(root, 'add', 'README.md');
  git(root, 'commit', '-m', 'init');
  const baseSha = git(root, 'rev-parse', 'HEAD');
  return { root, env: new NodeExecutionEnv({ cwd: root }), baseSha };
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('worktrees', () => {
  test('sanitizeWorktreeSlug normalizes, clamps length, and falls back', () => {
    expect(sanitizeWorktreeSlug('Fix API / Auth!!')).toBe('fix-api-auth');
    expect(sanitizeWorktreeSlug('---')).toBe('worktree');
    expect(sanitizeWorktreeSlug('a'.repeat(60)).length).toBe(40);
  });

  test('createWorktree creates isolated branch, keeps repo clean via exclude, and is idempotent', async () => {
    const { root, env, baseSha } = makeRepo();
    const first = await createWorktree(
      env,
      { repoRoot: root, slug: 'Feature One!' },
      BACKGROUND_CONTEXT,
    );
    expect(first.path).toBe(`${root}/.mate-worktrees/feature-one`);
    expect(first.branch).toBe('mate/sub/feature-one');
    expect(first.baseSha).toBe(baseSha);
    expect(existsSync(join(first.path, 'README.md'))).toBe(true);
    expect(readFileSync(join(root, '.git/info/exclude'), 'utf8')).toContain(
      '.mate-worktrees/',
    );
    expect(git(root, 'status', '--porcelain')).toBe('');

    const second = await createWorktree(
      env,
      { repoRoot: root, slug: 'Feature One!' },
      BACKGROUND_CONTEXT,
    );
    expect(second.path).toBe(first.path);
    expect(second.branch).toBe(first.branch);

    const listed = await listWorktrees(env, root, BACKGROUND_CONTEXT);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.path).toBe(first.path);
    expect(listed[0]?.branch).toBe(first.branch);
  });

  test('inspectWorktree counts commits, tracks dirty files, and redacts secrets', async () => {
    const { root, env } = makeRepo();
    const wt = await createWorktree(
      env,
      { repoRoot: root, slug: 'inspect-me' },
      BACKGROUND_CONTEXT,
    );
    writeFileSync(
      join(wt.path, 'feature.txt'),
      'token=ghp_1234567890abcdefghijklmnop1234567890\n',
    );
    git(wt.path, 'add', 'feature.txt');
    git(wt.path, 'commit', '-m', 'add feature');
    writeFileSync(join(wt.path, 'README.md'), 'dirty edit\n');

    const info = await inspectWorktree(env, wt, BACKGROUND_CONTEXT);
    expect(info.branch).toBe(wt.branch);
    expect(info.commitsAhead).toBe(1);
    expect(info.dirtyFiles).toContain(' M README.md');
    expect(info.diffStat).toContain('feature.txt');
    expect(info.diffPreview).not.toContain(
      'ghp_1234567890abcdefghijklmnop1234567890',
    );
  });

  test('integrateWorktree rejects dirty trees and supports merge, squash, and cherry-pick', async () => {
    const { root, env } = makeRepo();
    const dirtyWt = await createWorktree(
      env,
      { repoRoot: root, slug: 'dirty-branch' },
      BACKGROUND_CONTEXT,
    );
    writeFileSync(join(dirtyWt.path, 'README.md'), 'uncommitted\n');
    const rejected = await integrateWorktree(
      env,
      { repoRoot: root, worktree: dirtyWt, strategy: 'merge' },
      BACKGROUND_CONTEXT,
    );
    expect(rejected.ok).toBe(false);
    expect(rejected.summary).toContain('uncommitted changes');

    const mergeWt = await createWorktree(
      env,
      { repoRoot: root, slug: 'merge-branch' },
      BACKGROUND_CONTEXT,
    );
    writeFileSync(join(mergeWt.path, 'a.txt'), 'from merge\n');
    git(mergeWt.path, 'add', 'a.txt');
    git(mergeWt.path, 'commit', '-m', 'add a');
    const merged = await integrateWorktree(
      env,
      { repoRoot: root, worktree: mergeWt, strategy: 'merge' },
      BACKGROUND_CONTEXT,
    );
    expect(merged.ok).toBe(true);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('from merge\n');

    const squashWt = await createWorktree(
      env,
      { repoRoot: root, slug: 'squash-branch' },
      BACKGROUND_CONTEXT,
    );
    writeFileSync(join(squashWt.path, 'b.txt'), 'from squash\n');
    git(squashWt.path, 'add', 'b.txt');
    git(squashWt.path, 'commit', '-m', 'add b');
    const squashed = await integrateWorktree(
      env,
      { repoRoot: root, worktree: squashWt, strategy: 'squash' },
      BACKGROUND_CONTEXT,
    );
    expect(squashed.ok).toBe(true);
    expect(readFileSync(join(root, 'b.txt'), 'utf8')).toBe('from squash\n');
    git(root, 'commit', '-m', 'commit squash');

    const pickWt = await createWorktree(
      env,
      { repoRoot: root, slug: 'pick-branch' },
      BACKGROUND_CONTEXT,
    );
    writeFileSync(join(pickWt.path, 'c.txt'), 'from pick\n');
    git(pickWt.path, 'add', 'c.txt');
    git(pickWt.path, 'commit', '-m', 'add c');
    const picked = await integrateWorktree(
      env,
      { repoRoot: root, worktree: pickWt, strategy: 'cherry-pick' },
      BACKGROUND_CONTEXT,
    );
    expect(picked.ok).toBe(true);
    expect(readFileSync(join(root, 'c.txt'), 'utf8')).toBe('from pick\n');
  });

  test('integrateWorktree aborts cleanly on merge conflict and removeWorktree deletes branch', async () => {
    const { root, env } = makeRepo();
    const conflictWt = await createWorktree(
      env,
      { repoRoot: root, slug: 'conflict-branch' },
      BACKGROUND_CONTEXT,
    );
    writeFileSync(join(root, 'README.md'), 'main change\n');
    git(root, 'add', 'README.md');
    git(root, 'commit', '-m', 'main update');

    writeFileSync(join(conflictWt.path, 'README.md'), 'branch change\n');
    git(conflictWt.path, 'add', 'README.md');
    git(conflictWt.path, 'commit', '-m', 'branch update');

    const res = await integrateWorktree(
      env,
      { repoRoot: root, worktree: conflictWt, strategy: 'merge' },
      BACKGROUND_CONTEXT,
    );
    expect(res.ok).toBe(false);
    expect(res.conflicts).toEqual(['README.md']);
    expect(existsSync(join(root, '.git/MERGE_HEAD'))).toBe(false);
    expect(git(root, 'status', '--porcelain')).toBe('');

    await removeWorktree(
      env,
      {
        repoRoot: root,
        worktreePath: conflictWt.path,
        branch: conflictWt.branch,
        deleteBranch: true,
      },
      BACKGROUND_CONTEXT,
    );
    expect(existsSync(conflictWt.path)).toBe(false);
    expect(await listWorktrees(env, root, BACKGROUND_CONTEXT)).toEqual([]);
    const branchCheck = spawnSync(
      'git',
      ['-C', root, 'show-ref', '--verify', `refs/heads/${conflictWt.branch}`],
      { encoding: 'utf8' },
    );
    expect(branchCheck.status).not.toBe(0);
  });
});
