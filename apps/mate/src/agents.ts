import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  type AgentBlockKind,
  agentBlockKinds,
  blockMask,
  matchesBlock,
} from '@repo/agent-blocks';
import {
  bodies,
  colors,
  defaultSprite,
  inkys,
  roles,
} from '@repo/agent-sprites/recipe';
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
  deploymentPreamble,
  githubProjectGuidance,
  grantsWithin,
  HANDOFF_TOOL,
  MCP_PATTERN,
  type Mode,
  NETWORKS,
  type Profile,
  SUBAGENT_TOOLS,
  sameGrants,
  WORKTREE_TOOL,
} from './profiles.ts';
import {
  COMMUNICATION_DEFAULTS,
  COMMUNICATION_PROGRESS,
  COMMUNICATION_VERBOSITY,
} from './prompt-defaults.ts';
import { RADIO_PRINCIPAL, RADIO_PROFILE, RADIO_TOOL } from './radio.ts';
import { RECALL_THREAD_TOOL } from './recall.ts';
import {
  enabledSubagentRoles,
  SUBAGENT_ROLE_IDS,
  SUBAGENT_ROLES,
  SUBAGENT_ROUTING_STRATEGIES,
  SUBAGENT_THINKING_LEVELS,
  SUBAGENT_TURN_LIMITS,
  type SubagentRoleSpec,
  validateSubagentDelegation,
} from './subagent-roles.ts';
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
const selection = (limit: number) =>
  z.array(z.string().min(1).max(100)).max(limit).refine(distinct).nullable();
const RoutingSchema = z.enum(SUBAGENT_ROUTING_STRATEGIES);
const ThinkingSchema = z.enum(SUBAGENT_THINKING_LEVELS);
const RoleSettings = z
  .strictObject({
    instructions: z.string().trim().max(4000).optional(),
    routing: RoutingSchema.optional(),
    model: z.string().min(1).max(200).optional(),
    thinking: ThinkingSchema.optional(),
    maxTurns: z
      .number()
      .int()
      .min(SUBAGENT_TURN_LIMITS.minimum)
      .max(SUBAGENT_TURN_LIMITS.maximum)
      .optional(),
  })
  .refine(
    (value) => !(value.model && value.routing),
    'Choose a model or a routing strategy, not both',
  );
const SpecialistId = AgentId.refine(
  (id) =>
    !Object.hasOwn(SUBAGENT_ROLES, id) && !Object.hasOwn(Object.prototype, id),
  'choose a unique specialist ID',
);
const Specialist = RoleSettings.safeExtend({
  disabled: z.boolean().optional(),
  baseRole: z.enum(SUBAGENT_ROLE_IDS),
  description: z.string().trim().min(1).max(200),
});
export const CommunicationPreferencesSchema = z.strictObject({
  verbosity: z.enum(['minimal', 'concise', 'detailed']).optional(),
  progress: z.enum(['none', 'milestones', 'frequent']).optional(),
  toolLabels: z.boolean().optional(),
  decisionMarker: z.boolean().optional(),
  completionSummary: z.boolean().optional(),
  instructions: z.string().trim().max(4000).optional(),
});
export type CommunicationPreferences = z.infer<
  typeof CommunicationPreferencesSchema
>;

const MAX_TEAMMATES = 32;

export const AgentAccessTierSchema = z.enum(['owner', 'member']);
export type AgentAccessTier = z.infer<typeof AgentAccessTierSchema>;

export const SpriteRecipeSchema = z.strictObject({
  role: z.enum(roles),
  body: z.enum(bodies),
  color: z.enum(colors),
  seed: z.uint32(),
});

const AgentFields = z.strictObject({
  accessTier: AgentAccessTierSchema.optional(),
  radioPublishing: z.literal(true).optional(),
  terminalHosts: z
    .array(
      z.strictObject({
        host: z
          .string()
          .max(253)
          .regex(/^[a-z0-9][a-z0-9-]*\.[a-z0-9-]+\.ts\.net$/),
        access: z.enum(['diagnostics', 'shell', 'kiosk', 'radio']),
      }),
    )
    .max(64)
    .refine((rows) => distinct(rows.map((r) => r.host)))
    .optional(),
  sprite: SpriteRecipeSchema.or(z.enum(inkys)).optional(),
  description: z.string().trim().min(1).max(160).nullable().optional(),
  displayName: z.string().trim().min(1).max(60).nullable().optional(),
  defaultModel: z.string().min(1).max(200).nullable().optional(),
  delegationFlow: z.string().trim().max(4000).optional(),
  teammates: z.array(AgentId).max(MAX_TEAMMATES).refine(distinct).optional(),
  disabledSubagentRoles: z
    .array(z.enum(SUBAGENT_ROLE_IDS))
    .max(SUBAGENT_ROLE_IDS.length)
    .refine(distinct)
    .optional(),
  specialists: z
    .record(SpecialistId, Specialist)
    .refine(
      (entries) => Object.keys(entries).length <= 12,
      'at most 12 specialists are allowed',
    )
    .optional(),
  subagentDefaults: z
    .partialRecord(z.enum(SUBAGENT_ROLE_IDS), RoleSettings)
    .optional(),
  communication: CommunicationPreferencesSchema.optional(),
  webNarration: z.boolean().optional(),
  sitePalette: z.boolean().optional(),
  persona: z.string().trim().max(16_000).optional(),
  prompt: z.string().trim().max(16_000),
  tools: selection(1024),
  skills: selection(100),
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
  sandboxPool: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,62}$/)
    .nullable()
    .optional(),
  githubPolicy: GithubPolicySchema.optional(),
  siteAccess: SiteAccessPolicySchema.optional(),
  enginePolicy: EngineAccessPolicySchema.optional(),
});
function pinned<T extends z.ZodType>(base: T) {
  return z.strictObject({ source: AgentId, base }).optional();
}
const pins = {
  instructions: pinned(AgentFields.pick(blockMask('instructions'))),
  'model-delegation': pinned(AgentFields.pick(blockMask('model-delegation'))),
  communication: pinned(AgentFields.pick(blockMask('communication'))),
} satisfies Record<AgentBlockKind, z.ZodType>;
export const AgentDefinitionSchema = AgentFields.extend({
  links: z.strictObject(pins).optional(),
});

