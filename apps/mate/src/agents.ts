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
  type Mode,
  PROFILES,
  type Profile,
} from './profiles.ts';
import { RECALL_THREAD_TOOL } from './recall.ts';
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
  defaultModel: z.string().min(1).max(200).nullable().optional(),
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
const REQUIRED_PROFILES = new Map([
  [DEFAULT_PROFILE, 'Crew’s default and operator profile'],
  ['default', 'Crew’s household profile'],
  ['builder', 'Crew’s restricted shared-chat profile'],
  ['responder', 'Crew’s alert response profile'],
  [DREAMER_PROFILE, 'Crew’s memory job profile'],
]);

const SITE_GROUP = 'site_*';
const CUSTOM: Profile = {
  id: '',
  mode: 'interactive',
  preamble: (channel, { workspace }) =>
    `You are answering in ${channel}. The first workspace tool starts a worker at ${workspace}. The worker and local changes are temporary.`,
  ownerSections: ['Protect', 'Communicate'],
  overrides: () => '',
  model: null,
  tools: { base: BASE_TOOLS, mcp: ['weather_*'], wake: false, recall: false },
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
  readonly profiles = new Map(PROFILES);
  private definitions: AgentDefinitions = {};
  private retired: readonly string[] = [];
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
    id: string,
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
      PROFILES.has(id) &&
      template.grants.github &&
      this.repositories.length > 0
    ) {
      const preset = id === 'operator' ? 'contribute' : 'read';
      return {
        mode: 'selected',
        repos: this.repositories.map((repo) => ({ repo, preset })),
      };
    }
    return emptyGithubPolicy();
  }

  validate(id: string, value: AgentDefinition): string | null {
    const base = PROFILES.get(id);
    if (!AgentId.safeParse(id).success || id === 'custodian')
      return 'invalid agent ID';
    const email = agentEmail(id, this.identityDomain);
    if (
      this.retired.some(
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
    const tool = value.tools?.find(
      (name) => !toolsFor(base ?? CUSTOM).includes(name),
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

  load(definitions: AgentDefinitions, retired = this.retired): void {
    if (definitions === this.definitions && retired === this.retired) return;
    const previous = this.definitions;
    this.definitions = definitions;
    this.retired = retired;
    for (const id of retired) {
      if (!REQUIRED_PROFILES.has(id)) this.profiles.delete(id);
    }
    for (const [id, definition] of Object.entries(definitions)) {
      if (
        id === 'custodian' ||
        (retired.includes(id) && !REQUIRED_PROFILES.has(id)) ||
        (Object.hasOwn(previous, id) && previous[id] === definition)
      )
        continue;
      const base = PROFILES.get(id);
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
        },
        siteTools: template.grants.kthxSites && enabled.has(SITE_GROUP),
        defaultModel: this.models.find(
          (model) => model === definition.defaultModel,
        ),
        prompt: definition.prompt,
        skills,
        workspace,
        githubPolicy: this.resolveGithubPolicy(id, template, definition),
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
        builtIn: PROFILES.has(id),
        requiredFor: REQUIRED_PROFILES.get(id),
        definition: Object.hasOwn(this.definitions, id)
          ? (this.definitions[id] ?? EMPTY)
          : EMPTY,
        tools: toolsFor(PROFILES.get(id) ?? CUSTOM),
      })),
      skills: this.skills,
      repositories: this.repositories,
      models: this.models,
      customTools: toolsFor(CUSTOM),
    };
  }
}
