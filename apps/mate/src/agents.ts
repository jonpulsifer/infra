import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { GithubAppConfig } from './config.ts';
import {
  EngineAccessPolicySchema,
  emptyGithubPolicy,
  type GithubPolicy,
  GithubPolicySchema,
  normalizeRepoName,
  SiteAccessPolicySchema,
} from './github-policy.ts';
import { agentEmail, DEFAULT_IDENTITY_DOMAIN } from './identity.ts';
import {
  BASE_TOOLS,
  DEFAULT_PROFILE,
  DREAMER_PROFILE,
  HANDOFF_TOOL,
  type Mode,
  PROFILES,
  type Profile,
  SUBAGENT_TOOLS,
  WORKTREE_TOOL,
} from './profiles.ts';
import { RECALL_THREAD_TOOL } from './recall.ts';
import { SUBAGENT_ROLE_IDS } from './subagent-roles.ts';
import { WAKE_TOOL } from './wakes.ts';

const AgentId = z
  .string()
  .regex(
    /^[a-z][a-z0-9-]{0,30}$/,
    'use up to 31 lowercase letters, digits and hyphens',
  );
const RepoName = z
  .string()
  .toLowerCase()
  .regex(
    /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/,
    'use GitHub owner/repository names',
  )
  .refine(
    (name) => !name.endsWith('/.') && !name.endsWith('/..'),
    'invalid repository name',
  );
const distinct = (values: string[]) => new Set(values).size === values.length;
const Selection = z
  .array(z.string().min(1).max(100))
  .max(100)
  .refine(distinct)
  .nullable();
export const AgentDefinitionSchema = z.strictObject({
  displayName: z.string().trim().min(1).max(60).nullable().optional(),
  defaultModel: z.string().min(1).max(200).nullable().optional(),
  subagentDefaults: z
    .partialRecord(
      z.enum(SUBAGENT_ROLE_IDS),
      z.strictObject({
        model: z.string().min(1).max(200).optional(),
        thinking: z
          .enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh'])
          .optional(),
        maxTurns: z.number().int().min(1).max(80).optional(),
      }),
    )
    .optional(),
  prompt: z.string().trim().max(16_000),
  tools: Selection,
  skills: Selection,
  repositories: z
    .array(
      z.strictObject({
        name: RepoName,
        access: z.enum(['read', 'read-write']),
      }),
    )
    .max(12)
    .refine(
      (repos) => distinct(repos.map(({ name }) => name)),
      'list each repository once',
    ),
  setup: z.string().max(16_000),
  githubPolicy: GithubPolicySchema.optional(),
  siteAccess: SiteAccessPolicySchema.optional(),
  enginePolicy: EngineAccessPolicySchema.optional(),
});
export const AgentDefinitionsSchema = z.record(AgentId, AgentDefinitionSchema);
export type AgentDefinition = z.infer<typeof AgentDefinitionSchema>;
export type RepositoryAccess =
  AgentDefinition['repositories'][number]['access'];
export type AgentDefinitions = Readonly<Record<string, AgentDefinition>>;
export interface AgentWorkspace {
  readonly key: string;
  readonly repositories: AgentDefinition['repositories'];
  readonly setup: string;
  readonly skills: readonly string[];
}

const EMPTY: AgentDefinition = {
  prompt: '',
  tools: null,
  skills: null,
  repositories: [],
  setup: '',
};
const SEED_ROLES = {
  operator: DEFAULT_PROFILE,
  household: 'default',
  sharedChat: 'builder',
  alertResponse: 'responder',
  memory: DREAMER_PROFILE,
} as const;
export type AgentRole = keyof typeof SEED_ROLES;
const ROLE_LABELS: Record<AgentRole, string> = {
  operator: 'Crew’s default and operator profile',
  household: 'Crew’s household profile',
  sharedChat: 'Crew’s restricted shared-chat profile',
  alertResponse: 'Crew’s alert response profile',
  memory: 'Crew’s memory job profile',
};