export type AgentDefinition = z.infer<typeof AgentDefinitionSchema>;
export type RepositoryAccess =
  AgentDefinition['repositories'][number]['access'];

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

const repositoryPreamble: Profile['preamble'] = (channel, { workspace }) =>
  `You are answering in ${channel}. The first workspace tool starts a worker at ${workspace}. The worker and local changes are temporary.`;

const limit = z.number().int().positive().nullable();
const CapabilitiesSchema = z.strictObject({
  mode: z.enum(['interactive', 'automation', 'job']),
  model: z
    .strictObject({
      spec: z.string(),
      thinking: z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh']),
    })
    .nullable(),
  tools: z.strictObject({
    base: z.array(z.enum(BASE_TOOLS)),
    mcp: z.array(z.string()),
    wake: z.boolean(),
    recall: z.boolean(),
    subagents: z.union([z.boolean(), z.enum(['readonly', 'full'])]).optional(),
    handoff: z.boolean().optional(),
    worktree: z.boolean().optional(),
  }),
  grants: z.strictObject({
    kube: z.enum(['admin', 'reader']).nullable(),
    github: z.boolean(),
    ssh: z.boolean(),
    talos: z.boolean(),
    kthxSites: z.boolean(),
    switchboard: z.boolean(),
    vault: z.boolean(),
  }),
  sandbox: z.strictObject({ network: z.enum(NETWORKS), spares: z.boolean() }),
  budget: z.strictObject({
    turnMinutes: limit,
    turnsPerThread: limit.default(null),
    turnsPerDay: limit.default(null),
  }),
  workspace: z.enum(['deployment', 'repositories']),
  defaultGithubAccess: z.enum(['read', 'contribute']).nullable(),

  instructions: z.string().optional(),
  projectGithubAuthorization: z.boolean().optional(),
});
type Capabilities = z.infer<typeof CapabilitiesSchema>;

export const AgentRosterSchema = z
  .strictObject({
    entries: z.record(
      AgentId,
      z.strictObject({
        capabilities: CapabilitiesSchema,
        definition: AgentDefinitionSchema,
      }),
    ),
    defaultAgent: AgentId,
    retired: z.array(AgentId),
  })
  .refine(
    ({ entries, defaultAgent, retired }) =>
      validBinding(entries, defaultAgent, retired, DEFAULT_CEILING) &&
      entries[defaultAgent]?.definition.displayName === 'Default',
  );
export type AgentRoster = z.infer<typeof AgentRosterSchema>;

function validBinding(
  entries: Record<
    string,
    { capabilities: Pick<Capabilities, 'mode' | 'grants' | 'sandbox'> }
  >,
  id: string,
  retired: string[],
  ceiling: {
    mode: Mode;
    grants: Profile['grants'];
    sandbox: Pick<Profile['sandbox'], 'network'>;
  },
): boolean {
  const caps = Object.hasOwn(entries, id)
    ? entries[id]?.capabilities
    : undefined;
  return Boolean(
    id !== 'custodian' &&
      !retired.includes(id) &&
      caps &&
      caps.mode === ceiling.mode &&
      grantsWithin(caps.grants, ceiling.grants) &&
      caps.sandbox.network === ceiling.sandbox.network,
  );
}

const SITE_GROUP = 'site_*';
const SUBAGENT_GROUP = 'subagent_*';

const DEFAULT_CEILING = {
  mode: 'interactive',
  sandbox: { network: 'mate-sandbox' },
  grants: {
    kube: 'admin',
    github: true,
    ssh: true,
    talos: true,
    kthxSites: true,
    switchboard: true,
    vault: true,
  },
} as const;

export function ownerCapabilities(): Capabilities {
  return CapabilitiesSchema.parse({
    mode: 'interactive',
    model: null,
    tools: {
      base: [...BASE_TOOLS],
      mcp: ['kthx_*'],
      wake: true,
      recall: true,
      subagents: true,
      handoff: true,
      worktree: true,
    },
    grants: { ...DEFAULT_CEILING.grants },
    sandbox: { network: 'mate-sandbox', spares: false },
    budget: { turnMinutes: null, turnsPerThread: null, turnsPerDay: null },
    workspace: 'repositories',
    defaultGithubAccess: 'contribute',
  });
}

export function memberCapabilities(): Capabilities {
  return CapabilitiesSchema.parse({
    mode: 'interactive',
    model: null,
    tools: {
      base: [...BASE_TOOLS],
      mcp: ['weather_*'],
      wake: true,
      recall: true,
      subagents: true,
      handoff: true,
      worktree: true,
    },
    grants: {
      kube: null,
      github: false,
      ssh: false,
      talos: false,
      kthxSites: true,
      switchboard: false,
      vault: true,
    },
    sandbox: { network: 'mate-sandbox', spares: false },
    budget: { turnMinutes: null, turnsPerThread: null, turnsPerDay: null },
    workspace: 'repositories',
    defaultGithubAccess: null,
  });
}

export function capabilitiesForTier(tier: AgentAccessTier): Capabilities {
  return tier === 'member' ? memberCapabilities() : ownerCapabilities();
}

export function inferredAccessTier(
  capabilities: Capabilities,
): AgentAccessTier {
  const { grants } = capabilities;
  return grants.kube === 'admin' ||
    grants.github ||
    grants.ssh ||
    grants.talos ||
    grants.switchboard
    ? 'owner'
    : 'member';
}

const CUSTOM = ownerCapabilities();

export function memberRosterEntry(): AgentRoster['entries'][string] {
  return {
    capabilities: memberCapabilities(),
    definition: {
      ...EMPTY,
      accessTier: 'member',
      displayName: 'Member',
      description: 'Build kthx websites and inspect UniFi networks.',
    },
  };
}

export function initialRoster(): AgentRoster {
  const defaultEntry: AgentRoster['entries'][string] = {
    capabilities: {
      ...ownerCapabilities(),
      workspace: 'deployment',
      defaultGithubAccess: 'contribute',
      projectGithubAuthorization: true,
      sandbox: { network: 'mate-sandbox', spares: true },
    },
    definition: { ...EMPTY, displayName: 'Default' },
  };
  return AgentRosterSchema.parse({
    entries: { primary: defaultEntry, member: memberRosterEntry() },
    defaultAgent: 'primary',
    retired: [],
  });
}

