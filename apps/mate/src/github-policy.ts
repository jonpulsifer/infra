import { z } from 'zod';

export type GithubPreset =
  | 'read'
  | 'triage'
  | 'contribute'
  | 'maintain'
  | 'custom';

export type PermissionLevel = 'read' | 'write' | 'admin';

export const GITHUB_PRESET_PERMISSIONS: Record<
  Exclude<GithubPreset, 'custom'>,
  Readonly<Record<string, PermissionLevel>>
> = {
  read: {
    contents: 'read',
    metadata: 'read',
    issues: 'read',
    pull_requests: 'read',
  },
  triage: {
    contents: 'read',
    metadata: 'read',
    issues: 'write',
    pull_requests: 'write',
  },
  contribute: {
    contents: 'write',
    metadata: 'read',
    issues: 'write',
    pull_requests: 'write',
    checks: 'read',
    actions: 'read',
  },
  maintain: {
    contents: 'write',
    metadata: 'read',
    issues: 'write',
    pull_requests: 'write',
    checks: 'write',
    actions: 'write',
    workflows: 'write',
  },
};

const LEVEL_RANK: Record<PermissionLevel, number> = {
  read: 1,
  write: 2,
  admin: 3,
};

const REPO_RE = /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/;

export function normalizeRepoName(raw: string): string | null {
  const cleaned = raw
    .trim()
    .replace(/^\/+/, '')
    .replace(/\.git$/i, '')
    .toLowerCase();
  return REPO_RE.test(cleaned) ? cleaned : null;
}

export const PermissionLevelSchema = z.enum(['read', 'write', 'admin']);
export const GithubPresetSchema = z.enum([
  'read',
  'triage',
  'contribute',
  'maintain',
  'custom',
]);

export const GithubRepoPolicyEntrySchema = z.object({
  repo: z
    .string()
    .transform((v) => normalizeRepoName(v) ?? '')
    .refine((v) => v !== '', 'Invalid repository name (expected owner/repo)'),
  preset: GithubPresetSchema.default('read'),
  permissions: z.record(z.string(), PermissionLevelSchema).optional(),
});

export const GithubPolicySchema = z.object({
  mode: z.enum(['none', 'selected']).default('none'),
  repos: z.array(GithubRepoPolicyEntrySchema).default([]),
});

export type GithubRepoPolicyEntry = z.infer<typeof GithubRepoPolicyEntrySchema>;
export type GithubPolicy = z.infer<typeof GithubPolicySchema>;

export const SiteRoleSchema = z.enum(['viewer', 'editor', 'admin']);

export const SiteAccessPolicySchema = z.object({
  allowedSites: z.array(z.string().trim().min(1)).nullable().optional(),
  maxRole: SiteRoleSchema.optional(),
});

export type SiteAccessPolicy = z.infer<typeof SiteAccessPolicySchema>;

export const EngineRoleSchema = z.enum(['none', 'viewer', 'deployer', 'admin']);

export const EngineAccessPolicySchema = z.object({
  role: EngineRoleSchema.default('none'),
  allowedApps: z.array(z.string().trim().min(1)).nullable().optional(),
  allowedCommands: z.array(z.string().trim().min(1)).nullable().optional(),
});

export type EngineAccessPolicy = z.infer<typeof EngineAccessPolicySchema>;

export function emptyGithubPolicy(): GithubPolicy {
  return { mode: 'none', repos: [] };
}

export function defaultSiteAccessPolicy(): SiteAccessPolicy {
  return { allowedSites: null, maxRole: 'admin' };
}

export function defaultEngineAccessPolicy(): EngineAccessPolicy {
  return { role: 'none', allowedApps: null, allowedCommands: null };
}

function intersect(parent?: string[] | null, requested?: string[] | null) {
  if (!parent) return requested ?? null;
  return requested
    ? requested.filter((value) => parent.includes(value))
    : parent;
}

export function narrowEnginePolicy(
  parent: EngineAccessPolicy,
  requested: EngineAccessPolicy,
): EngineAccessPolicy {
  const roles = EngineRoleSchema.options;
  const allowedApps = intersect(parent.allowedApps, requested.allowedApps);
  const allowedCommands = intersect(
    parent.allowedCommands,
    requested.allowedCommands,
  );
  if (allowedApps?.length === 0 || allowedCommands?.length === 0)
    return defaultEngineAccessPolicy();
  const role =
    roles.indexOf(parent.role) < roles.indexOf(requested.role)
      ? parent.role
      : requested.role;
  return { role, allowedApps, allowedCommands };
}

export function narrowSitePolicy(
  parent: SiteAccessPolicy,
  requested: SiteAccessPolicy,
): SiteAccessPolicy {
  const roles = SiteRoleSchema.options;
  const max = parent.maxRole ?? 'admin';
  const role = requested.maxRole ?? max;
  return {
    allowedSites: intersect(parent.allowedSites, requested.allowedSites),
    maxRole: roles.indexOf(role) < roles.indexOf(max) ? role : max,
  };
}

export function permissionsForEntry(
  entry: GithubRepoPolicyEntry,
): Record<string, PermissionLevel> {
  if (entry.preset === 'custom') {
    const custom = { ...(entry.permissions ?? {}) };
    if (Object.keys(custom).length > 0 && custom.metadata === undefined) {
      custom.metadata = 'read';
    }
    return custom;
  }
  return { ...GITHUB_PRESET_PERMISSIONS[entry.preset] };
}

