import { expect, test } from 'bun:test';
import { observeDependencyCandidate } from '../src/automation-console-source.ts';
import { GithubAppError } from '../src/github-app.ts';
import { dependencyShadowContracts } from '../src/workflow-dependency.ts';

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
    `/contents/bun.lock?ref=${sha}`,
    `/contents/package-lock.json?ref=${sha}`,
    `/contents/.github/dependency-preflight.json?ref=${sha}`,
  ]);
  expect(structuredClone(report)).toMatchObject({
    commit: sha,
    candidate: {
      from: '1.2.0',
      to: '1.3.0',
      update: 'minor',
      license: 'unknown',
      hooks: 'unknown',
      advisory: 'unknown',
      evidence: {
        sourceCommit: sha,
        manifest: expect.stringMatching(/^[0-9a-f]{64}$/),
        lockfile: expect.stringMatching(/^[0-9a-f]{64}$/),
        provenance: null,
        advisoryScan: null,
        necessity: null,
      },
    },
  });
  const contract = dependencyShadowContracts();
  expect(contract.parse('dep-shadow-candidate@1', report!.candidate)).toEqual(
    report!.candidate,
  );
  const { sourceCommit: _sourceCommit, ...legacyEvidence } =
    report!.candidate.evidence;
  const legacy = { ...report!.candidate, evidence: legacyEvidence };
  expect(contract.parse('dep-shadow-candidate@1', legacy)).toEqual(legacy);
  expect(() =>
    contract.parse('dep-shadow-candidate@1', {
      ...legacy,
      evidence: { ...legacyEvidence, sourceCommit: 'main' },
    }),
  ).toThrow();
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

const integrity = `sha512-${'A'.repeat(86)}==`;
const root = JSON.stringify({ workspaces: ['apps/*'] });
const workspace = JSON.stringify({
  name: 'consumer',
  dependencies: { uqr: '^0.1.2' },
});
const bunLock = `{
  // Bun writes JSONC with trailing commas.
  "lockfileVersion": 2,
  "workspaces": { "": {}, "apps/consumer": ${workspace}, },
  "packages": {
    "consumer": ["consumer@workspace:apps/consumer"],
    "consumer/uqr": ["uqr@0.1.3", "https://registry.npmjs.org/", {}, "${integrity}"],
    "uqr": ["uqr@0.2.0", "", {}, "${integrity}"],
  },
}`;

function bunFixture(extra: Record<string, string> = {}) {
  const files: Record<string, string> = {
    'package.json': root,
    'apps/consumer/package.json': workspace,
    'bun.lock': bunLock,
    ...extra,
  };
  return {
    async read<T>(path: string) {
      if (!path) return { default_branch: 'main' } as T;
      if (path === '/commits/main') return { sha } as T;
      const match = /^\/contents\/([^?]+)\?ref=(.*)$/.exec(path);
      if (match?.[2] !== sha) throw new Error('Unpinned path');
      const file = files[match[1]!];
      if (!file) throw new GithubAppError(404, 'File not found');
      const bytes = Buffer.from(file);
      return {
        type: 'file',
        size: bytes.length,
        encoding: 'base64',
        content: bytes.toString('base64'),
      } as T;
    },
  };
}

function publicFixture({
  advisory = {},
  changed = false,
}: {
  advisory?: unknown;
  changed?: boolean;
} = {}) {
  const calls: [string, RequestInit | undefined][] = [];
  const release = (version: string) => ({
    name: 'uqr',
    version,
    gypfile: false,
    ...(changed && version === '0.1.4'
      ? { scripts: { postinstall: 'changed' }, license: 'AGPL-3.0-only' }
      : { license: 'MIT' }),
    dist: {
      integrity,
      tarball: `https://registry.npmjs.org/uqr/-/uqr-${version}.tgz`,
    },
  });
  const fetcher = (async (url: string, init?: RequestInit) => {
    calls.push([url, init]);
    return Response.json(
      url.startsWith('https://api.osv.dev/')
        ? advisory
        : {
            name: 'uqr',
            versions: { '0.1.3': release('0.1.3'), '0.1.4': release('0.1.4') },
          },
    );
  }) as typeof fetch;
  return { calls, fetcher };
}

