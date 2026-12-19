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
import {
  builderOverrides,
  dreamerOverrides,
  LEGACY_PROFILES,
  readOnlyGuidance,
} from './agent-seeds.ts';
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
  deploymentPreamble,
  githubProjectGuidance,
  grantsWithin,
  HANDOFF_TOOL,
  LEGACY_PRIVILEGED_AGENT_ID,
  MCP_PATTERN,
  type Mode,
  NETWORKS,
  type Profile,
  SUBAGENT_TOOLS,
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

export const SpriteRecipeSchema = z.strictObject({
  role: z.enum(roles),
  body: z.enum(bodies),
  color: z.enum(colors),
  seed: z.uint32(),
});

const AgentFields = z.strictObject({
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
type LegacyAgentRole = keyof typeof SEED_ROLES;

const RolesSchema = z.strictObject({
  operator: AgentId,
  household: AgentId,
  sharedChat: AgentId,
  alertResponse: AgentId,
  memory: AgentId,
});

export const LegacyAgentRosterSchema = z
  .strictObject({
    entries: z.record(
      AgentId,
      z.strictObject({
        preset: z
          .string()
          .refine((id) => LEGACY_PROFILES.has(id))
          .nullable(),
        definition: AgentDefinitionSchema,
      }),
    ),
    roles: RolesSchema,
    retired: z.array(AgentId),
  })
  .refine(({ entries, roles, retired }) =>
    (Object.keys(SEED_ROLES) as LegacyAgentRole[]).every((role) => {
      const id = roles[role];
      return (
        Object.hasOwn(entries, id) &&
        entries[id]?.preset === SEED_ROLES[role] &&
        !retired.includes(id)
      );
    }),
  );
type LegacyAgentRoster = z.infer<typeof LegacyAgentRosterSchema>;

const repositoryPreamble: Profile['preamble'] = (channel, { workspace }) =>
  `You are answering in ${channel}. The first workspace tool starts a worker at ${workspace}. The worker and local changes are temporary.`;

const LEGACY_INSTRUCTIONS = {
  inspection: readOnlyGuidance,
  report: dreamerOverrides,
  sites: builderOverrides,
};
const limit = z.number().int().positive().nullable();
const LegacyCapabilitiesSchema = z.strictObject({
  mode: z.enum(['interactive', 'automation', 'job']),
  preamble: z.enum([
    'workspace',
    'infrastructure',
    'inspection',
    'alerts',
    'recall',
    'sites',
  ]),
  overrides: z.enum([
    'none',
    'infrastructure',
    'inspection',
    'report',
    'sites',
  ]),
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
    subagents: z
      .union([z.literal(false), z.enum(['readonly', 'full'])])
      .optional(),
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
    turnsPerThread: limit,
    turnsPerDay: limit,
  }),
  workspace: z.enum(['deployment', 'repositories']),
  defaultGithubAccess: z.enum(['read', 'contribute']).nullable(),
});
const CapabilitiesSchema = LegacyCapabilitiesSchema.omit({
  preamble: true,
  overrides: true,
}).extend({
  instructions: z.string().optional(),
  projectGithubAuthorization: z.boolean().optional(),
});
type Capabilities = z.infer<typeof CapabilitiesSchema>;

const LegacyRosterEntries = z.record(
  AgentId,
  z.strictObject({
    capabilities: LegacyCapabilitiesSchema.safeExtend({
      ownerSections: z.array(z.string()).nullable().optional(),
    }).transform(
      ({ ownerSections: _removed, ...capabilities }) => capabilities,
    ),
    definition: AgentDefinitionSchema,
  }),
);

export const AgentRosterV2Schema = z
  .strictObject({
    entries: LegacyRosterEntries,
    roles: RolesSchema,
    retired: z.array(AgentId),
  })
  .refine(({ entries, roles, retired }) =>
    (Object.keys(SEED_ROLES) as LegacyAgentRole[]).every((role) =>
      validRole(entries, roles[role], retired, role),
    ),
  );

export const AgentRosterV3Schema = z
  .strictObject({
    entries: LegacyRosterEntries,
    roles: z.strictObject({ operator: AgentId }),
    retired: z.array(AgentId),
  })
  .refine(
    ({ entries, roles, retired }) =>
      validRole(entries, roles.operator, retired, 'operator') &&
      entries[roles.operator]?.definition.displayName === 'Default',
  );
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

type V3Roster = z.infer<typeof AgentRosterV3Schema>;

