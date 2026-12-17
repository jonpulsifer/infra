import { createHash } from 'node:crypto';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import type { Grants } from './profiles.ts';
import {
  compare,
  decodeSkillText,
  legacyResourcePaths,
  readSkillFile,
  type SkillFile,
  snapshotResources,
  validResourcePath,
} from './skill-files.ts';

export interface Skill {
  readonly name: string;
  readonly description: string;
  readonly filePath: string; // diagnostics/operator use only
  readonly disableModelInvocation: boolean;
  readonly requires: readonly string[];
  readonly resources: readonly string[];
  readonly body: string;
  readonly files: readonly SkillFile[];
  readonly digest: `sha256:${string}`;
  readonly source: 'bundled' | 'third-party';
}

/** Operator-only configuration. One local skill directory, never fetched or discovered.
 * Trust the author/content separately; the digest only verifies the exact snapshot.
 */
export interface TrustedPinnedSkill {
  readonly directory: string;
  readonly name: string;
  readonly trusted: true;
  readonly digest: `sha256:${string}`;
}

// These six manuals mirror the dotfiles upstream verbatim. Keep Mate-only
// capability requirements here rather than adding frontmatter to the mirror.
const MIRRORED_BUNDLED_REQUIREMENTS: ReadonlyMap<string, readonly string[]> =
  new Map([
    ['context-builder', ['read', 'write']],
    ['lint-format', ['bash']],
    ['planner', ['read', 'write']],
    ['reviewer', ['read']],
    ['submit-pr', ['bash', 'grant:github']],
    ['triage-pr', ['bash', 'grant:github']],
  ]);

export interface SkillRegistryOptions {
  readonly thirdParty?: readonly TrustedPinnedSkill[];
  /** Additional requirements for bundled skills, from trusted deployment configuration. */
  readonly bundledRequirements?: ReadonlyMap<string, readonly string[]>;
}

export type SkillDiagnosticCode =
  | 'file_info_failed'
  | 'list_failed'
  | 'read_failed'
  | 'parse_failed'
  | 'invalid_metadata'
  | 'invalid_resources'
  | 'untrusted_source'
  | 'duplicate_name';

export interface SkillDiagnostic {
  readonly code: SkillDiagnosticCode;
  readonly message: string;
  readonly path: string;
}