export const AgentRosterSchema = z
  .strictObject({
    entries: z.record(
      AgentId,
      z.strictObject({
        preset: z
          .string()
          .refine((name) => PROFILES.has(name))
          .nullable(),
        definition: AgentDefinitionSchema,
      }),
    ),
    roles: z.strictObject({
      operator: AgentId,
      household: AgentId,
      sharedChat: AgentId,
      alertResponse: AgentId,
      memory: AgentId,
    }),
    retired: z.array(AgentId),
  })
  .refine(({ entries, roles, retired }) =>
    (Object.keys(SEED_ROLES) as AgentRole[]).every((role) => {
      const id = roles[role];
      return (
        Object.hasOwn(entries, id) &&
        entries[id]?.preset === SEED_ROLES[role] &&
        !retired.includes(id)
      );
    }),
  );
export type AgentRoster = z.infer<typeof AgentRosterSchema>;

export function importAgentRoster(
  definitions: AgentDefinitions,
  retired: readonly string[],
): AgentRoster {
  const roles = { ...SEED_ROLES };
  const required = new Set<string>(Object.values(roles));
  const inactive = retired.filter((id) => !required.has(id));
  const entries = Object.fromEntries(
    [...new Set([...PROFILES.keys(), ...Object.keys(definitions)])]
      .filter((id) => id !== 'custodian' && !inactive.includes(id))
      .map((id) => [
        id,
        {
          preset: PROFILES.has(id) ? id : null,
          definition: Object.hasOwn(definitions, id)
            ? (definitions[id] ?? EMPTY)
            : EMPTY,
        },
      ]),
  );
  return AgentRosterSchema.parse({ entries, roles, retired: inactive });
}

const SITE_GROUP = 'site_*';
const SUBAGENT_GROUP = 'subagent_*';
const CUSTOM: Profile = {
  id: '',
  mode: 'interactive',
  preamble: (channel, { workspace }) =>
    `You are answering in ${channel}. The first workspace tool starts a worker at ${workspace}. The worker and local changes are temporary.`,
  ownerSections: ['Protect', 'Communicate'],
  overrides: () => '',
  model: null,
  tools: {
    base: BASE_TOOLS,
    mcp: ['weather_*'],
    wake: false,
    recall: false,
    subagents: 'full',
    handoff: true,
    worktree: true,
  },
  grants: {
    kube: null,
    github: true,
    ssh: false,
    talos: false,
    kthxSites: false,
    switchboard: false,
    vault: false,
  },
  sandbox: { network: 'mate-sandbox', spares: false },
  budget: { turnMinutes: null, turnsPerThread: null, turnsPerDay: null },
};

function toolsFor(profile: Profile): string[] {
  return [
    ...profile.tools.base,
    ...profile.tools.mcp,
    ...(profile.tools.wake ? [WAKE_TOOL] : []),
    ...(profile.tools.recall ? [RECALL_THREAD_TOOL] : []),
    ...(profile.tools.subagents ? [SUBAGENT_GROUP] : []),
    ...(profile.tools.worktree ? [WORKTREE_TOOL] : []),
    ...(profile.tools.handoff ? [HANDOFF_TOOL] : []),
    ...(profile.grants.kthxSites ? [SITE_GROUP] : []),
  ];
}

export interface AgentCatalogue {
  readonly agents: readonly {
    id: string;
    identityEmail: string;
    mode: Mode;
    builtIn: boolean;
    requiredFor?: string;
    definition: AgentDefinition;
    tools: readonly string[];
  }[];
  readonly skills: readonly string[];
  readonly repositories: readonly string[];
  readonly models: readonly string[];
  readonly customTools: readonly string[];
}

export class AgentRegistry {
  readonly profiles = new Map<string, Profile>();
  private roster: AgentRoster = importAgentRoster({}, []);
  private repositories: string[];

  constructor(
    private readonly skills: readonly string[],
    github: GithubAppConfig | null,
    private readonly models: readonly string[] = [],
    private readonly identityDomain: string = DEFAULT_IDENTITY_DOMAIN,
    private readonly githubAllowedRepos: readonly string[] = [],
  ) {
    this.repositories = github
      ? [github.repo, ...github.extraRepos].map((repo) =>
          `${github.owner}/${repo}`.toLowerCase(),
        )
      : [];
    this.compile(this.roster);
  }