export function agentEntry(
  definition: AgentDefinition,
  existing?: AgentRoster['entries'][string],
): AgentRoster['entries'][string] {
  if (
    existing?.definition.radioPublishing &&
    existing.definition.accessTier === 'owner' &&
    !definition.accessTier
  ) {
    return {
      capabilities: {
        ...scopedCapabilities(),
        budget: existing.capabilities.budget,
      },
      definition,
    };
  }
  if (!existing) {
    return {
      capabilities: capabilitiesForTier(definition.accessTier ?? 'owner'),
      definition,
    };
  }
  if (
    definition.accessTier &&
    (!definition.radioPublishing || definition.accessTier === 'owner') &&
    !definition.tools?.includes(RADIO_TOOL)
  ) {
    const tier = capabilitiesForTier(definition.accessTier);
    const deployment = existing.capabilities.workspace === 'deployment';
    return {
      capabilities: CapabilitiesSchema.parse({
        ...tier,
        budget: existing.capabilities.budget,
        ...(deployment
          ? {
              workspace: 'deployment' as const,
              sandbox: existing.capabilities.sandbox,
              ...(existing.capabilities.instructions
                ? { instructions: existing.capabilities.instructions }
                : {}),
              ...(definition.accessTier === 'owner' &&
              existing.capabilities.projectGithubAuthorization
                ? { projectGithubAuthorization: true }
                : {}),
            }
          : {}),
      }),
      definition,
    };
  }
  return {
    capabilities: existing.capabilities,
    definition,
  };
}

export function scopedCapabilities(): Capabilities {
  return CapabilitiesSchema.parse({
    mode: 'interactive',
    model: null,
    tools: {
      base: ['read'],
      mcp: [],
      wake: false,
      recall: false,
      subagents: true,
      handoff: false,
      worktree: false,
    },
    grants: {
      kube: null,
      github: false,
      ssh: false,
      talos: false,
      kthxSites: false,
      switchboard: false,
      vault: false,
    },
    sandbox: { network: 'mate-sandbox', spares: false },
    budget: { turnMinutes: null, turnsPerThread: null, turnsPerDay: null },
    workspace: 'repositories',
    defaultGithubAccess: null,
  });
}
export function isScopedCeiling(value: Capabilities) {
  const base = scopedCapabilities();
  const normalize = (cap: Capabilities) => ({
    ...cap,
    budget: base.budget,
    tools: { ...cap.tools, subagents: Boolean(cap.tools.subagents) },
  });
  return (
    value.budget.turnsPerDay === null &&
    isDeepStrictEqual(normalize(value), normalize(base))
  );
}
export const scopedSites = [
  'site_read_files',
  'site_create',
  'site_write_files',
];
export const originalElevenLabsTools = [
  'elevenlabs_account_get_usage',
  'elevenlabs_creative_list_voices',
  'elevenlabs_creative_generate_speech',
  'elevenlabs_creative_generate_in_flow',
  'elevenlabs_creative_get_flow_run_status',
];
export const flowHelpers = [
  'elevenlabs_creative_get_flow_node_types',
  'elevenlabs_creative_get_model_guide',
  'elevenlabs_creative_get_flow',
  'elevenlabs_creative_show_flow_results',
];
export const scopedVoice = [...originalElevenLabsTools, ...flowHelpers];