export async function loadSkills(
  dirs: readonly string[],
  options: SkillRegistryOptions = {},
): Promise<{ skills: Skill[]; diagnostics: SkillDiagnostic[] }> {
  const candidates: Skill[] = [];
  const diagnostics: SkillDiagnostic[] = [];
  // Count candidates before full validation so an invalid duplicate cannot silently
  // make one of the conflicting locations win.
  const locations = new Map<string, string[]>();
  const warn = (code: SkillDiagnosticCode, error: unknown, path: string) =>
    diagnostics.push({
      code,
      message: error instanceof Error ? error.message : String(error),
      path,
    });
  const register = async (dir: string, pin?: TrustedPinnedSkill) => {
    const filePath = join(dir, 'SKILL.md');
    const name = basename(dir);
    const seen = locations.get(name) ?? [];
    seen.push(filePath);
    locations.set(name, seen);
    try {
      candidates.push(await loadSkill(dir, options, pin));
    } catch (error) {
      warn(
        error instanceof SkillError ? error.code : 'read_failed',
        error,
        filePath,
      );
    }
  };
  const walk = async (dir: string): Promise<void> => {
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (error) {
      warn('list_failed', error, dir);
      return;
    }
    if (names.includes('SKILL.md')) {
      await register(dir);
      return;
    }
    for (const name of names.sort(compare)) {
      if (name.startsWith('.') || name === 'node_modules') continue;
      const path = join(dir, name);
      try {
        if (
          (await lstat(path)).isDirectory() &&
          (await realpath(path)) === path
        )
          await walk(path);
      } catch (error) {
        warn('file_info_failed', error, path);
      }
    }
  };
  for (const dir of [...new Set(dirs.map((dir) => resolve(dir)))].sort(
    compare,
  )) {
    try {
      if (!(await lstat(dir)).isDirectory() || (await realpath(dir)) !== dir)
        throw new Error(
          'skill root must be a canonical directory without symlinks',
        );
      await walk(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        warn('file_info_failed', error, dir);
    }
  }
  for (const pin of options.thirdParty ?? []) {
    const dir = resolve(pin.directory);
    if (
      pin.trusted !== true ||
      !validName(pin.name) ||
      basename(dir) !== pin.name ||
      !/^sha256:[a-f0-9]{64}$/.test(pin.digest)
    ) {
      warn(
        'untrusted_source',
        'expected an explicitly trusted local directory, matching name and SHA-256 digest',
        dir,
      );
      continue;
    }
    await register(dir, pin);
  }
  for (const [name, paths] of locations) {
    if (paths.length > 1)
      for (const path of paths)
        warn('duplicate_name', `conflicting skill name: ${name}`, path);
  }
  return {
    skills: candidates
      .filter((skill) => locations.get(skill.name)?.length === 1)
      .sort((a, b) => compare(a.name, b.name)),
    diagnostics: diagnostics.sort(
      (a, b) =>
        compare(a.path, b.path) ||
        compare(a.code, b.code) ||
        compare(a.message, b.message),
    ),
  };
}

class SkillError extends Error {
  constructor(
    readonly code: SkillDiagnosticCode,
    message: string,
  ) {
    super(message);
  }
}

async function loadSkill(
  dir: string,
  options: SkillRegistryOptions,
  pin?: TrustedPinnedSkill,
): Promise<Skill> {
  const { bytes, mode } = await readSkillFile(dir, 'SKILL.md');
  const { metadata, body } = parseSkill(decodeSkillText(bytes));
  const name = basename(dir);
  if (
    !validName(name) ||
    (metadata.name !== undefined && metadata.name !== name) ||
    (pin && metadata.name !== name)
  )
    throw new SkillError(
      'invalid_metadata',
      `name must match a valid skill directory name: ${name}`,
    );
  const description =
    typeof metadata.description === 'string' ? metadata.description.trim() : '';
  if (!description || description.length > 1024)
    throw new SkillError(
      'invalid_metadata',
      'description must contain 1–1024 characters',
    );
  const disabled = metadata['disable-model-invocation'];
  if (disabled !== undefined && typeof disabled !== 'boolean')
    throw new SkillError(
      'invalid_metadata',
      'disable-model-invocation must be boolean',
    );
  const requires = [
    ...new Set([
      ...stringList(metadata.requires, 'requires', validCapability),
      ...(pin
        ? []
        : [
            ...(MIRRORED_BUNDLED_REQUIREMENTS.get(name) ?? []),
            ...stringList(
              options.bundledRequirements?.get(name),
              'bundled requirements',
              validCapability,
            ),
          ]),
    ]),
  ].sort(compare);
  const declared = metadata.resources !== undefined;
  if (pin && !declared)
    throw new SkillError(
      'invalid_resources',
      'pinned skills must explicitly declare resources (even when empty)',
    );
  const resources = stringList(
    metadata.resources,
    'resources',
    (path) => path !== 'SKILL.md' && validResourcePath(path),
  );
  let files: SkillFile[];
  try {
    const paths = declared ? resources : await legacyResourcePaths(dir);
    files = [
      Object.freeze({
        path: 'SKILL.md',
        content: bytes.toString('base64'),
        mode,
      }),
      ...(await snapshotResources(dir, paths, bytes.length)),
    ];
  } catch (error) {
    throw new SkillError(
      'invalid_resources',
      error instanceof Error ? error.message : String(error),
    );
  }
  const digest = digestSkillFiles(files);
  if (pin && digest !== pin.digest)
    throw new SkillError(
      'untrusted_source',
      'skill content does not match the configured digest',
    );
  return Object.freeze({
    name,
    description,
    filePath: join(dir, 'SKILL.md'),
    disableModelInvocation: disabled === true,
    requires: Object.freeze(requires),
    resources: Object.freeze(resources),
    body,
    files: Object.freeze(files),
    digest,
    source: pin ? 'third-party' : 'bundled',
  });
}

/** SHA-256 over UTF-8 JSON of path-sorted [relative path, sandbox mode, base64 bytes] tuples. */
export function digestSkillFiles(
  files: readonly SkillFile[],
): `sha256:${string}` {
  return `sha256:${createHash('sha256')
    .update(
      JSON.stringify(
        [...files]
          .sort((a, b) => compare(a.path, b.path))
          .map(({ path, mode, content }) => [path, mode, content]),
      ),
    )
    .digest('hex')}`;
}

function parseSkill(content: string): {
  metadata: Record<string, unknown>;
  body: string;
} {
  const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)([\s\S]*)$/.exec(
    content.replace(/\r\n?/g, '\n'),
  );
  if (!match) throw new SkillError('parse_failed', 'expected YAML frontmatter');
  try {
    const metadata = Bun.YAML.parse(match[1] ?? '');
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata))
      throw new Error('expected a YAML mapping');
    return {
      metadata: metadata as Record<string, unknown>,
      body: (match[2] ?? '').trim(),
    };
  } catch (error) {
    throw new SkillError(
      'parse_failed',
      error instanceof Error ? error.message : String(error),
    );
  }
}

