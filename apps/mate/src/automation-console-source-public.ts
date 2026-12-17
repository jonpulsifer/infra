import { createHash } from 'node:crypto';
import { z } from 'zod';

export const exactRelease = z
  .string()
  .max(64)
  .regex(/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/);
export const evidenceHash = (data: Buffer | string) =>
  createHash('sha256').update(data).digest('hex');
export const integrityHash = z.string().regex(/^sha512-[A-Za-z0-9+/]{86}==$/);

const publicPackages = new Set(['uqr', 'isbot', 'zod', '@biomejs/biome']);
const allowedLicenses = new Set([
  'MIT',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  '0BSD',
]);
const registryOrigin = 'https://registry.npmjs.org';
const hooks = [
  'preinstall',
  'install',
  'postinstall',
  'prepublish',
  'preprepare',
  'prepare',
  'postprepare',
] as const;
const release = z.object({
  name: z.string(),
  version: exactRelease,
  scripts: z.record(z.string(), z.string()).optional(),
  gypfile: z.boolean().optional(),
  hasInstallScript: z.boolean().optional(),
  license: z.string().optional(),
  dist: z.object({ tarball: z.string(), integrity: integrityHash }),
});

export function npmTarball(pkg: string, version: string) {
  return `${registryOrigin}/${pkg}/-/${pkg.split('/').at(-1)}-${version}.tgz`;
}

async function readPublic(
  fetcher: typeof fetch,
  url: string,
  max: number,
  init?: RequestInit,
) {
  const response = await fetcher(url, {
    ...init,
    redirect: 'error',
    credentials: 'omit',
    signal: AbortSignal.timeout(5_000),
  });
  if (
    !response.ok ||
    !response.body ||
    !/^application\/json\b/i.test(response.headers.get('content-type') ?? '')
  ) {
    await response.body?.cancel();
    throw new Error('Public evidence unavailable');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) throw new Error('Public evidence exceeds size limit');
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks, size).toString('utf8')) as unknown;
  } finally {
    await reader.cancel();
  }
}

export interface LockedRelease {
  version: string;
  resolved?: string | undefined;
  integrity?: string | undefined;
}

async function registryEvidence(
  fetcher: typeof fetch,
  pkg: string,
  prior: LockedRelease,
  to: string,
) {
  const doc = z
    .object({
      name: z.literal(pkg),
      versions: z.record(z.string(), z.unknown()),
    })
    .parse(
      await readPublic(
        fetcher,
        `${registryOrigin}/${encodeURIComponent(pkg)}`,
        24 * 1024 * 1024,
        { headers: { accept: 'application/json' } },
      ),
    );
  const old = release.parse(doc.versions[prior.version]);
  const next = release.parse(doc.versions[to]);
  if (
    old.name !== pkg ||
    next.name !== pkg ||
    old.version !== prior.version ||
    next.version !== to
  )
    throw new Error('Public metadata identity mismatch');
  const oldUrl = npmTarball(pkg, prior.version);
  const registry =
    old.dist.tarball !== oldUrl ||
    next.dist.tarball !== npmTarball(pkg, to) ||
    (prior.resolved !== undefined && prior.resolved !== oldUrl) ||
    (prior.integrity !== undefined && prior.integrity !== old.dist.integrity)
      ? 'changed'
      : prior.integrity === old.dist.integrity && prior.resolved === oldUrl
        ? 'unchanged'
        : 'unknown';
  const scripts = (item: z.infer<typeof release>) =>
    hooks.map((hook) => item.scripts?.[hook] ?? null);
  const hasChanged =
    JSON.stringify(scripts(old)) !== JSON.stringify(scripts(next)) ||
    (next.gypfile === true && old.gypfile !== true) ||
    (next.hasInstallScript === true && old.hasInstallScript !== true);
  const lifecycle = hasChanged
    ? 'new-or-changed'
    : old.gypfile === false &&
        next.gypfile === false &&
        !old.hasInstallScript &&
        !next.hasInstallScript
      ? 'unchanged'
      : 'unknown';
  const license =
    !old.license || !next.license
      ? 'unknown'
      : old.license === next.license && allowedLicenses.has(next.license)
        ? 'allowed'
        : 'changed-or-denied';
  return {
    licenseDecision:
      !old.license || !next.license
        ? 'missing'
        : old.license !== next.license
          ? 'changed'
          : license === 'allowed'
            ? 'allowed'
            : 'not-listed',
    registryDecision:
      registry === 'unknown'
        ? !prior.resolved
          ? 'origin-missing'
          : 'integrity-missing'
        : registry,
    hooks: lifecycle,
    license,
    registry,
    provenance: evidenceHash(
      JSON.stringify(['npm-packument@1', old, next, prior]),
    ),
  } as const;
}

