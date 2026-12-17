import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { githubPathsAllowed, githubSha } from './github-action-policy.ts';
import type { GithubRepositorySession } from './github-app.ts';
import { requireGithub } from './github-repository-trust.ts';

interface Rebase {
  repo: string;
  base: string;
  baseSha: string;
  head: string;
  headSha: string;
  allowedPaths: readonly string[];
  authorId: number;
  botLogin: string;
}

/** Run Git with no inherited credentials, configuration, hooks, templates or prompts. */
export async function rebaseGithubBranch(
  input: Rebase,
  api: GithubRepositorySession,
  push: (
    write: (api: GithubRepositorySession) => Promise<void>,
  ) => Promise<void>,
): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), 'mate-broker-rebase-'));
  const remote = `https://github.com/${input.repo}.git`;
  const base = `refs/heads/${input.base}`;
  const head = `refs/heads/${input.head}`;
  async function git(args: string[], network?: GithubRepositorySession) {
    const env: Record<string, string> = {
      PATH: '/usr/local/bin:/usr/bin:/bin',
      HOME: cwd,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
      GIT_ALLOW_PROTOCOL: 'https',
      GIT_COMMITTER_NAME: input.botLogin,
      GIT_COMMITTER_EMAIL: `${input.authorId}+${input.botLogin}@users.noreply.github.com`,
      LC_ALL: 'C',
    };
    if (network) {
      env.GIT_CONFIG_COUNT = '1';
      env.GIT_CONFIG_KEY_0 = 'http.https://github.com/.extraHeader';
      env.GIT_CONFIG_VALUE_0 = `Authorization: ${network.gitAuthorization()}`;
    }
    const proc = Bun.spawn(
      [
        'git',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'http.followRedirects=false',
        ...args,
      ],
      {
        cwd,
        env,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'ignore',
        signal: AbortSignal.timeout(60_000),
      },
    );
    const [stdout, code] = await Promise.all([
      new Response(proc.stdout).text(),
      proc.exited,
    ]);
    requireGithub(code === 0, `git ${args[0]} did not complete`);
    return stdout;
  }
  try {
    await git(['init', '--template=']);
    await git(
      [
        'fetch',
        '--no-tags',
        '--no-recurse-submodules',
        remote,
        `${base}:refs/mate/base`,
        `${head}:refs/mate/head`,
      ],
      api,
    );
    requireGithub(
      (await git(['rev-parse', 'refs/mate/base'])).trim() === input.baseSha &&
        (await git(['rev-parse', 'refs/mate/head'])).trim() === input.headSha,
      'branch changed during fetch',
    );
    const fork = githubSha.parse(
      (await git(['merge-base', '--all', input.baseSha, input.headSha])).trim(),
    );
    requireGithub(
      fork !== input.baseSha && fork !== input.headSha,
      'head is already current or has no changes',
    );
    requireGithub(
      !(
        await git([
          'rev-list',
          '--max-count=1',
          '--merges',
          `${fork}..${input.headSha}`,
        ])
      ).trim(),
      'cannot rebase merge commits',
    );
    await git([
      '-c',
      'rebase.updateRefs=false',
      'rebase',
      '--no-autostash',
      '--no-gpg-sign',
      '--onto',
      input.baseSha,
      fork,
      input.headSha,
    ]);
    const next = githubSha.parse((await git(['rev-parse', 'HEAD'])).trim());
    const names = (
      await git([
        'diff',
        '--name-only',
        '--no-renames',
        '-z',
        input.baseSha,
        next,
        '--',
      ])
    )
      .split('\0')
      .filter(Boolean);
    requireGithub(
      githubPathsAllowed(names, input.allowedPaths),
      'rebased paths are outside policy',
    );
    await push(async (writer) => {
      await git(
        [
          'push',
          '--no-verify',
          '--recurse-submodules=no',
          `--force-with-lease=${head}:${input.headSha}`,
          remote,
          `${next}:${head}`,
        ],
        writer,
      );
    });
    return next;
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