export function narrowPermissions(
  parent: Readonly<Record<string, PermissionLevel>>,
  child: Readonly<Record<string, PermissionLevel>>,
): Record<string, PermissionLevel> {
  const out: Record<string, PermissionLevel> = {};
  for (const [scope, childLevel] of Object.entries(child)) {
    const parentLevel = parent[scope];
    if (!parentLevel) continue;
    out[scope] =
      LEVEL_RANK[childLevel] <= LEVEL_RANK[parentLevel]
        ? childLevel
        : parentLevel;
  }
  return out;
}

export function isPermissionsWithin(
  child: Readonly<Record<string, PermissionLevel>>,
  parent: Readonly<Record<string, PermissionLevel>>,
): boolean {
  for (const [scope, childLevel] of Object.entries(child)) {
    const parentLevel = parent[scope];
    if (!parentLevel) return false;
    if (LEVEL_RANK[childLevel] > LEVEL_RANK[parentLevel]) return false;
  }
  return true;
}

export function narrowGithubPolicy(
  parent: GithubPolicy,
  override?: GithubPolicy | null,
): GithubPolicy {
  if (!override) return parent;
  if (parent.mode === 'none' || override.mode === 'none') {
    return emptyGithubPolicy();
  }
  const byRepo = new Map<string, GithubRepoPolicyEntry>();
  for (const entry of parent.repos) {
    byRepo.set(entry.repo, entry);
  }
  const narrowed: GithubRepoPolicyEntry[] = [];
  for (const reqEntry of override.repos) {
    const parentEntry = byRepo.get(reqEntry.repo);
    if (!parentEntry) continue;
    const perms = narrowPermissions(
      permissionsForEntry(parentEntry),
      permissionsForEntry(reqEntry),
    );
    if (Object.keys(perms).length === 0) continue;
    narrowed.push({
      repo: reqEntry.repo,
      preset: 'custom',
      permissions: perms,
    });
  }
  return narrowed.length === 0
    ? emptyGithubPolicy()
    : { mode: 'selected', repos: narrowed };
}

export function isGithubPolicyWithin(
  child: GithubPolicy,
  parent: GithubPolicy,
): boolean {
  if (child.mode === 'none' || child.repos.length === 0) return true;
  if (parent.mode === 'none') return false;
  const byRepo = new Map<string, GithubRepoPolicyEntry>();
  for (const entry of parent.repos) byRepo.set(entry.repo, entry);
  for (const entry of child.repos) {
    const parentEntry = byRepo.get(entry.repo);
    if (!parentEntry) return false;
    if (
      !isPermissionsWithin(
        permissionsForEntry(entry),
        permissionsForEntry(parentEntry),
      )
    ) {
      return false;
    }
  }
  return true;
}

export function resolveRepoTokenRequest(
  policy: GithubPolicy,
  requestedRepo?: string | null,
  deploymentCeiling?: readonly string[] | null,
):
  | { readonly repo: string; readonly permissions: Record<string, string> }
  | { readonly error: string } {
  if (policy.mode === 'none' || policy.repos.length === 0) {
    return { error: 'GitHub access is not granted to this principal' };
  }
  const normalizedCeiling =
    deploymentCeiling && deploymentCeiling.length > 0
      ? new Set(
          deploymentCeiling
            .map((r) => normalizeRepoName(r))
            .filter((r): r is string => r !== null),
        )
      : null;

  let entry: GithubRepoPolicyEntry | undefined;
  if (requestedRepo && requestedRepo.trim() !== '') {
    const normalized = normalizeRepoName(requestedRepo);
    if (normalized === null) {
      return { error: `Invalid GitHub repository: ${requestedRepo}` };
    }
    entry = policy.repos.find((r) => r.repo === normalized);
    if (!entry) {
      return {
        error: `Repository ${normalized} is not granted to this principal`,
      };
    }
  } else if (policy.repos.length === 1) {
    entry = policy.repos[0];
  } else {
    return {
      error: 'Multiple repositories are permitted; specify --repo <owner/repo>',
    };
  }

  if (entry === undefined) {
    return { error: 'No repository resolved' };
  }
  if (normalizedCeiling !== null && !normalizedCeiling.has(entry.repo)) {
    return {
      error: `Repository ${entry.repo} is outside the deployment allowlist`,
    };
  }
  const permissions = permissionsForEntry(entry);
  if (Object.keys(permissions).length === 0) {
    return { error: `No GitHub permissions granted on ${entry.repo}` };
  }
  return { repo: entry.repo, permissions };
}

export function policyFromLegacyGrants(
  grants: readonly string[],
  allowedRepositories?: readonly string[] | null,
): GithubPolicy {
  const repos = (allowedRepositories ?? [])
    .map((r) => normalizeRepoName(r))
    .filter((r): r is string => r !== null);
  if (repos.length === 0) return emptyGithubPolicy();
  const hasPush =
    grants.includes('github.push') || grants.includes('github.branch');
  const hasRead = hasPush || grants.includes('github.read');
  if (!hasRead) return emptyGithubPolicy();
  const preset: GithubPreset = hasPush ? 'contribute' : 'read';
  return {
    mode: 'selected',
    repos: [...new Set(repos)].map((repo) => ({ repo, preset })),
  };
}
