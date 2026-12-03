import {
  type DetectionResult,
  detectScope,
  type ZeroConfigPlanner,
} from './ladder.ts';
import type { SourceTree } from './tree.ts';
import { workspaceDirectories } from './watch-paths.ts';

const IGNORED_SEGMENTS = new Set([
  'node_modules',
  'vendor',
  'third_party',
  'testdata',
  'fixtures',
  '.git',
  '.next',
  '.output',
  '.venv',
  'dist',
  'build',
  'target',
  'out',
]);

const CANDIDATE_MANIFESTS = new Set([
  'index.html',
  'package.json',
  'go.mod',
  'Cargo.toml',
  'pyproject.toml',
  'requirements.txt',
  'Gemfile',
  'Dockerfile',
]);

const MAX_DEPTH = 2;

const MAX_CANDIDATES = 24;

function ignored(path: string): boolean {
  return path.split('/').some((segment) => IGNORED_SEGMENTS.has(segment));
}

export async function discoverScopes(
  tree: SourceTree,
): Promise<readonly string[]> {
  const declared = (await workspaceDirectories(tree)).filter(
    (directory) => !ignored(directory),
  );

  const walked = new Set<string>();
  for (const path of await tree.paths()) {
    if (ignored(path)) continue;
    const segments = path.split('/');
    const file = segments.pop();
    if (file === undefined || !CANDIDATE_MANIFESTS.has(file)) continue;
    if (segments.length === 0 || segments.length > MAX_DEPTH) continue;
    walked.add(segments.join('/'));
  }
  for (const directory of declared) walked.delete(directory);

  return [...declared, ...[...walked].sort()].slice(0, MAX_CANDIDATES);
}

export async function scanRepository(
  tree: SourceTree,
  planner: ZeroConfigPlanner,
  scopes?: readonly string[],
): Promise<readonly DetectionResult[]> {
  const inspect = (scope: string) =>
    detectScope({ tree, source: { kind: 'repo', subpath: scope }, planner });

  if (scopes !== undefined) return Promise.all(scopes.map(inspect));

  const root = await inspect('.');
  if (root.outcome === 'detected') return [root];
  return [
    root,
    ...(await Promise.all((await discoverScopes(tree)).map(inspect))),
  ];
}