const affected = z.object({
  package: z.object({ ecosystem: z.string(), name: z.string() }),
  versions: z.array(z.string()).optional(),
  ranges: z
    .array(
      z.object({
        type: z.string(),
        events: z.array(z.record(z.string(), z.string())).min(1),
      }),
    )
    .optional(),
});

function covers(
  value: string,
  range: NonNullable<z.infer<typeof affected>['ranges']>[number],
) {
  if (range.type !== 'SEMVER') throw new Error('Unsupported advisory range');
  let open = false;
  let included = false;
  let previous: string | undefined;
  let match = false;
  for (const event of range.events) {
    const entries = Object.entries(event);
    const [kind, raw] = entries[0] ?? [];
    if (entries.length !== 1 || !raw) throw new Error('Invalid advisory event');
    const bound =
      raw === '0' && kind === 'introduced' ? '0.0.0' : exactRelease.parse(raw);
    if (previous && Bun.semver.order(bound, previous) < 0)
      throw new Error('Unordered advisory events');
    previous = bound;
    const order = Bun.semver.order(value, bound);
    if (kind === 'introduced' && !open) {
      open = true;
      included = order >= 0;
    } else if (
      open &&
      (kind === 'fixed' || kind === 'last_affected' || kind === 'limit')
    ) {
      match ||=
        included && (order < 0 || (kind === 'last_affected' && order === 0));
      open = false;
    } else throw new Error('Unsupported advisory event');
  }
  return match || (open && included);
}

async function advisoryEvidence(
  fetcher: typeof fetch,
  pkg: string,
  from: string,
  to: string,
) {
  const raw = await readPublic(
    fetcher,
    'https://api.osv.dev/v1/query',
    2 * 1024 * 1024,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ package: { name: pkg, ecosystem: 'npm' } }),
    },
  );
  const result = z
    .strictObject({
      vulns: z
        .array(
          z.object({
            id: z.string().min(1),
            modified: z.iso.datetime({ offset: true }),
            withdrawn: z.iso.datetime({ offset: true }).optional(),
            affected: z.array(affected).min(1),
          }),
        )
        .optional(),
    })
    .parse(raw);
  const matches = new Set<string>();
  for (const advisory of result.vulns ?? []) {
    if (advisory.withdrawn) continue;
    let match = false;
    const relevant = advisory.affected.filter(
      (item) => item.package.name === pkg && item.package.ecosystem === 'npm',
    );
    if (!relevant.length) throw new Error('Unrelated advisory');
    for (const item of relevant) {
      if (!item.versions?.length && !item.ranges?.length)
        throw new Error('Unbounded advisory');
      if (item.versions?.includes(from) || item.versions?.includes(to))
        match = true;
      for (const range of item.ranges ?? []) {
        const old = covers(from, range);
        const next = covers(to, range);
        if (old || next) match = true;
      }
    }
    if (match) matches.add(advisory.id);
  }
  return {
    advisoryCount: matches.size,
    advisoryIds: [...matches]
      .filter((id) => /^[a-zA-Z0-9_.-]{1,100}$/.test(id))
      .sort()
      .slice(0, 50),
    advisory: matches.size ? 'present' : 'none',
    advisoryScan: evidenceHash(
      JSON.stringify(['osv-npm@1', pkg, from, to, raw]),
    ),
  } as const;
}

export type PublicEvidence = Partial<
  Awaited<ReturnType<typeof registryEvidence>> &
    Awaited<ReturnType<typeof advisoryEvidence>> & {
      sensitivity: 'sensitive' | 'ordinary';
    }
>;
export async function publicDependencyEvidence(
  fetcher: typeof fetch,
  pkg: string,
  prior: LockedRelease,
  to: string,
): Promise<PublicEvidence> {
  if (!publicPackages.has(pkg)) return {};
  const [metadata, advisories] = await Promise.all([
    registryEvidence(fetcher, pkg, prior, to).catch(() => ({})),
    advisoryEvidence(fetcher, pkg, prior.version, to).catch(() => ({})),
  ]);
  return {
    sensitivity: pkg.startsWith('@') ? 'sensitive' : 'ordinary',
    ...metadata,
    ...advisories,
  } as const;
}