export function migrateAgentRosterV3(previous: V3Roster): AgentRoster {
  const entries = Object.fromEntries(
    Object.entries(previous.entries).map(
      ([
        id,
        {
          capabilities: { preamble, overrides, ...capabilities },
          definition,
        },
      ]) => {
        const instructions = [
          preamble === 'inspection' || preamble === 'alerts'
            ? 'Report findings, evidence, and the change you recommend; do not make the change.'
            : '',
          preamble === 'alerts'
            ? 'Start from the alert rule and its description. Check whether it still fires, and report what owns the fix.'
            : '',
          preamble === 'recall'
            ? 'Propose lessons for the owner to review and save in the web app.'
            : '',
          preamble === 'sites' ? 'You are building quick sites.' : '',
          overrides === 'inspection' ||
          overrides === 'report' ||
          overrides === 'sites'
            ? LEGACY_INSTRUCTIONS[overrides]()
            : '',
        ]
          .filter(Boolean)
          .join('\n\n');
        return [
          id,
          {
            capabilities: {
              ...capabilities,
              ...(instructions ? { instructions } : {}),
              ...(overrides === 'infrastructure'
                ? { projectGithubAuthorization: true }
                : {}),
            },
            definition,
          },
        ];
      },
    ),
  );
  return AgentRosterSchema.parse({
    entries,
    defaultAgent: previous.roles.operator,
    retired: previous.retired,
  });
}