  setDiscoveredRepositories(repos: readonly string[]): void {
    const merged = [
      ...new Set([
        ...this.repositories,
        ...repos
          .map((r) => normalizeRepoName(r))
          .filter((r): r is string => r !== null),
      ]),
    ].sort();
    this.repositories = merged;
  }

  private isRepoAllowed(repo: string): boolean {
    const normalized = normalizeRepoName(repo);
    if (normalized === null) return false;
    if (
      this.githubAllowedRepos.length > 0 &&
      !this.githubAllowedRepos.includes(normalized)
    ) {
      return false;
    }
    return (
      this.repositories.length === 0 || this.repositories.includes(normalized)
    );
  }

  private resolveGithubPolicy(
    preset: string | null,
    template: Profile,
    definition: AgentDefinition,
  ): GithubPolicy {
    if (definition.githubPolicy) return definition.githubPolicy;
    if (definition.repositories.length > 0) {
      return {
        mode: 'selected',
        repos: definition.repositories.map((r) => ({
          repo: r.name.toLowerCase(),
          preset: r.access === 'read-write' ? 'contribute' : 'read',
        })),
      };
    }
    if (
      preset !== null &&
      template.grants.github &&
      this.repositories.length > 0
    ) {
      const access = preset === DEFAULT_PROFILE ? 'contribute' : 'read';
      return {
        mode: 'selected',
        repos: this.repositories.map((repo) => ({ repo, preset: access })),
      };
    }
    return emptyGithubPolicy();
  }

  agentFor(role: AgentRole): string {
    return this.roster.roles[role];
  }

  private requiredFor(id: string): string | undefined {
    return (
      (Object.keys(ROLE_LABELS) as AgentRole[])
        .filter((role) => this.agentFor(role) === id)
        .map((role) => ROLE_LABELS[role])
        .join(', ') || undefined
    );
  }

  private presetFor(id: string): string | null {
    return Object.hasOwn(this.roster.entries, id)
      ? (this.roster.entries[id]?.preset ?? null)
      : null;
  }

  loadRoster(roster: AgentRoster): void {
    if (this.roster === roster) return;
    const previous = this.roster;
    this.roster = roster;
    this.compile(roster, previous);
  }

  validate(id: string, value: AgentDefinition): string | null {
    const base = this.presetFor(id);
    if (!AgentId.safeParse(id).success || id === 'custodian')
      return 'invalid agent ID';
    const email = agentEmail(id, this.identityDomain);
    if (
      this.roster.retired.some(
        (previous) => agentEmail(previous, this.identityDomain) === email,
      )
    ) {
      return 'this agent ID or its identity has been retired';
    }
    if (
      !this.profiles.has(id) &&
      (id.startsWith('automation-') ||
        [...this.profiles.keys()].some(
          (other) => agentEmail(other, this.identityDomain) === email,
        ))
    ) {
      return 'this identity is reserved or already in use';
    }
    if (base && (value.repositories.length || value.setup)) {
      return 'built-in agents use a Crew workspace template; use a custom agent for a different checkout or setup script';
    }
    if (value.defaultModel && !this.models.includes(value.defaultModel))
      return 'this model is not available';
    for (const [role, defaults] of Object.entries(
      value.subagentDefaults ?? {},
    )) {
      if (defaults.model && !this.models.includes(defaults.model))
        return `this model is not available for ${role}`;
    }
    const tool = value.tools?.find(
      (name) =>
        !toolsFor((base ? PROFILES.get(base) : undefined) ?? CUSTOM).includes(
          name,
        ),
    );
    if (tool) return `tool is not available to this agent: ${tool}`;
    const skill = value.skills?.find((name) => !this.skills.includes(name));
    if (skill) return `unknown skill: ${skill}`;
    const repo = value.repositories.find(
      ({ name }) => !this.repositories.includes(name),
    );
    if (repo)
      return `repository is outside Crew’s GitHub App configuration: ${repo.name}`;
    if (value.githubPolicy && value.githubPolicy.mode === 'selected') {
      const disallowed = value.githubPolicy.repos.find(
        (entry) => !this.isRepoAllowed(entry.repo),
      );
      if (disallowed) {
        return `repository is outside Crew’s GitHub App allowlist: ${disallowed.repo}`;
      }
    }
    if (!this.profiles.has(id) && this.profiles.size >= PROFILES.size + 24)
      return 'at most 24 custom agents are allowed';
    return null;
  }

