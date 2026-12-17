import { createHash } from 'node:crypto';
import { z } from 'zod';
import { GithubAppError } from './github-app.ts';

export const dependencyPackage = z
  .string()
  .max(214)
  .regex(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/);
export const exactRelease = z
  .string()
  .max(64)
  .regex(/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/);
const revision = z.string().regex(/^[0-9a-f]{40}$/);
const file = z.object({
  type: z.literal('file'),
  encoding: z.literal('base64'),
  content: z.string().max(1_500_000),
  size: z.number().int().min(0).max(1_000_000),
});
const groups = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
] as const;
const manifestSchema = z.object(
  Object.fromEntries(
    groups.map((key) => [key, z.record(z.string(), z.string()).optional()]),
  ),
);
const lockSchema = z.object({
  packages: z
    .record(z.string(), z.object({ version: z.string().optional() }))
    .optional(),
});
const fileHash = (bytes: Buffer) =>
  createHash('sha256').update(bytes).digest('hex');

interface ReadOnlyRepository {
  read<T>(path: string): Promise<T>;
}

async function readFile(
  repo: ReadOnlyRepository,
  path: 'package.json' | 'package-lock.json',
  ref: string,
) {
  const found = file.parse(await repo.read(`/contents/${path}?ref=${ref}`));
  const bytes = Buffer.from(found.content, 'base64');
  if (bytes.length !== found.size)
    throw new Error('Repository file size mismatch');
  return bytes;
}

export async function observeDependencyCandidate(
  repo: ReadOnlyRepository,
  repository: string,
  pkg: string,
  to: string,
) {
  const meta = z
    .object({ default_branch: z.string().min(1).max(255) })
    .parse(await repo.read(''));
  const { sha } = z
    .object({ sha: revision })
    .parse(
      await repo.read(`/commits/${encodeURIComponent(meta.default_branch)}`),
    );
  const manifestBytes = await readFile(repo, 'package.json', sha);
  const manifest = manifestSchema.parse(
    JSON.parse(manifestBytes.toString('utf8')),
  );
  const declared = [
    ...new Set(
      groups.flatMap((group) => {
        const deps = manifest[group];
        return deps && Object.hasOwn(deps, pkg) ? [deps[pkg]] : [];
      }),
    ),
  ];
  if (declared.length !== 1) return null;
  const lockBytes = await readFile(repo, 'package-lock.json', sha).catch(
    (error: unknown) => {
      if (error instanceof GithubAppError && error.status === 404) return null;
      throw error;
    },
  );
  const locked =
    lockBytes &&
    lockSchema.parse(JSON.parse(lockBytes.toString('utf8'))).packages?.[
      `node_modules/${pkg}`
    ]?.version;
  const from = exactRelease.safeParse(locked ?? declared[0]);
  if (!from.success || from.data === to) return null;
  const prior = from.data.split('.');
  const next = to.split('.');
  const changed = prior.findIndex((part, index) => part !== next[index]);
  if (BigInt(next[changed]!) <= BigInt(prior[changed]!)) return null;
  return {
    commit: sha,
    candidate: {
      repository,
      package: pkg,
      from: from.data,
      to,
      hooks: 'unknown',
      license: 'unknown',
      registry: 'unknown',
      sensitivity: 'unknown',
      update: (['major', 'minor', 'patch'] as const)[changed]!,
      advisory: 'unknown',
      evidence: {
        manifest: fileHash(manifestBytes),
        lockfile: lockBytes ? fileHash(lockBytes) : null,
        provenance: null,
        advisoryScan: null,
        necessity: null,
      },
      review: null,
      alternative: 'unknown',
    } as const,
  };
}