function validRole(
  entries: Record<
    string,
    { capabilities: Pick<Capabilities, 'mode' | 'grants' | 'sandbox'> }
  >,
  id: string,
  retired: string[],
  role: LegacyAgentRole,
): boolean {
  return validBinding(entries, id, retired, ROLE_CEILINGS[role]);
}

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
const CUSTOM = {
  mode: 'interactive',
  model: null,
  tools: {
    base: BASE_TOOLS,
    mcp: [],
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
  workspace: 'repositories',
  defaultGithubAccess: null,
} as const;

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

const ROLE_CEILINGS = {
  operator: DEFAULT_CEILING,
  household: {
    mode: 'interactive',
    sandbox: { network: 'mate-sandbox-reader' },
    grants: {
      ...CUSTOM.grants,
      kube: 'reader',
      github: false,
    },
  },
  sharedChat: {
    mode: 'interactive',
    sandbox: { network: 'mate-sandbox-reader' },
    grants: {
      ...CUSTOM.grants,
      github: false,
      kthxSites: true,
    },
  },
  alertResponse: {
    mode: 'job',
    sandbox: { network: 'mate-sandbox-reader' },
    grants: {
      ...CUSTOM.grants,
      kube: 'reader',
      github: false,
    },
  },
  memory: {
    mode: 'job',
    sandbox: { network: 'mate-sandbox-reader' },
    grants: {
      ...CUSTOM.grants,
      github: false,
    },
  },
} as const;

const SEED_RENDERING = {
  operator: ['Operator', 'infrastructure', 'infrastructure'],
  investigator: ['Investigator', 'inspection', 'inspection'],
  default: ['Household Assistant', 'inspection', 'inspection'],
  builder: ['Site Builder', 'sites', 'sites'],
  responder: ['Alert Responder', 'alerts', 'inspection'],
  dreamer: ['Memory Curator', 'recall', 'report'],
} as const;

export function migrateAgentRoster(legacy: LegacyAgentRoster): AgentRoster {
  return migrateAgentRosterV2(convertLegacyRoster(legacy));
}

function convertLegacyRoster(legacy: LegacyAgentRoster) {
  const entries = Object.fromEntries(
    Object.entries(legacy.entries).map(([id, { preset, definition }]) => {
      if (preset === null)
        return [
          id,
          {
            capabilities: {
              ...CUSTOM,
              preamble: 'workspace',
              overrides: 'none',
            },
            definition,
          },
        ];
      const template = LEGACY_PROFILES.get(preset);
      if (!template || !Object.hasOwn(SEED_RENDERING, preset))
        throw new Error(`Unknown legacy capability preset: ${preset}`);
      const [displayName, preamble, overrides] =
        SEED_RENDERING[preset as keyof typeof SEED_RENDERING];
      const { mode, model, tools, grants, sandbox, budget } = template;
      return [
        id,
        {
          capabilities: {
            mode,
            model,
            tools,
            grants,
            sandbox,
            budget,
            preamble,
            overrides,
            workspace: 'deployment',
            defaultGithubAccess: !grants.github
              ? null
              : preset === DEFAULT_PROFILE
                ? 'contribute'
                : 'read',
          },
          definition: {
            ...definition,
            displayName: definition.displayName ?? displayName,
          },
        },
      ];
    }),
  );
  return AgentRosterV2Schema.parse({ ...legacy, entries });
}

export function migrateAgentRosterV2(
  previous: z.infer<typeof AgentRosterV2Schema>,
): AgentRoster {
  const { operator } = previous.roles;
  const retired = new Set(previous.retired);
  const entries = Object.fromEntries(
    Object.entries(previous.entries).flatMap(([id, entry]) => {
      if (id === operator) {
        return [
          [
            id,
            {
              ...entry,
              definition: { ...entry.definition, displayName: 'Default' },
            },
          ],
        ];
      }
      if (entry.capabilities.workspace === 'deployment' || id === 'custodian') {
        retired.add(id);
        return [];
      }
      return [[id, entry]];
    }),
  );
  return migrateAgentRosterV3(
    AgentRosterV3Schema.parse({
      entries,
      roles: { operator },
      retired: [...retired],
    }),
  );
}

export function importAgentRoster(
  definitions: AgentDefinitions,
  retired: readonly string[],
): AgentRoster {
  const retiredIds = new Set([
    ...retired.filter((id) => id !== DEFAULT_PROFILE),
    ...[...LEGACY_PROFILES.keys()].filter((id) => id !== DEFAULT_PROFILE),
  ]);
  const custom = Object.fromEntries(
    Object.entries(definitions)
      .filter(
        ([id]) =>
          id !== 'custodian' && id !== DEFAULT_PROFILE && !retiredIds.has(id),
      )
      .map(([id, definition]) => [id, agentEntry(definition)]),
  );
  const defaultEntry: AgentRoster['entries'][string] = {
    capabilities: {
      ...CUSTOM,
      workspace: 'deployment',
      defaultGithubAccess: 'contribute',
      projectGithubAuthorization: true,
      tools: {
        ...CUSTOM.tools,
        base: [...BASE_TOOLS],
        mcp: ['kthx_*'],
        wake: true,
        recall: true,
      },
      grants: DEFAULT_CEILING.grants,
      sandbox: { network: 'mate-sandbox', spares: true },
    },
    definition: {
      ...(Object.hasOwn(definitions, DEFAULT_PROFILE)
        ? (definitions[DEFAULT_PROFILE] ?? EMPTY)
        : EMPTY),
      displayName: 'Default',
    },
  };
  return AgentRosterSchema.parse({
    entries: { [DEFAULT_PROFILE]: defaultEntry, ...custom },
    defaultAgent: DEFAULT_PROFILE,
    retired: [...retiredIds],
  });
}

export function agentEntry(
  definition: AgentDefinition,
  existing?: AgentRoster['entries'][string],
): AgentRoster['entries'][string] {
  return {
    capabilities: existing?.capabilities ?? CapabilitiesSchema.parse(CUSTOM),
    definition,
  };
}

export function scopedCapabilities() {
  const custom = agentEntry({
    prompt: '',
    tools: ['read', 'subagent_*'],
    skills: [],
    repositories: [],
    setup: '',
  });
  const capabilities = {
    ...custom.capabilities,
    tools: {
      ...custom.capabilities.tools,
      base: ['read' as const],
      mcp: [],
      handoff: false,
      subagents: 'readonly' as const,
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
  };
  return capabilities;
}
export function isScopedCeiling(value: Capabilities | typeof CUSTOM) {
  const base = scopedCapabilities();
  return (
    value.budget.turnsPerDay === null &&
    isDeepStrictEqual({ ...value, budget: base.budget }, base)
  );
}
export const scopedSites = [
  'site_read_files',
  'site_create',
  'site_write_files',
];
export const scopedVoice = [
  'elevenlabs_account_get_usage',
  'elevenlabs_creative_list_voices',
  'elevenlabs_creative_generate_speech',
  'elevenlabs_creative_generate_in_flow',
  'elevenlabs_creative_get_flow_run_status',
];
function toolsFor(profile: Pick<Profile, 'tools' | 'grants'>): string[] {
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
      'Hide built-in roles that do not fit this agent without deleting their saved settings. Enabled roles still require delegation access; read-only delegation cannot launch writable roles.',
  },
  specialists: {
    label: 'Specialists',
    description:
      'Add named variants for recurring assignments. Each inherits its base role’s tool, isolation, and read-only rules; its settings are separate from overrides for the built-in role. Disable a specialist to keep its configuration without offering it for delegation.',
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
    label: 'Quick-site palette',
    description:
      'Use the console’s default colors for new quick sites. Turn this off for neutral or project-specific styling; session overrides take precedence and this does not grant site access.',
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
    label: 'Quick-site grants',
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
      'Explain the purpose of related tool calls in web chat before they run. Disable for less narration, or leave unset to inherit the web narration setting unless the session overrides it.',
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
    peerOptions?: Array<{ id: string; roles: string[]; reason?: string }>;
    subagentAccess: NonNullable<Profile['tools']['subagents']>;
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
      ? [github.repo, ...github.extraRepos].map((repo) =>
          `${github.owner}/${repo}`.toLowerCase(),
        )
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
    return this.roster?.defaultAgent ?? DEFAULT_PROFILE;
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

  private mcpAccess(
    capabilities: Capabilities | typeof CUSTOM,
    isDefault: boolean,
  ) {
    const { tools } = capabilities;
    const readOnly = this.inventory?.readOnlyPrefixes ?? [];
    const ownerOnly = this.inventory?.ownerPrefixes ?? [];
    const custom =
      !isDefault &&
      isDeepStrictEqual(
        { ...capabilities, tools: { ...tools, mcp: [] } },
        CUSTOM,
      ) &&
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
    const capabilities =
      this.capabilitiesFor(id) ??
      (scopedCreate ? scopedCapabilities() : undefined);
    if (!AgentId.safeParse(id).success || id === 'custodian')
      return 'invalid agent ID';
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
      id === this.defaultAgent(),
    );
    const options = new Set([...toolsFor(ceiling), ...mcpPatterns]);
    const selected = new Set(value.tools);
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
      if (
        selected.has('site_read_files') &&
        (value.siteAccess?.allowedSites?.length !== 1 ||
          !/^[a-z0-9][a-z0-9-]{0,62}$/.test(
            value.siteAccess.allowedSites[0] ?? '',
          ))
      )
        return 'Select one source site for scoped reads.';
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
      const deployment = workspaceKind === 'deployment';
      const enabled = new Set(definition.tools ?? toolsFor(template));
      const scoped = isScopedCeiling(capabilities);
      const { mcpPatterns, privateMcpPrefixes: privatePrefixes } =
        this.mcpAccess(templateWithConnectors, id === roster.defaultAgent);
      const skills =
        definition.skills?.filter((name) => this.skills.includes(name)) ??
        (deployment ? null : []);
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
            template.tools.subagents &&
            (enabled.has(SUBAGENT_GROUP) ||
              SUBAGENT_TOOLS.some((name) => enabled.has(name)))
              ? template.tools.subagents
              : false,
          worktree:
            Boolean(template.tools.worktree) && enabled.has(WORKTREE_TOOL),
          handoff: Boolean(template.tools.handoff) && enabled.has(HANDOFF_TOOL),
        },
        privateMcp: [...enabled].filter(
          (name) =>
            privateTool(privatePrefixes, name) ||
            (scoped && scopedVoice.includes(name)),
        ),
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
        ...(definition.siteAccess ? { siteAccess: definition.siteAccess } : {}),
        ...(definition.enginePolicy
          ? { enginePolicy: definition.enginePolicy }
          : {}),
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
  catalogue(): AgentCatalogue {
    const custom = this.mcpAccess(CUSTOM, false);
    return {
      agents: [...this.profiles.values()]
        .filter((profile) => !profile.personalChat)
        .map((profile) => {
          const { id, mode } = profile;
          const capabilities = this.capabilitiesFor(id) ?? CUSTOM;
          return {
            id,
            identityEmail: agentEmail(id, this.identityDomain),
            mode,
            workspace: capabilities.workspace,
            requiredFor: this.requiredFor(id),
            inheritedEngineRole:
              id === LEGACY_PRIVILEGED_AGENT_ID ? 'admin' : 'viewer',
            definition: this.roster?.entries[id]?.definition ?? EMPTY,
            tools: toolsFor(capabilities),
            ...this.mcpAccess(capabilities, id === this.defaultAgent()),
            ...(isScopedCeiling(capabilities)
              ? {
                  tools: [...toolsFor(capabilities), ...scopedSites],
                  mcpPatterns: [...scopedVoice],
                }
              : {}),
            peerOptions: this.peerOptions(profile),
            subagentAccess: capabilities.tools.subagents ?? false,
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
      customTools: toolsFor(CUSTOM),
      customMcpPatterns: custom.mcpPatterns,
      customPrivateMcpPrefixes: custom.privateMcpPrefixes,
    };
  }
}
