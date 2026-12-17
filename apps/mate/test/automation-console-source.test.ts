import { expect, test } from 'bun:test';
import { observeDependencyCandidate } from '../src/automation-console-source.ts';
import { GithubAppError } from '../src/github-app.ts';

const sha = 'a'.repeat(40);
function fixture(declared: string, locked?: string) {
  const reads: string[] = [];
  return {
    reads,
    async read<T>(path: string): Promise<T> {
      reads.push(path);
      if (!path) return { default_branch: 'release/main' } as T;
      if (path === '/commits/release%2Fmain') return { sha } as T;
      const data =
        path === `/contents/package.json?ref=${sha}`
          ? { dependencies: { '@example/pkg': declared } }
          : path === `/contents/package-lock.json?ref=${sha}` && locked
            ? { packages: { 'node_modules/@example/pkg': { version: locked } } }
            : null;
      if (!data) throw new GithubAppError(404, 'File not found');
      const bytes = Buffer.from(JSON.stringify(data));
      return {
        type: 'file',
        size: bytes.length,
        encoding: 'base64',
        content: bytes.toString('base64'),
      } as T;
    },
  };
}

test('pins manifest and lockfile to one observed commit and never claims unknown evidence', async () => {
  const repo = fixture('^1.1.0', '1.2.0');
  const report = await observeDependencyCandidate(
    repo,
    'crew/repo',
    '@example/pkg',
    '1.3.0',
  );
  expect(repo.reads).toEqual([
    '',
    '/commits/release%2Fmain',
    `/contents/package.json?ref=${sha}`,
    `/contents/package-lock.json?ref=${sha}`,
  ]);
  expect(report).toMatchObject({
    commit: sha,
    candidate: {
      from: '1.2.0',
      to: '1.3.0',
      update: 'minor',
      license: 'unknown',
      hooks: 'unknown',
      advisory: 'unknown',
      evidence: {
        manifest: expect.stringMatching(/^[0-9a-f]{64}$/),
        lockfile: expect.stringMatching(/^[0-9a-f]{64}$/),
        provenance: null,
        advisoryScan: null,
        necessity: null,
      },
    },
  });
});

test('rejects missing and unresolved dependencies and non-upgrades', async () => {
  expect(
    await observeDependencyCandidate(
      fixture('^1.1.0'),
      'crew/repo',
      '@example/pkg',
      '1.3.0',
    ),
  ).toBeNull();
  expect(
    await observeDependencyCandidate(
      fixture('1.1.0'),
      'crew/repo',
      'other',
      '1.3.0',
    ),
  ).toBeNull();
  expect(
    await observeDependencyCandidate(
      fixture('1.10.0'),
      'crew/repo',
      '@example/pkg',
      '1.9.0',
    ),
  ).toBeNull();
  expect(
    await observeDependencyCandidate(
      fixture('1.1.0'),
      'crew/repo',
      '@example/pkg',
      '1.1.1',
    ),
  ).toMatchObject({
    candidate: { update: 'patch', evidence: { lockfile: null } },
  });
});