function toolsFor(profile: Pick<Capabilities, 'tools' | 'grants'>): string[] {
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

function groupOf(name: string) {
  return `${name.slice(0, name.indexOf('_') + 1)}*`;
}

function withinMcp(patterns: readonly string[], name: string) {
  if (!MCP_PATTERN.test(name)) return false;
  return (
    patterns.includes(name) ||
    (!name.endsWith('*') && patterns.includes(groupOf(name)))
  );
}

function privateTool(prefixes: readonly string[], name: string) {
  return (
    MCP_PATTERN.test(name) &&
    !name.endsWith('*') &&
    !name.startsWith('kthx_crew') &&
    prefixes.some((prefix) => name.startsWith(prefix))
  );
}

interface AgentSetting {
  label: string;
  description: string;
  options?: { value: string; label: string; description: string }[];
  defaultValue?: string;
  min?: number;
  max?: number;
}

type AgentSettingKey =
  | keyof AgentDefinition
  | keyof z.infer<typeof RoleSettings>
  | `communication.${keyof CommunicationPreferences}`;

function settingOptions<T extends string>(
  values: readonly T[],
  copy: Record<T, [string, string]>,
): NonNullable<AgentSetting['options']> {
  return values.map((value) => {
    const [label, description] = copy[value];
    return { value, label, description };
  });
}

const AGENT_SETTINGS = {
  accessTier: {
    label: 'Access tier',
    description:
      'Choose the grant ceiling for this custom agent. Owner grants full homelab access (Kubernetes, GitHub, SSH, Talos, sites, Vault, Switchboard). Member grants household access (sites and Agent Sandbox Vault) so household members can run and schedule it.',
    options: settingOptions(AgentAccessTierSchema.options, {
      owner: [
        'Owner',
        'Full homelab grants (Kubernetes, GitHub, SSH, Talos, sites, Vault, Switchboard) and all tools. Owner-only.',
      ],
      member: [
        'Member',
        'Household grants (sites and Agent Sandbox Vault/UniFi) with full workspace tools and subagents. Runnable by owners and household members.',
      ],
    }),
    defaultValue: 'owner',
  },
  radioPublishing: {
    label: 'Radio Folly publishing',
    description:
      'Allow Disco Studio to publish or roll back the physical radio feed from the approved MP3 inbox without per-release approval. Off by default.',
  },
  terminalHosts: {
    label: 'Terminal access',
    description:
      'Grant fixed diagnostics or shell commands on individual fleet hosts. Shell runs as rowbutt with passwordless sudo. Off by default.',
  },
  links: {
    label: 'Linked blocks',
    description:
      'Track a published roster block in Library. Values stay pinned until you review an update, stage it in the draft and publish. Unlinking keeps the current values. A link never transfers access or follows another link at runtime.',
  },
  sprite: {
    label: 'Avatar',
    description:
      'Distinguish this agent visually without changing its behavior. Leave unset to use its generated avatar.',
  },
  description: {
    label: 'Description',
    description: 'Tell people when to choose this agent in chat.',
  },
  displayName: {
    label: 'Display name',
    description:
      'Give the agent a recognizable name in the UI without changing its stable ID or identity email.',
  },
  defaultModel: {
    label: 'Default model',
    description:
      'Prefer a specific available model for this agent. Pin one for consistency, or leave unset to let the normal session routing choose.',
  },
  delegationFlow: {
    label: 'Delegation flow',
    description:
      'Describe when to delegate, which roles to use, and how to combine their results. Guidance applies when delegation is available and cannot enable tools or widen grants.',
  },
  teammates: {
    max: MAX_TEAMMATES,
    label: 'Team',
    description:
      'Choose independent roster agents this coordinator may call by name. Unrestricted follows all eligible agents, including future ones. An empty selection turns off named peers, not ordinary roles. Each launch must still fit the parent’s permissions and role constraints.',
  },
  disabledSubagentRoles: {
    label: 'Disabled built-in roles',
    description:
      'Hide built-in roles that do not fit this agent without deleting their saved settings. Enabled roles require delegation tools.',
  },
  specialists: {
    label: 'Specialists',
    description:
      'Add named variants for recurring assignments. Each inherits its base role’s prompt and defaults; its settings are separate from overrides for the built-in role. Disable a specialist to keep its configuration without offering it for delegation.',
  },
  subagentDefaults: {
    label: 'Built-in role settings',
    description:
      'Tune how this agent launches each built-in role without changing the role’s permissions. Unset values follow built-in role behavior; explicit launch arguments can override applicable defaults.',
  },
  communication: {
    label: 'Communication',
    description:
      'Set reusable reply and progress preferences. These guide the agent rather than enforcing output; unset preferences use the standard behavior or applicable session defaults.',
  },
  webNarration: {
    label: 'Web tool narration',
    description:
      'Label groups of tool calls so readers can follow substantive web-chat work. Turn it off for less chatter. The communication tool-label setting and session overrides take precedence.',
  },
  sitePalette: {
    label: 'Site palette',
    description:
      'Use the console’s default colors for new sites. Turn this off for neutral or project-specific styling; session overrides take precedence and this does not grant site access.',
  },
  persona: {
    label: 'Persona',
    description:
      'Define the agent’s identity and working style. Leave blank for the default persona for its workspace type. Persona text does not replace guardrails or permissions.',
  },
  prompt: {
    label: 'Agent instructions',
    description:
      'Give the agent durable task guidance and priorities in addition to its persona. Keep task-specific details in the thread and secrets out of saved instructions.',
  },
  tools: {
    label: 'Tools',
    description:
      'Limit which tools this agent can use. An inherited selection uses its assigned defaults; an empty selection disables optional tools. Selecting a tool cannot expand the agent’s permission grants.',
  },
  skills: {
    label: 'Skills',
    description:
      'Choose reusable procedures to surface in the workspace. An unset selection inherits deployment skills in a deployment workspace and no skills in a repository workspace; an empty selection explicitly selects none.',
  },
  repositories: {
    label: 'Repository workspace',
    description:
      'Choose which repositories to clone and their requested GitHub access. Prefer read access unless the agent needs to publish changes. The turn credential still bounds GitHub access, and deployment workspaces use their own checkout.',
  },
  setup: {
    label: 'Workspace setup',
    description:
      'Prepare a repository workspace with repeatable setup commands. Avoid unnecessary work that slows preparation, and never put credentials in the script. Deployment workspaces do not use this setting.',
  },
  sandboxPool: {
    label: 'Sandbox pool',
    description:
      'Choose where this agent’s sandbox runs when it needs specific capacity or placement. Leave unset to inherit its assigned pool; pool selection does not change its grants.',
  },
  githubPolicy: {
    label: 'GitHub grants',
    description:
      'Restrict GitHub credentials by repository and permission. Without an explicit policy, repository access selects read or contribute grants; without repositories, the agent’s configured GitHub defaults apply if available. Choose no access to block GitHub grants explicitly.',
  },
  siteAccess: {
    label: 'Site grants',
    description:
      'Limit accessible sites and cap the role on each. An omitted site list adds no site restriction, while an empty list allows none. The policy only narrows access already granted to the agent or requester.',
  },
  enginePolicy: {
    label: 'Engine grants',
    description:
      'Bound engine access by role, app, and command. Use the least privilege needed, and prefer explicit allowlists for agents that can make changes. Policy cannot elevate the turn’s effective grants.',
  },
  routing: {
    label: 'Model routing',
    description:
      'Choose a model selection strategy or pin a model, not both. Leave both unset to follow the base role’s model tier. Fast and cross-family routing can fall back to the parent model if no eligible alternative is available.',
    options: settingOptions(RoutingSchema.options, {
      parent: ['Parent model', 'Reuse the parent’s model for continuity.'],
      fast: [
        'Fast model',
        'Prefer a fast available model for bounded work where latency matters more than depth.',
      ],
      'cross-family': [
        'Different model family',
        'Prefer a model from another family for an independent perspective, such as a second review.',
      ],
    }),
  },
  thinking: {
    label: 'Thinking',
    description:
      'Trade response time and token use for reasoning depth. Leave unset for the routing strategy’s default or the parent’s setting. The chosen model clamps the level to what it supports.',
    options: settingOptions(ThinkingSchema.options, {
      off: ['Off', 'Request no extra reasoning for straightforward work.'],
      minimal: [
        'Minimal',
        'Use the smallest nonzero reasoning level for simple checks.',
      ],
      low: ['Low', 'Use a small reasoning budget for well-scoped tasks.'],
      medium: [
        'Medium',
        'Balance reasoning depth and latency for multi-step work.',
      ],
      high: [
        'High',
        'Spend more time reasoning through complex changes or ambiguous evidence.',
      ],
      xhigh: [
        'Extra high',
        'Request maximum reasoning depth for difficult work at greater time and token cost.',
      ],
    }),
  },
  maxTurns: {
    label: 'Turn limit',
    description:
      'Cap how many turns a delegated assignment can take. A lower cap bounds work but may end it before verification; leave unset to use the base role’s turn limit.',
    min: SUBAGENT_TURN_LIMITS.minimum,
    max: SUBAGENT_TURN_LIMITS.maximum,
  },
  model: {
    label: 'Subagent model',
    description:
      'Pin an available model for consistent subagent behavior instead of using a routing strategy. Leave unset to use routing or the role’s model tier; a launch can request its own model.',
  },
  instructions: {
    label: 'Role instructions',
    description:
      'Add guidance for this role or specialist, such as review criteria or deliverables. Leaving it blank keeps the base role’s instructions; extra guidance does not change isolation or grants.',
  },
  'communication.verbosity': {
    label: 'Reply length',
    description:
      'Set the usual level of detail. Short replies reduce noise; detailed replies make rationale and trade-offs easier to audit. A session can supply its own reply style.',
    options: settingOptions(
      CommunicationPreferencesSchema.shape.verbosity.unwrap().options,
      {
        minimal: ['Minimal', COMMUNICATION_VERBOSITY.minimal],
        concise: ['Concise', COMMUNICATION_VERBOSITY.concise],
        detailed: ['Detailed', COMMUNICATION_VERBOSITY.detailed],
      },
    ),
    defaultValue: COMMUNICATION_DEFAULTS.verbosity,
  },
  'communication.progress': {
    label: 'Progress updates',
    description:
      'Choose how often substantive work should interrupt the conversation. Fewer updates reduce noise, while more frequent updates help readers follow long work.',
    options: settingOptions(
      CommunicationPreferencesSchema.shape.progress.unwrap().options,
      {
        none: ['No routine updates', COMMUNICATION_PROGRESS.none],
        milestones: ['Milestones', COMMUNICATION_PROGRESS.milestones],
        frequent: ['Frequent', COMMUNICATION_PROGRESS.frequent],
      },
    ),
    defaultValue: COMMUNICATION_DEFAULTS.progress,
  },
  'communication.toolLabels': {
    label: 'Tool labels',
    description:
      'Label related tool calls in web chat. Leave unset to inherit web narration. Session overrides take precedence.',
    defaultValue: String(COMMUNICATION_DEFAULTS.toolLabels),
  },
  'communication.decisionMarker': {
    label: 'Decision marker',
    description:
      'Use “Your move” in web chat when work cannot continue without a decision. Omit it for optional follow-ups; session instructions can override this setting.',
    defaultValue: String(COMMUNICATION_DEFAULTS.decisionMarker),
  },
  'communication.completionSummary': {
    label: 'Completion summary',
    description:
      'Close substantive work with results, verification, and remaining action. Keep it on for easier handoffs or turn it off to avoid a routine recap.',
    defaultValue: String(COMMUNICATION_DEFAULTS.completionSummary),
  },
  'communication.instructions': {
    label: 'Communication instructions',
    description:
      'Add reply conventions not covered by the controls, such as how to report uncertainty. Leave blank for no extra guidance; never store secrets here.',
  },
} satisfies Record<AgentSettingKey, AgentSetting>;

export function linksRevision(roster: AgentRoster | undefined | null) {
  const edges = Object.entries(roster?.entries ?? {})
    .flatMap(([id, entry]) =>
      Object.entries(entry.definition.links ?? {}).map(([kind, link]) =>
        [id, kind, link?.source].join(':'),
      ),
    )
    .sort();
  return createHash('sha256').update(JSON.stringify(edges)).digest('hex');
}
export function checkBlockPins(
  id: string,
  definition: AgentDefinition,
  roster: AgentRoster,
  history: AgentDefinition[] = [],
) {
  const existing = Object.hasOwn(roster.entries, id)
    ? roster.entries[id]?.definition
    : undefined;
  for (const kind of agentBlockKinds) {
    const link = definition.links?.[kind];
    if (!link) continue;
    if (link.source === id) return false;
    if (
      [existing, ...history].some((item) => {
        const pin = item?.links?.[kind];
        return (
          pin?.source === link.source && matchesBlock(kind, link.base, pin.base)
        );
      })
    )
      continue;
    if (link.source === roster.defaultAgent) return false;
    const source = Object.hasOwn(roster.entries, link.source)
      ? roster.entries[link.source]?.definition
      : undefined;
    if (!source || !matchesBlock(kind, link.base, source)) return false;
  }
  return true;
}
export interface AgentCatalogue {
  readonly linksRevision?: string;
  readonly settings?: Record<string, AgentSetting>;
  readonly defaultPersonas?: Readonly<
    Record<Capabilities['workspace'], string>
  >;
  readonly subagentRoles: readonly SubagentRoleSpec[];
  readonly agents: readonly {
    id: string;
    identityEmail: string;
    mode: Mode;
    workspace: Capabilities['workspace'];
    accessTier?: AgentAccessTier;
    inheritedGithubPolicy?: GithubPolicy;
    peerOptions?: Array<{ id: string; roles: string[]; reason?: string }>;
    subagentAccess: boolean;
    requiredFor?: string;
    inheritedEngineRole: 'admin' | 'viewer';
    definition: AgentDefinition;
    tools: readonly string[];
    mcpPatterns: readonly string[];
    privateMcpPrefixes: readonly string[];
  }[];
  readonly skills: readonly string[];
  readonly repositories: readonly string[];
  readonly models: readonly string[];
  readonly sandboxPools?: readonly string[];
  readonly customTools: readonly string[];
  readonly customMcpPatterns: readonly string[];
  readonly customPrivateMcpPrefixes: readonly string[];
  readonly tierTools?: Readonly<Record<AgentAccessTier, readonly string[]>>;
  readonly tierMcpPatterns?: Readonly<
    Record<AgentAccessTier, readonly string[]>
  >;
  readonly tierPrivateMcpPrefixes?: Readonly<
    Record<AgentAccessTier, readonly string[]>
  >;
}

export class AgentRegistry {
  readonly profiles = new Map<string, Profile>();
  private roster?: AgentRoster;
  private readonly configuredRepos: string[];
  private repositories: string[];

  constructor(
    private readonly skills: readonly string[],
    github: GithubAppConfig | null,
    private readonly models: readonly string[] = [],
    private readonly identityDomain: string = DEFAULT_IDENTITY_DOMAIN,
    private readonly githubAllowedRepos: readonly string[] = [],
    private readonly defaultMcp: readonly string[] = [],
    private readonly inventory?: {
      available(): readonly string[];
      privatePrefixes: readonly string[];
      readOnlyPrefixes?: readonly string[];
      ownerPrefixes?: readonly string[];
      sandboxPools?: readonly string[];
      defaultPersonas?: AgentCatalogue['defaultPersonas'];
    },
  ) {
    this.configuredRepos = github
      ? [`${github.owner}/${github.repo}`.toLowerCase()]
      : [];
    this.repositories = this.configuredRepos;
  }

  setDiscoveredRepositories(repos: readonly string[]): void {
    const merged = [
      ...new Set([
        ...this.configuredRepos,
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
    { defaultGithubAccess }: Capabilities,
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
    if (defaultGithubAccess !== null && this.configuredRepos.length > 0) {
      return {
        mode: 'selected',
        repos: this.configuredRepos.map((repo) => ({
          repo,
          preset: defaultGithubAccess,
        })),
      };
    }
    return emptyGithubPolicy();
  }

  get sandboxPools() {
    return this.inventory?.sandboxPools ?? [];
  }
  availableTools() {
    return new Set(this.inventory?.available());
  }
  defaultAgent(): string {
    if (!this.roster) throw new Error('No current agent roster');
    return this.roster.defaultAgent;
  }

  private requiredFor(id: string): string | undefined {
    return id === this.defaultAgent() ? 'Crew’s default agent' : undefined;
  }

  private withConnectors(
    capabilities: Capabilities,
    id: string,
    defaultAgent: string,
  ): Capabilities {
    if (id !== defaultAgent || !this.defaultMcp.length) return capabilities;
    const tools = capabilities.tools;
    return {
      ...capabilities,
      tools: {
        ...tools,
        mcp: [...new Set([...tools.mcp, ...this.defaultMcp])],
      },
    };
  }

  private capabilitiesFor(id: string): Capabilities | undefined {
    const entries = this.roster?.entries;
    const capabilities =
      entries && Object.hasOwn(entries, id)
        ? entries[id]?.capabilities
        : undefined;
    return capabilities
      ? this.withConnectors(capabilities, id, this.defaultAgent())
      : undefined;
  }

  loadRoster(
    roster: AgentRoster,
    check?: (profiles: ReadonlyMap<string, Profile>) => void,
  ): void {
    if (this.roster === roster) return;
    const compiled = new Map(this.profiles);
    this.compile(compiled, roster, this.roster);
    check?.(compiled);
    this.roster = roster;
    this.profiles.clear();
    for (const [id, profile] of compiled) this.profiles.set(id, profile);
  }

  private mcpAccess(capabilities: Capabilities, isDefault: boolean) {
    const { tools } = capabilities;
    const readOnly = this.inventory?.readOnlyPrefixes ?? [];
    const ownerOnly = this.inventory?.ownerPrefixes ?? [];
    const custom =
      !isDefault &&
      !isScopedCeiling(capabilities) &&
      capabilities.sandbox.network === 'mate-sandbox' &&
      tools.base.length === BASE_TOOLS.length &&
      tools.mcp.every((pattern) => pattern.endsWith('_*'));
    const mcpPatterns = new Set(
      tools.mcp.filter(
        (pattern) => !ownerOnly.some((prefix) => pattern.startsWith(prefix)),
      ),
    );
    if (custom || isDefault)
      for (const prefix of readOnly) mcpPatterns.add(`${prefix}*`);
    return {
      mcpPatterns: [...mcpPatterns],
      privateMcpPrefixes: custom
        ? [...(this.inventory?.privatePrefixes ?? []), ...ownerOnly]
        : isDefault
          ? ownerOnly
          : [],
    };
  }

  validate(
    id: string,
    value: AgentDefinition,
    owner = false,
    scopedCreate = false,
  ): string | null {
    const existingEntry = this.roster?.entries[id];
    const capabilities = scopedCreate
      ? (this.capabilitiesFor(id) ?? scopedCapabilities())
      : (value.accessTier || existingEntry?.definition.radioPublishing) &&
          id !== this.roster?.defaultAgent
        ? agentEntry(value, existingEntry).capabilities
        : (this.capabilitiesFor(id) ??
          capabilitiesForTier(value.accessTier ?? 'owner'));
    if (!AgentId.safeParse(id).success || id === 'custodian')
      return 'invalid agent ID';
    if (
      value.accessTier &&
      ((value.radioPublishing && value.accessTier !== 'owner') ||
        value.tools?.includes(RADIO_TOOL))
    )
      return 'Radio publishing requires the dedicated scoped Disco Studio.';
    const terminal = value.terminalHosts ?? [];
    if (
      terminal.length ||
      this.roster?.entries[id]?.definition.terminalHosts?.length
    ) {
      if (
        terminal.some(
          (t) =>
            (t.access === 'kiosk' || t.access === 'radio') &&
            (id !== RADIO_PROFILE || !t.host.startsWith('homepi4.')),
        )
      )
        return 'Radio and kiosk access are only available to Disco Studio on homepi4.';
      if (!owner || scopedCreate)
        return 'Only the installation owner can edit an agent with terminal access.';
      if (
        terminal.some((t) => t.access === 'shell') &&
        capabilities?.sandbox.network === 'mate-sandbox-reader'
      )
        return 'Reader profiles cannot run shell commands on fleet hosts.';
    }
    const email = agentEmail(id, this.identityDomain);
    if (
      this.roster?.retired.some(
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
    if (
      capabilities?.workspace === 'deployment' &&
      (value.repositories.length || value.setup)
    ) {
      return 'this agent uses the deployment workspace; create an agent with a repository workspace for a different checkout or setup script';
    }
    for (const peer of value.teammates ?? []) {
      if (peer === id) return 'An agent cannot be its own teammate.';
      if (
        (!this.profiles.has(peer) || this.profiles.get(peer)?.personalChat) &&
        !this.profiles.get(id)?.teammates?.includes(peer)
      )
        return 'Choose a current roster agent as a teammate.';
    }
    if (value.defaultModel && !this.models.includes(value.defaultModel))
      return 'this model is not available';
    for (const [role, defaults] of Object.entries({
      ...value.subagentDefaults,
      ...value.specialists,
    })) {
      if (defaults.model && !this.models.includes(defaults.model))
        return `this model is not available for ${role}`;
    }
    const ceiling = capabilities ?? CUSTOM;
    const { mcpPatterns, privateMcpPrefixes: privatePrefixes } = this.mcpAccess(
      ceiling,
      id === this.roster?.defaultAgent,
    );
    const options = new Set([...toolsFor(ceiling), ...mcpPatterns]);
    const selected = new Set(value.tools);
    if (
      (value.radioPublishing ||
        this.roster?.entries[id]?.definition.radioPublishing) &&
      (!owner || scopedCreate)
    )
      return 'Only the installation owner can edit the radio publisher.';
    if (
      value.radioPublishing &&
      (id !== RADIO_PROFILE ||
        email !== RADIO_PRINCIPAL ||
        (!isScopedCeiling(ceiling) && value.accessTier !== 'owner') ||
        selected.has(RADIO_TOOL))
    )
      return 'Choose the Disco Studio identity without the private approval tool.';
    if (
      selected.has(RADIO_TOOL) &&
      (!owner ||
        !isScopedCeiling(ceiling) ||
        id !== RADIO_PROFILE ||
        email !== RADIO_PRINCIPAL ||
        [...selected].some(
          (n) => n !== RADIO_TOOL && !scopedVoice.includes(n),
        ) ||
        value.teammates?.length ||
        value.siteAccess ||
        value.repositories.length)
    )
      return 'Radio requires a dedicated scoped studio.';
    const previous = capabilities
      ? this.roster?.entries[id]?.definition.tools
      : null;
    const available = this.availableTools();
    if (isScopedCeiling(ceiling)) {
      if (value.setup) return 'Scoped agents cannot run workspace setup.';
      const privileged = (name: string) =>
        scopedSites.includes(name) ||
        scopedVoice.includes(name) ||
        name === RADIO_TOOL;
      if (
        !owner &&
        (previous?.some(privileged) || [...selected].some(privileged))
      )
        return 'Only the owner can edit scoped integrations.';
      if (owner) {
        if (id === RADIO_PROFILE) options.add(RADIO_TOOL);
        for (const name of scopedSites) options.add(name);
        for (const name of scopedVoice)
          if (available.has(name) || previous?.includes(name))
            options.add(name);
      }
      if (value.siteAccess) return 'Manage this agent’s roles in Site Access.';
    }
    if (!owner && previous?.some((name) => privateTool(privatePrefixes, name)))
      return 'Only the owner can edit an agent with private MCP grants.';
    for (const name of selected) {
      if (options.has(name)) continue;
      const permitted =
        withinMcp(mcpPatterns, name) ||
        (owner && privateTool(privatePrefixes, name));
      if (!permitted || (!available.has(name) && !previous?.includes(name)))
        return `tool is not available to this agent: ${name}`;
      if (selected.has(groupOf(name)))
        return 'Choose individual MCP tools or the whole server, not both.';
    }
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
    if (!this.profiles.has(id) && this.profiles.size >= 30)
      return 'at most 30 agents are allowed';
    const pools = this.inventory?.sandboxPools ?? [];
    if (
      value.sandboxPool &&
      pools.length > 0 &&
      !pools.includes(value.sandboxPool)
    ) {
      return `sandbox pool must be one of ${pools.join(', ')}`;
    }
    return null;
  }

  previewProfile(id: string, definition: AgentDefinition) {
    const roster = this.roster;
    if (!roster) return undefined;
    const existing = Object.hasOwn(roster.entries, id)
      ? roster.entries[id]
      : undefined;
    const profiles = new Map<string, Profile>();
    this.compile(profiles, {
      ...roster,
      entries: { [id]: agentEntry(definition, existing) },
    });
    return profiles.get(id);
  }

  private compile(
    profiles: Map<string, Profile>,
    roster: AgentRoster,
    previous?: AgentRoster,
  ): void {
    const retired = new Set(roster.retired);
    for (const id of profiles.keys()) {
      if (!Object.hasOwn(roster.entries, id) || retired.has(id))
        profiles.delete(id);
    }
    for (const [id, { capabilities, definition }] of Object.entries(
      roster.entries,
    )) {
      if (id === 'custodian' || retired.has(id)) continue;
      const prior =
        previous && Object.hasOwn(previous.entries, id)
          ? previous.entries[id]
          : undefined;
      if (
        profiles.has(id) &&
        previous?.defaultAgent === roster.defaultAgent &&
        prior?.capabilities === capabilities &&
        prior.definition === definition
      )
        continue;
      const templateWithConnectors = this.withConnectors(
        capabilities,
        id,
        roster.defaultAgent,
      );
      const {
        workspace: workspaceKind,
        instructions,
        projectGithubAuthorization,
        ...template
      } = templateWithConnectors;
      const installationAuthority =
        id === roster.defaultAgent &&
        workspaceKind === 'deployment' &&
        sameGrants(template.grants, DEFAULT_CEILING.grants) &&
        projectGithubAuthorization === true;
      const deployment = workspaceKind === 'deployment';
      const enabled = new Set(definition.tools ?? toolsFor(template));
      const scoped = isScopedCeiling(capabilities);
      const { mcpPatterns, privateMcpPrefixes: privatePrefixes } =
        this.mcpAccess(templateWithConnectors, id === roster.defaultAgent);
      const skills =
        this.availableSkills(definition) ?? (deployment ? null : []);
      const workspace = deployment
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
      profiles.set(id, {
        ...template,
        budget: { turnMinutes: template.budget.turnMinutes },
        installationAuthority,
        sandbox: {
          ...template.sandbox,
          ...(definition.sandboxPool ? { pool: definition.sandboxPool } : {}),
        },
        id,
        ...(id === roster.defaultAgent ? { personalChat: true as const } : {}),
        description: definition.description ?? undefined,
        displayName:
          id === roster.defaultAgent
            ? 'Personal chat'
            : (definition.displayName ?? undefined),
        sprite:
          definition.sprite ??
          defaultSprite(id, definition.displayName, id === roster.defaultAgent),
        preamble: deployment ? deploymentPreamble : repositoryPreamble,
        overrides: (grants, login) =>
          [
            projectGithubAuthorization
              ? githubProjectGuidance(grants, login)
              : '',
            instructions,
          ]
            .filter(Boolean)
            .join('\n\n'),
        tools: {
          base: template.tools.base.filter((name) => enabled.has(name)),
          mcp: [...enabled].filter((name) => withinMcp(mcpPatterns, name)),
          wake: template.tools.wake && enabled.has(WAKE_TOOL),
          recall: template.tools.recall && enabled.has(RECALL_THREAD_TOOL),
          subagents:
            Boolean(template.tools.subagents) &&
            (enabled.has(SUBAGENT_GROUP) ||
              SUBAGENT_TOOLS.some((name) => enabled.has(name))),
          worktree:
            Boolean(template.tools.worktree) && enabled.has(WORKTREE_TOOL),
          handoff: Boolean(template.tools.handoff) && enabled.has(HANDOFF_TOOL),
        },
        terminalHosts: definition.terminalHosts,
        privateMcp: [...enabled].filter(
          (name) =>
            privateTool(privatePrefixes, name) ||
            (scoped && scopedVoice.includes(name)),
        ),
        ...(id === RADIO_PROFILE &&
        definition.radioPublishing &&
        (scoped || definition.accessTier === 'owner') &&
        !enabled.has(RADIO_TOOL)
          ? { radioPublishing: true }
          : {}),
        ...(scoped
          ? {
              ...(id === RADIO_PROFILE && enabled.has(RADIO_TOOL)
                ? { radio: true }
                : {}),
              privateSiteTools: scopedSites.filter((name) => enabled.has(name)),
            }
          : {}),
        siteTools: template.grants.kthxSites && enabled.has(SITE_GROUP),
        defaultModel: this.models.find(
          (model) => model === definition.defaultModel,
        ),
        delegationFlow: definition.delegationFlow,
        teammates: definition.teammates,
        disabledSubagentRoles: definition.disabledSubagentRoles,
        specialists: definition.specialists,
        subagentDefaults: definition.subagentDefaults,
        communication: definition.communication,
        webNarration: definition.webNarration,
        sitePalette: definition.sitePalette,
        persona: definition.persona,
        prompt: definition.prompt,
        skills,
        workspace,
        githubPolicy: this.resolveGithubPolicy(capabilities, definition),
        githubPolicyIsDefault:
          deployment &&
          !definition.githubPolicy &&
          !definition.repositories.length,
        ...(!scoped && definition.siteAccess
          ? { siteAccess: definition.siteAccess }
          : {}),
        enginePolicy: definition.enginePolicy ?? {
          role: installationAuthority ? 'admin' : 'viewer',
        },
      });
    }
  }

  private peerOptions(profile: Profile) {
    const parentProfile = { ...profile, teammates: undefined };
    const roles = enabledSubagentRoles(parentProfile);
    return [...this.profiles.values()]
      .filter((peer) => peer.id !== profile.id && !peer.personalChat)
      .map((agentProfile) => {
        const allowed: string[] = [];
        let reason = profile.tools.subagents
          ? 'No roles are enabled.'
          : 'Enable delegation tools first.';
        for (const { roleSpec } of roles) {
          const denial = validateSubagentDelegation({
            parentProfile,
            roleSpec,
            agentProfile,
          });
          if (denial) reason = denial;
          else allowed.push(roleSpec.id);
        }
        return {
          id: agentProfile.id,
          roles: allowed,
          ...(!allowed.length ? { reason } : {}),
        };
      });
  }
  private availableSkills(definition: AgentDefinition) {
    return (
      definition.skills?.filter((name) => this.skills.includes(name)) ?? null
    );
  }

  editorDefinition(
    definition: AgentDefinition,
    scoped: boolean,
  ): AgentDefinition {
    const editable = {
      ...definition,
      skills: this.availableSkills(definition),
    };
    if (scoped) delete editable.siteAccess;
    return editable;
  }

  catalogue(): AgentCatalogue {
    const ownerCap = ownerCapabilities();
    const memberCap = memberCapabilities();
    const ownerMcp = this.mcpAccess(ownerCap, false);
    const memberMcp = this.mcpAccess(memberCap, false);
    return {
      agents: [...this.profiles.values()]
        .filter((profile) => !profile.personalChat)
        .map((profile) => {
          const { id, mode } = profile;
          const capabilities = this.capabilitiesFor(id) ?? ownerCap;
          const definition = this.roster?.entries[id]?.definition ?? EMPTY;
          const scoped = isScopedCeiling(capabilities);
          return {
            id,
            identityEmail: agentEmail(id, this.identityDomain),
            mode,
            workspace: capabilities.workspace,
            ...(!scoped
              ? {
                  accessTier:
                    definition.accessTier ?? inferredAccessTier(capabilities),
                }
              : {}),
            inheritedGithubPolicy:
              capabilities.workspace === 'deployment'
                ? this.resolveGithubPolicy(capabilities, EMPTY)
                : undefined,
            requiredFor: this.requiredFor(id),
            inheritedEngineRole: 'viewer',
            definition: this.editorDefinition(definition, scoped),
            tools: toolsFor(capabilities),
            ...this.mcpAccess(capabilities, id === this.defaultAgent()),
            ...(scoped
              ? {
                  tools: [...toolsFor(capabilities), ...scopedSites],
                  mcpPatterns: [...scopedVoice],
                }
              : {}),
            peerOptions: this.peerOptions(profile),
            subagentAccess: Boolean(capabilities.tools.subagents),
          };
        }),
      ...(this.inventory?.defaultPersonas
        ? { defaultPersonas: this.inventory.defaultPersonas }
        : {}),
      skills: this.skills,
      repositories: this.repositories,
      models: this.models,
      ...(this.inventory?.sandboxPools?.length
        ? { sandboxPools: this.inventory.sandboxPools }
        : {}),
      subagentRoles: Object.values(SUBAGENT_ROLES),
      settings: AGENT_SETTINGS,
      linksRevision: linksRevision(this.roster),
      customTools: toolsFor(ownerCap),
      customMcpPatterns: ownerMcp.mcpPatterns,
      customPrivateMcpPrefixes: ownerMcp.privateMcpPrefixes,
      tierTools: {
        owner: toolsFor(ownerCap),
        member: toolsFor(memberCap),
      },
      tierMcpPatterns: {
        owner: ownerMcp.mcpPatterns,
        member: memberMcp.mcpPatterns,
      },
      tierPrivateMcpPrefixes: {
        owner: ownerMcp.privateMcpPrefixes,
        member: memberMcp.privateMcpPrefixes,
      },
    };
  }
}
