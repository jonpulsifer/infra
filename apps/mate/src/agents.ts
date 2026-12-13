import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { GithubAppConfig } from './config.ts';
import { BASE_TOOLS, type Mode, PROFILES, type Profile } from './profiles.ts';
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
    mode: Mode;
    builtIn: boolean;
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
  private readonly repositories: readonly string[];

  constructor(
    private readonly skills: readonly string[],
    github: GithubAppConfig | null,
    private readonly models: readonly string[] = [],
  ) {
    this.repositories = github
      ? [github.repo, ...github.extraRepos].map((repo) =>
          `${github.owner}/${repo}`.toLowerCase(),
        )
      : [];
  }

  validate(id: string, value: AgentDefinition): string | null {
    const base = PROFILES.get(id);
    if (!AgentId.safeParse(id).success || id === 'custodian')
      return 'invalid agent ID';
    if (base && (value.repositories.length || value.setup)) {
      return 'built-in workspaces are managed by the deployment; create a custom agent instead';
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
    if (!this.profiles.has(id) && this.profiles.size >= PROFILES.size + 24)
      return 'at most 24 custom agents are allowed';
    return null;
  }

  load(definitions: AgentDefinitions): void {
    if (definitions === this.definitions) return;
    const previous = this.definitions;
    this.definitions = definitions;
    for (const [id, definition] of Object.entries(definitions)) {
      if (
        id === 'custodian' ||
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
      });
    }
  }

  catalogue(): AgentCatalogue {
    return {
      agents: [...this.profiles.values()].map(({ id, mode }) => ({
        id,
        mode,
        builtIn: PROFILES.has(id),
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
