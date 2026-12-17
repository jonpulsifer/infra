import { z } from 'zod';
import {
  evidenceHash,
  exactRelease,
  type LockedRelease,
  npmTarball,
  type PublicEvidence,
  publicDependencyEvidence,
} from './automation-console-source-public.ts';
import { GithubAppError } from './github-app.ts';

export const dependencyPackage = z
  .string()
  .max(214)
  .regex(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/);
export { exactRelease };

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
const deps = z.record(z.string(), z.string()).optional();
const manifestSchema = z.object({
  name: z.string().optional(),
  dependencies: deps,
  devDependencies: deps,
  optionalDependencies: deps,
  peerDependencies: deps,
  workspaces: z.array(z.string()).optional(),
});
const bunSchema = z.object({
  lockfileVersion: z.union([z.literal(1), z.literal(2)]),
  overrides: z.record(z.string(), z.unknown()).optional(),
  patchedDependencies: z.record(z.string(), z.unknown()).optional(),
  workspaces: z.record(z.string(), manifestSchema),
  packages: z.record(z.string(), z.unknown()),
});
const npmSchema = z.object({ packages: z.record(z.string(), z.unknown()) });
const lockRelease = z.object({
  version: exactRelease,
  resolved: z.string().optional(),
  integrity: z.string().optional(),
});
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const necessityPolicy = z.strictObject({
  version: z.literal(1),
  decisions: z
    .array(
      z.strictObject({
        package: dependencyPackage,
        from: exactRelease,
        to: exactRelease,
        manifest: hash,
        lockfile: hash,
        alternative: z.enum(['none', 'subtraction', 'stdlib']),
        rationale: z.string().trim().min(1).max(2_000),
      }),
    )
    .max(500),
});

interface ReadOnlyRepository {
  read<T>(path: string): Promise<T>;
}

async function readFile(repo: ReadOnlyRepository, path: string, ref: string) {
  const found = file.parse(await repo.read(`/contents/${path}?ref=${ref}`));
  const bytes = Buffer.from(found.content, 'base64');
  if (bytes.length !== found.size)
    throw new Error('Repository file size mismatch');
  return bytes;
}

async function optionalFile(
  repo: ReadOnlyRepository,
  path: string,
  ref: string,
) {
  try {
    return await readFile(repo, path, ref);
  } catch (error) {
    if (error instanceof GithubAppError && error.status === 404) return null;
    throw error;
  }
}

function declared(manifest: z.infer<typeof manifestSchema>, pkg: string) {
  return groups.flatMap((group) => {
    const deps = manifest[group];
    return deps && Object.hasOwn(deps, pkg)
      ? [[group, deps[pkg]!] as const]
      : [];
  });
}

function readManifest(bytes: Buffer) {
  return manifestSchema.parse(JSON.parse(bytes.toString('utf8')));
}

function workspacePath(path: string, patterns: string[]) {
  const parts = path.split('/');
  const safe = (part: string) => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part);
  if (!parts.every(safe)) return false;
  return patterns.some((pattern) => {
    const segments = pattern.split('/');
    return (
      segments.length === parts.length &&
      segments.every((seg, i) => seg === '*' || (safe(seg) && seg === parts[i]))
    );
  });
}

function satisfies(version: string, spec: string) {
  return (
    /^(?:[~^])?(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(spec) &&
    Bun.semver.satisfies(version, spec)
  );
}

async function resolveBun(
  repo: ReadOnlyRepository,
  sha: string,
  pkg: string,
  root: z.infer<typeof manifestSchema>,
  rootBytes: Buffer,
  bytes: Buffer,
) {
  const lock = bunSchema.parse(Bun.JSONC.parse(bytes.toString('utf8')));
  if (
    Object.keys(lock.overrides ?? {}).length ||
    Object.keys(lock.patchedDependencies ?? {}).some(
      (key) => key === pkg || key.startsWith(`${pkg}@`),
    )
  )
    return null;
  const workspaces = Object.entries(lock.workspaces).filter(
    ([path, manifest]) => !path || declared(manifest, pkg).length,
  );
  if (!Object.hasOwn(lock.workspaces, '') || workspaces.length > 32)
    return null;
  const manifests: [string, string][] = [];
  let locked: LockedRelease | undefined;
  for (const [path, workspace] of workspaces) {
    if (path && !workspacePath(path, root.workspaces ?? [])) return null;
    const source = path
      ? await optionalFile(repo, `${path}/package.json`, sha)
      : rootBytes;
    if (!source) return null;
    const manifest = readManifest(source);
    const specs = declared(manifest, pkg);
    if (JSON.stringify(specs) !== JSON.stringify(declared(workspace, pkg)))
      return null;
    if (!specs.length) continue;
    if (path) {
      const name = dependencyPackage.safeParse(manifest.name);
      if (!name.success || name.data !== workspace.name) return null;
      const link = lock.packages[name.data];
      if (!Array.isArray(link) || link[0] !== `${name.data}@workspace:${path}`)
        return null;
    }
    const nested = `${workspace.name}/${pkg}`;
    const entry =
      path && Object.hasOwn(lock.packages, nested)
        ? lock.packages[nested]
        : lock.packages[pkg];
    if (
      !Array.isArray(entry) ||
      entry.length !== 4 ||
      typeof entry[0] !== 'string' ||
      !entry[0].startsWith(`${pkg}@`) ||
      typeof entry[1] !== 'string' ||
      typeof entry[3] !== 'string'
    )
      return null;
    const version = exactRelease.safeParse(entry[0].slice(pkg.length + 1));
    if (
      !version.success ||
      !specs.every(([, spec]) => satisfies(version.data, spec))
    )
      return null;
    const release = {
      version: version.data,
      resolved: [
        'https://registry.npmjs.org',
        'https://registry.npmjs.org/',
      ].includes(entry[1])
        ? npmTarball(pkg, version.data)
        : entry[1] || undefined,
      integrity: entry[3],
    };
    if (
      locked &&
      (locked.version !== release.version ||
        locked.resolved !== release.resolved ||
        locked.integrity !== release.integrity)
    )
      return null;
    locked = release;
    manifests.push([path, evidenceHash(source)]);
  }
  if (!locked) return null;
  manifests.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    locked,
    manifest: evidenceHash(
      JSON.stringify(['bun-manifests@1', evidenceHash(rootBytes), manifests]),
    ),
  };
}

