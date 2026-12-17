import { randomUUID } from 'node:crypto';
import type { SQL } from 'bun';
import { z } from 'zod';

const name = z
  .string()
  .max(140)
  .regex(/^[a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+$/)
  .refine((s) => !/\/(?:\.|\.\.)$/.test(s));
const branch = z
  .string()
  .max(240)
  .regex(/^[A-Za-z0-9_][A-Za-z0-9_./-]*$/)
  .refine(
    (s) =>
      !s.includes('..') &&
      s
        .split('/')
        .every(
          (p) =>
            p && !p.startsWith('.') && !p.endsWith('.') && !p.endsWith('.lock'),
        ),
  );
const revision = z.string().regex(/^[0-9a-f]{40}$/);
const skillPath = z
  .string()
  .max(240)
  .regex(/^(?:[A-Za-z0-9_@.-]+\/)*[a-z0-9]+(?:-[a-z0-9]+)*\/SKILL\.md$/)
  .refine(
    (p) =>
      !p.split('/').some((s) => ['.', '..', '.git'].includes(s.toLowerCase())),
  );
const input = z
  .strictObject({
    repo: name,
    base: branch,
    revision,
    agents: z.boolean(),
    skills: z
      .array(skillPath)
      .max(8)
      .refine((skills) => new Set(skills).size === skills.length),
  })
  .refine(
    (pin) => pin.agents || pin.skills.length > 0,
    'Select at least one document',
  );
const pinSchema = input.safeExtend({
  repositoryId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});
export const RepoSourcesUpdate = z.strictObject({
  version: z.uuid().nullable(),
  pins: z
    .array(input)
    .max(12)
    .refine(
      (pins) => new Set(pins.map((pin) => pin.repo)).size === pins.length,
      'Duplicate repository',
    ),
});
const snapshotSchema = z.strictObject({
  version: z.uuid(),
  pins: z.array(pinSchema).max(12),
});
type Snapshot = { version: string | null; pins: RepoSourcePin[] };
export type RepoSourcePin = z.infer<typeof pinSchema>;
export interface RepoSourceStore {
  read(): Promise<Snapshot>;
  replace(
    expected: string | null,
    snapshot: z.infer<typeof snapshotSchema>,
  ): Promise<boolean>;
}

// Isolated key in the existing settings table; RuntimeSettings ignores unknown keys.
const KEY = 'githubRepositorySourcesV1';
export class PostgresRepoSourceStore implements RepoSourceStore {
  constructor(private readonly sql: SQL) {}

  async read(): Promise<Snapshot> {
    const [row] = await this.sql<
      { value: string }[]
    >`SELECT value FROM mate_settings WHERE key = ${KEY}`;
    return row
      ? snapshotSchema.parse(JSON.parse(row.value))
      : { version: null, pins: [] };
  }

  async replace(
    expected: string | null,
    snapshot: z.infer<typeof snapshotSchema>,
  ): Promise<boolean> {
    const value = JSON.stringify(snapshot);
    const now = Date.now();
    const rows =
      expected === null
        ? await this
            .sql`INSERT INTO mate_settings (key, value, updated_at) VALUES (${KEY}, ${value}, ${now}) ON CONFLICT (key) DO NOTHING RETURNING key`
        : await this
            .sql`UPDATE mate_settings SET value = ${value}, updated_at = ${now} WHERE key = ${KEY} AND value::jsonb->>'version' = ${expected} RETURNING key`;
    return rows.length === 1;
  }
}

export interface RepoSourceReader {
  inspect(
    pin: z.infer<typeof input>,
    expectedId?: number,
  ): Promise<{ repositoryId: number; files: ReadonlyMap<string, string> }>;
}

export function sourcePaths(pin: z.infer<typeof input>): string[] {
  return [...(pin.agents ? ['AGENTS.md'] : []), ...pin.skills];
}

export type RepoSourceContext = {
  instructions: { label: string; text: string }[];
  skills: { label: string; text: string }[];
};

export class RepoSources {
  constructor(
    private readonly store: RepoSourceStore,
    private readonly reader: RepoSourceReader,
  ) {}

  list(): Promise<Snapshot> {
    return this.store.read();
  }

  async save(update: z.infer<typeof RepoSourcesUpdate>) {
    const current = await this.store.read();
    if (current.version !== update.version) return { conflict: true } as const;
    const pins: RepoSourcePin[] = [];
    for (const pin of update.pins) {
      const previous = current.pins.find((row) => row.repo === pin.repo);
      if (
        previous &&
        previous.base === pin.base &&
        previous.revision === pin.revision &&
        previous.agents === pin.agents &&
        JSON.stringify(previous.skills) === JSON.stringify(pin.skills)
      ) {
        pins.push(previous);
        continue;
      }
      try {
        const { repositoryId, files } = await this.reader.inspect(
          pin,
          previous?.repositoryId,
        );
        if (pin.skills.some((path) => !parseRepoSkill(path, files.get(path))))
          return { invalid: pin.repo } as const;
        pins.push({ ...pin, repositoryId });
      } catch {
        return { invalid: pin.repo } as const;
      }
    }
    const snapshot = { version: randomUUID(), pins };
    return (await this.store.replace(update.version, snapshot))
      ? ({ snapshot } as const)
      : ({ conflict: true } as const);
  }

  /** Supply already-authorized repository names and exact effective tool capabilities, never user claims. */
  async context(
    repositories: readonly string[],
    capabilities: ReadonlySet<string>,
  ): Promise<RepoSourceContext> {
    const result: RepoSourceContext = { instructions: [], skills: [] };
    if (!repositories.length) return result;
    try {
      const snapshot = await this.store.read();
      const allowed = new Set(repositories.map((repo) => repo.toLowerCase()));
      let budget = 64 * 1024;
      for (const pin of snapshot.pins) {
        if (!allowed.has(pin.repo)) continue;
        try {
          const { files } = await this.reader.inspect(pin, pin.repositoryId);
          for (const [path, text] of files) {
            const label = `${pin.repo}/${path} @ ${pin.revision}`;
            if (
              !sourcePaths(pin).includes(path) ||
              !text.trim() ||
              Buffer.byteLength(text) > budget
            )
              continue;
            if (path === 'AGENTS.md') result.instructions.push({ label, text });
            else {
              const skill = parseRepoSkill(path, text);
              if (
                !skill ||
                skill.hidden ||
                !skill.requires.every((capability) =>
                  capabilities.has(capability),
                )
              )
                continue;
              result.skills.push({ label, text: skill.body });
            }
            budget -= Buffer.byteLength(text);
          }
        } catch {
          // A lost installation, moved base or invalid pin never falls back to checkout content.
        }
      }
      if ((await this.store.read()).version === snapshot.version) return result;
    } catch {
      // No saved settings means no trusted external prompt content.
    }
    return { instructions: [], skills: [] };
  }
}

const skillMetadata = z.strictObject({
  name: z.string().max(64),
  description: z.string().trim().min(1).max(1024),
  requires: z
    .array(z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/))
    .max(63)
    .optional(),
  resources: z.array(z.never()).length(0),
  'disable-model-invocation': z.boolean().optional(),
});