test('resolves workspace-local Bun entries and binds necessity to both digests', async () => {
  const { fetcher, calls } = publicFixture();
  const first = await observeDependencyCandidate(
    bunFixture(),
    'private/repo',
    'uqr',
    '0.1.4',
    fetcher,
  );
  expect(first?.observation).toMatchObject({
    license: 'allowed',
    registry: 'unchanged',
    advisoryCount: 0,
    missing: ['necessity'],
  });
  expect(first?.candidate).toMatchObject({
    from: '0.1.3',
    registry: 'unchanged',
    license: 'allowed',
    hooks: 'unchanged',
    sensitivity: 'ordinary',
    advisory: 'none',
    alternative: 'unknown',
  });
  const decision = {
    package: 'uqr',
    from: '0.1.3',
    to: '0.1.4',
    manifest: first?.candidate.evidence.manifest,
    lockfile: first?.candidate.evidence.lockfile,
    alternative: 'subtraction',
    rationale: 'The feature is being removed.',
  };
  for (const [manifest, alternative] of [
    [decision.manifest, 'subtraction'],
    ['0'.repeat(64), 'unknown'],
  ] as const) {
    const policy = JSON.stringify({
      version: 1,
      decisions: [{ ...decision, manifest }],
    });
    const result = await observeDependencyCandidate(
      bunFixture({ '.github/dependency-preflight.json': policy }),
      'private/repo',
      'uqr',
      '0.1.4',
      fetcher,
    );
    expect(result?.candidate.alternative).toBe(alternative);
    if (alternative === 'subtraction')
      expect(result?.candidate.evidence.necessity).toMatch(/^[0-9a-f]{64}$/);
  }
  expect(calls.map(([url]) => url)).toEqual(
    Array.from({ length: 3 }, () => [
      'https://registry.npmjs.org/uqr',
      'https://api.osv.dev/v1/query',
    ]).flat(),
  );
  expect(
    calls.every(
      ([, init]) => init?.redirect === 'error' && init.credentials === 'omit',
    ),
  ).toBe(true);
  expect(calls[1]?.[1]?.body).toBe(
    '{"package":{"name":"uqr","ecosystem":"npm"}}',
  );
  expect(JSON.stringify(calls)).not.toMatch(/private|0\.1\.[34]/);
});

test('flags hook, license and registry differences and matches OSV ranges locally', async () => {
  const { fetcher } = publicFixture({
    changed: true,
    advisory: {
      vulns: [
        {
          id: 'example',
          modified: '2026-01-01T00:00:00Z',
          affected: [
            {
              package: { name: 'uqr', ecosystem: 'npm' },
              ranges: [
                {
                  type: 'SEMVER',
                  events: [{ introduced: '0' }, { fixed: '0.1.4' }],
                },
              ],
            },
          ],
        },
      ],
    },
  });
  const result = await observeDependencyCandidate(
    bunFixture({
      'bun.lock': bunLock.replace(
        'https://registry.npmjs.org/',
        'https://private.invalid/',
      ),
    }),
    'private/repo',
    'uqr',
    '0.1.4',
    fetcher,
  );
  expect(result?.observation).toMatchObject({
    license: 'changed',
    advisoryCount: 1,
  });
  expect(result?.candidate).toMatchObject({
    hooks: 'new-or-changed',
    license: 'changed-or-denied',
    registry: 'changed',
    advisory: 'present',
  });
});

test('unknown default registry and incomplete advisory scan do not clear the candidate', async () => {
  const { fetcher } = publicFixture({
    advisory: { next_page_token: 'unknown' },
  });
  const repo = bunFixture({
    'bun.lock': bunLock.replace('https://registry.npmjs.org/', ''),
  });
  expect(
    (
      await observeDependencyCandidate(
        repo,
        'private/repo',
        'uqr',
        '0.1.4',
        fetcher,
      )
    )?.candidate,
  ).toMatchObject({
    registry: 'unknown',
    advisory: 'unknown',
    evidence: { advisoryScan: null },
  });
});

test('does not query public services for private packages or stale workspace declarations', async () => {
  const { fetcher, calls } = publicFixture();
  const privateReport = await observeDependencyCandidate(
    fixture('1.1.0', '1.1.0'),
    'private/repo',
    '@example/pkg',
    '1.1.1',
    fetcher,
  );
  expect(privateReport?.candidate.sensitivity).toBe('unknown');
  const repo = bunFixture({
    'apps/consumer/package.json': workspace.replace('0.1.2', '0.1.1'),
  });
  expect(
    await observeDependencyCandidate(
      repo,
      'private/repo',
      'uqr',
      '0.1.4',
      fetcher,
    ),
  ).toBeNull();
  expect(calls).toEqual([]);
});

test('reads the real root Bun lock and matching workspace manifests without network access', async () => {
  const root = new URL('../../../', import.meta.url);
  const repo = {
    async read<T>(path: string) {
      if (!path) return { default_branch: 'main' } as T;
      if (path === '/commits/main') return { sha } as T;
      const match = /^\/contents\/([^?]+)\?ref=(.*)$/.exec(path);
      if (match?.[2] !== sha) throw new Error('Unpinned path');
      const source = Bun.file(new URL(match[1]!, root));
      if (!(await source.exists()))
        throw new GithubAppError(404, 'File not found');
      const bytes = Buffer.from(await source.arrayBuffer());
      return {
        type: 'file',
        size: bytes.length,
        encoding: 'base64',
        content: bytes.toString('base64'),
      } as T;
    },
  };
  const { fetcher } = publicFixture();
  const report = await observeDependencyCandidate(
    repo,
    'private/repo',
    'zod',
    '4.6.8',
    fetcher,
  );
  expect(report?.candidate).toMatchObject({
    from: '4.6.7',
    registry: 'unknown',
    evidence: { lockfile: expect.stringMatching(/^[0-9a-f]{64}$/) },
  });
});