async function necessity(
  repo: ReadOnlyRepository,
  sha: string,
  pkg: string,
  from: string,
  to: string,
  manifest: string,
  lockfile: string,
) {
  const bytes = await optionalFile(
    repo,
    '.github/dependency-preflight.json',
    sha,
  );
  if (!bytes) return null;
  const policy = necessityPolicy.safeParse(JSON.parse(bytes.toString('utf8')));
  if (!policy.success) return null;
  const matches = policy.data.decisions.filter(
    (d) => d.package === pkg && d.from === from && d.to === to,
  );
  const [match] = matches;
  return matches.length === 1 &&
    match &&
    match.manifest === manifest &&
    match.lockfile === lockfile
    ? {
        alternative: match.alternative,
        digest: evidenceHash(JSON.stringify(['necessity@1', match])),
      }
    : null;
}

export async function resolvePinnedDependency(
  repo: ReadOnlyRepository,
  sha: string,
  pkg: string,
) {
  revision.parse(sha);
  dependencyPackage.parse(pkg);
  const manifestBytes = await readFile(repo, 'package.json', sha);
  const root = readManifest(manifestBytes);
  const bunLock = await optionalFile(repo, 'bun.lock', sha);
  let lockBytes = bunLock;
  let manifest = evidenceHash(manifestBytes);
  let locked: LockedRelease;
  if (bunLock) {
    const result = await resolveBun(
      repo,
      sha,
      pkg,
      root,
      manifestBytes,
      bunLock,
    );
    if (!result) return null;
    ({ locked, manifest } = result);
  } else {
    if (root.workspaces?.length) return null;
    const specs = [...new Set(declared(root, pkg).map(([, spec]) => spec))];
    if (specs.length !== 1) return null;
    lockBytes = await optionalFile(repo, 'package-lock.json', sha);
    if (lockBytes) {
      const lock = npmSchema.parse(JSON.parse(lockBytes.toString('utf8')));
      const prior = lockRelease.safeParse(lock.packages[`node_modules/${pkg}`]);
      if (!prior.success || !satisfies(prior.data.version, specs[0]!))
        return null;
      locked = prior.data;
    } else {
      const version = exactRelease.safeParse(specs[0]);
      if (!version.success) return null;
      locked = { version: version.data };
    }
  }
  return {
    locked,
    manifest,
    lockfile: lockBytes ? evidenceHash(lockBytes) : null,
  };
}

export async function observeDependencyCandidate(
  repo: ReadOnlyRepository,
  repository: string,
  pkg: string,
  to: string,
  fetcher: typeof fetch = fetch,
) {
  if (
    !dependencyPackage.safeParse(pkg).success ||
    !exactRelease.safeParse(to).success
  )
    return null;
  const meta = z
    .object({ default_branch: z.string().min(1).max(255) })
    .parse(await repo.read(''));
  const { sha } = z
    .object({ sha: revision })
    .parse(
      await repo.read(`/commits/${encodeURIComponent(meta.default_branch)}`),
    );
  const resolution = await resolvePinnedDependency(repo, sha, pkg);
  if (!resolution) return null;
  const { locked, manifest, lockfile } = resolution;
  const from = locked.version;
  const prior = from.split('.');
  const next = to.split('.');
  const changed = prior.findIndex((part, index) => part !== next[index]);
  if (changed < 0 || BigInt(next[changed]!) <= BigInt(prior[changed]!))
    return null;
  const [facts, need] = lockfile
    ? await Promise.all([
        publicDependencyEvidence(fetcher, pkg, locked, to),
        necessity(repo, sha, pkg, from, to, manifest, lockfile).catch(
          () => null,
        ),
      ])
    : ([{} as PublicEvidence, null] as const);
  return {
    commit: sha,
    observation: {
      package: pkg,
      from,
      to,
      sourceCommit: sha,
      license: facts.licenseDecision ?? 'unknown',
      registry: facts.registryDecision ?? 'unknown',
      hooks: facts.hooks ?? 'unknown',
      advisoryCount: facts.advisoryCount ?? null,
      advisoryIds: facts.advisoryIds ?? [],
      necessity: need?.alternative ?? 'unknown',
      missing: Object.entries({
        lockfile,
        provenance: facts.provenance,
        advisoryScan: facts.advisoryScan,
        necessity: need?.digest,
      })
        .filter(([, value]) => !value)
        .map(([key]) => key),
    },
    candidate: {
      repository,
      package: pkg,
      from,
      to,
      hooks: facts.hooks ?? 'unknown',
      license: facts.license ?? 'unknown',
      registry: facts.registry ?? 'unknown',
      sensitivity: facts.sensitivity ?? 'unknown',
      update: (['major', 'minor', 'patch'] as const)[changed]!,
      advisory: facts.advisory ?? 'unknown',
      evidence: {
        sourceCommit: sha,
        manifest,
        lockfile,
        provenance: facts.provenance ?? null,
        advisoryScan: facts.advisoryScan ?? null,
        necessity: need?.digest ?? null,
      },
      review: null,
      alternative: need?.alternative ?? 'unknown',
    } as const,
  };
}