  private compile(roster: AgentRoster, previous?: AgentRoster): void {
    const retired = new Set(roster.retired);
    for (const id of this.profiles.keys()) {
      if (!Object.hasOwn(roster.entries, id) || retired.has(id))
        this.profiles.delete(id);
    }
    for (const [id, { preset, definition }] of Object.entries(roster.entries)) {
      if (id === 'custodian' || retired.has(id)) continue;
      const prior =
        previous && Object.hasOwn(previous.entries, id)
          ? previous.entries[id]
          : undefined;
      if (
        this.profiles.has(id) &&
        prior?.preset === preset &&
        prior.definition === definition
      )
        continue;
      const base = preset ? PROFILES.get(preset) : undefined;
      const template = base ?? CUSTOM;
      const enabled = new Set(definition.tools ?? toolsFor(template));
      const skills =
        definition.skills?.filter((name) => this.skills.includes(name)) ??
        (base ? null : []);
      const workspace = base
        ? undefined
        : {
            key: createHash('sha256')
              .update(
                JSON.stringify([
                  definition.repositories,
                  definition.setup,
                  skills,
                ]),
              )
              .digest('hex')
              .slice(0, 24),
            repositories: definition.repositories,
            setup: definition.setup,
            skills: skills ?? [],
          };
      this.profiles.set(id, {
        ...template,
        id,
        tools: {
          base: template.tools.base.filter((name) => enabled.has(name)),
          mcp: template.tools.mcp.filter((name) => enabled.has(name)),
          wake: template.tools.wake && enabled.has(WAKE_TOOL),
          recall: template.tools.recall && enabled.has(RECALL_THREAD_TOOL),
          subagents:
            template.tools.subagents &&
            (enabled.has(SUBAGENT_GROUP) ||
              SUBAGENT_TOOLS.some((name) => enabled.has(name)))
              ? template.tools.subagents
              : false,
          worktree:
            Boolean(template.tools.worktree) && enabled.has(WORKTREE_TOOL),
          handoff: Boolean(template.tools.handoff) && enabled.has(HANDOFF_TOOL),
        },
        siteTools: template.grants.kthxSites && enabled.has(SITE_GROUP),
        defaultModel: this.models.find(
          (model) => model === definition.defaultModel,
        ),
        subagentDefaults: definition.subagentDefaults,
        prompt: definition.prompt,
        skills,
        workspace,
        githubPolicy: this.resolveGithubPolicy(preset, template, definition),
        githubPolicyIsDefault:
          Boolean(base) &&
          !definition.githubPolicy &&
          !definition.repositories.length,
        ...(definition.siteAccess ? { siteAccess: definition.siteAccess } : {}),
        ...(definition.enginePolicy
          ? { enginePolicy: definition.enginePolicy }
          : {}),
      });
    }
  }

  catalogue(): AgentCatalogue {
    return {
      agents: [...this.profiles.values()].map(({ id, mode }) => ({
        id,
        identityEmail: agentEmail(id, this.identityDomain),
        mode,
        builtIn: this.presetFor(id) !== null,
        requiredFor: this.requiredFor(id),
        definition: this.roster.entries[id]?.definition ?? EMPTY,
        tools: toolsFor(PROFILES.get(this.presetFor(id) ?? '') ?? CUSTOM),
      })),
      skills: this.skills,
      repositories: this.repositories,
      models: this.models,
      customTools: toolsFor(CUSTOM),
    };
  }
}