function stringList(
  input: unknown,
  field: string,
  valid: (value: string) => boolean,
): string[] {
  if (input === undefined) return [];
  if (
    !Array.isArray(input) ||
    input.length > 63 ||
    input.some((value) => typeof value !== 'string' || !valid(value)) ||
    new Set(input).size !== input.length
  )
    throw new SkillError(
      field === 'resources' ? 'invalid_resources' : 'invalid_metadata',
      `invalid or duplicate entries in ${field}`,
    );
  return [...input].sort(compare);
}

const validName = (name: string) =>
  name.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name);
const validCapability = (value: string) =>
  /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(value);

export interface SkillSelection {
  readonly names: readonly string[] | null | undefined;
  /** Exact, already-effective capabilities supplied by the caller; no wildcard grants. */
  readonly capabilities: ReadonlySet<string>;
}

export interface SkillProfile {
  readonly skills?: readonly string[] | null;
  /** Supply already configured and conversation-scoped grants; omit if unavailable. */
  readonly grants?: Grants;
}

/** Translate only exact exposed tools and effective grants; patterns are not capabilities. */
export function selectSkillsForProfile(
  skills: Iterable<Skill>,
  profile: SkillProfile,
  exactToolNames: Iterable<string>,
): Skill[] {
  const capabilities = new Set<string>();
  for (const name of exactToolNames) {
    // Keep the grant namespace separate from tools, and never resolve patterns here.
    if (/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(name)) capabilities.add(name);
  }
  const grants = profile.grants;
  if (grants) {
    for (const grant of [
      'github',
      'ssh',
      'talos',
      'kthxSites',
      'switchboard',
      'vault',
    ] as const) {
      if (grants[grant]) capabilities.add(`grant:${grant}`);
    }
    if (grants.kube === 'reader' || grants.kube === 'admin')
      capabilities.add('grant:kube:reader');
    if (grants.kube === 'admin') capabilities.add('grant:kube:admin');
  }
  return selectSkills(skills, { names: profile.skills, capabilities });
}

/** Includes model-hidden skills for operator-selected sandbox materialization only. */
export function selectSkills(
  skills: Iterable<Skill>,
  selection: SkillSelection,
): Skill[] {
  const names = selection.names == null ? null : new Set(selection.names);
  return [...skills]
    .filter(
      (skill) =>
        (names ? names.has(skill.name) : skill.source === 'bundled') &&
        skill.requires.every((capability) =>
          selection.capabilities.has(capability),
        ),
    )
    .sort((a, b) => compare(a.name, b.name));
}

export function visibleSkills<
  T extends Pick<Skill, 'name' | 'disableModelInvocation'>,
>(skills: readonly T[]): T[] {
  return skills
    .filter((skill) => !skill.disableModelInvocation)
    .sort((a, b) => compare(a.name, b.name));
}

export function compactDescription(description: string): string {
  const flat = description.replace(/\s+/g, ' ').trim();
  return flat.length <= 240 ? flat : `${flat.slice(0, 239)}…`;
}

export function formatSkillsForSystemPrompt(
  skills: readonly Pick<
    Skill,
    'name' | 'description' | 'disableModelInvocation'
  >[],
): string {
  const visible = visibleSkills(skills);
  if (!visible.length) return '';
  const indexed = visible.slice(0, 24);
  return [
    'Use skill_load to read matching skill instructions and skill_resource to read declared resources. Skills do not grant tools or permissions.',
    '<available_skills>',
    ...indexed.map(
      ({ name, description }) =>
        `  <skill name="${escapeXml(name)}">${escapeXml(compactDescription(description))}</skill>`,
    ),
    '</available_skills>',
    ...(indexed.length < visible.length
      ? ['Use skill_list for the complete list.']
      : []),
  ].join('\n');
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}