/** Connector skills are inert prompt-only Markdown. No checkout, resources, or executor registration. */
function parseRepoSkill(path: string, text: string | undefined) {
  const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*\n([\s\S]*)$/.exec(
    text?.replace(/\r\n?/g, '\n') ?? '',
  );
  if (!match?.[1] || !match[2]?.trim() || match[1].length > 8192) return;
  try {
    const metadata = skillMetadata.parse(Bun.YAML.parse(match[1]));
    if (metadata.name !== path.split('/').at(-2)) return;
    return {
      body: match[2].trim(),
      requires: metadata.requires ?? [],
      hidden: metadata['disable-model-invocation'] === true,
    };
  } catch {
    return;
  }
}

/** Default workspaces and profiles with no explicit repository policy never import repository text. */
export function repositoryContextForProfile(
  sources: RepoSources,
  profile: Pick<
    import('./profiles.ts').Profile,
    'grants' | 'githubPolicy' | 'workspace'
  >,
  capabilities: readonly string[],
): Promise<RepoSourceContext> {
  const policy = profile.githubPolicy;
  const allowed =
    profile.grants.github && policy?.mode === 'selected'
      ? new Set(policy.repos.map(({ repo }) => repo.toLowerCase()))
      : new Set<string>();
  return sources.context(
    (profile.workspace?.repositories ?? [])
      .map(({ name }) => name)
      .filter((name) => allowed.has(name.toLowerCase())),
    new Set(capabilities),
  );
}
