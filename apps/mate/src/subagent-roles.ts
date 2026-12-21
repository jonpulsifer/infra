import { createHash } from 'node:crypto';
import type { Api, Model } from '@earendil-works/pi-ai';
import {
  clampThinkingLevel,
  type ModelThinkingLevel as ThinkingLevel,
} from '@earendil-works/pi-ai';
import type { ModelSetup } from './brain-inputs.ts';
import {
  EngineRoleSchema,
  emptyGithubPolicy,
  type GithubPolicy,
  isGithubPolicyWithin,
} from './github-policy.ts';
import {
  type BaseTool,
  grantsWithin,
  type Profile,
  sameGrants,
} from './profiles.ts';
import { spec } from './route.ts';

export const SUBAGENT_ROUTING_STRATEGIES = [
  'parent',
  'fast',
  'cross-family',
] as const;
export type SubagentRouting = (typeof SUBAGENT_ROUTING_STRATEGIES)[number];
export const SUBAGENT_THINKING_LEVELS = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
] as const satisfies readonly ThinkingLevel[];
export const SUBAGENT_TURN_LIMITS = { minimum: 1, maximum: 80 } as const;

export type SubagentRoleId =
  | 'researcher'
  | 'planner'
  | 'implementer'
  | 'reviewer'
  | 'verifier';

export type SubagentIsolation = 'shared' | 'worktree' | 'ephemeral-sandbox';

export type SubagentModelTier = 'fast' | 'strong' | 'coding' | 'cross-family';

export interface SubagentRoleSpec {
  readonly id: string;
  readonly label: string;
  readonly defaultIsolation: SubagentIsolation;
  readonly baseTools: readonly BaseTool[];
  readonly allowRecall: boolean;
  readonly defaultMaxTurns: number;
  readonly modelTier: SubagentModelTier;
  readonly readOnly: boolean;
  readonly instructions: string;
}

export const SUBAGENT_ROLE_IDS: readonly SubagentRoleId[] = [
  'researcher',
  'planner',
  'implementer',
  'reviewer',
  'verifier',
];

export const SUBAGENT_ROLES: Readonly<
  Record<SubagentRoleId, SubagentRoleSpec>
> = {
  researcher: {
    id: 'researcher',
    label: 'Codebase Researcher',
    defaultIsolation: 'shared',
    baseTools: ['read'],
    allowRecall: true,
    defaultMaxTurns: 20,
    modelTier: 'fast',
    readOnly: true,
    instructions:
      'You are a read-only researcher subagent. Inspect the supplied file paths and evidence without modifying any files or repository state. Cite exact file paths, line ranges, and verified observations. Finish by calling report_handoff with concise structured findings.',
  },
  planner: {
    id: 'planner',
    label: 'Implementation Planner',
    defaultIsolation: 'shared',
    baseTools: ['read'],
    allowRecall: true,
    defaultMaxTurns: 20,
    modelTier: 'strong',
    readOnly: true,
    instructions:
      'You are an implementation planner subagent. Read the relevant files and produce a concrete, ordered plan naming exact file paths, edits, dependencies, risks, and validation commands. Never edit files. Finish by calling report_handoff.',
  },
  implementer: {
    id: 'implementer',
    label: 'Isolated Implementer',
    defaultIsolation: 'worktree',
    baseTools: ['read', 'write', 'edit', 'bash'],
    allowRecall: false,
    defaultMaxTurns: 35,
    modelTier: 'coding',
    readOnly: false,
    instructions:
      'You are an implementer subagent working inside your own isolated workspace or git worktree. Edit only files relevant to your assigned scope, run targeted validation, and commit your changes cleanly to your worktree branch unless instructed otherwise. Do not push or open pull requests unless explicitly instructed by the coordinator. Finish by calling report_handoff with files changed, commits, and verification output.',
  },
  verifier: {
    id: 'verifier',
    label: 'Verification Runner',
    defaultIsolation: 'shared',
    baseTools: ['read'],
    allowRecall: false,
    defaultMaxTurns: 20,
    modelTier: 'fast',
    readOnly: true,
    instructions:
      'You are a verification subagent. Verify supplied lint, typecheck, build and test evidence against the assigned files. Report missing evidence and failure details; never claim to have run commands by calling report_handoff.',
  },
  reviewer: {
    id: 'reviewer',
    label: 'Independent Reviewer',
    defaultIsolation: 'shared',
    baseTools: ['read'],
    allowRecall: false,
    defaultMaxTurns: 20,
    modelTier: 'cross-family',
    readOnly: true,
    instructions:
      'You are an independent reviewer subagent. Review the target diff, branch, or plan for correctness, edge cases, test coverage, repo conventions, comment-ratchet compliance, and security smells. Cite exact files and lines. Never edit files. Finish by calling report_handoff.',
  },
};

interface EnabledRole {
  roleSpec: SubagentRoleSpec;
  defaults: NonNullable<Profile['subagentDefaults']>[SubagentRoleId];
}

export function enabledSubagentRoles(parent: Profile): EnabledRole[] {
  const access = parent.tools.subagents;
  if (!access) return [];
  const roles: EnabledRole[] = [];
  for (const id of SUBAGENT_ROLE_IDS) {
    if (parent.disabledSubagentRoles?.includes(id)) continue;
    roles.push({
      roleSpec: SUBAGENT_ROLES[id],
      defaults: parent.subagentDefaults?.[id],
    });
  }
  for (const [id, specialist] of Object.entries(parent.specialists ?? {})) {
    if (specialist.disabled) continue;
    const base = SUBAGENT_ROLES[specialist.baseRole];
    roles.push({
      roleSpec: { ...base, id, label: specialist.description },
      defaults: specialist,
    });
  }
  return access === 'readonly'
    ? roles.filter(({ roleSpec }) => roleSpec.readOnly)
    : roles;
}

const FAST_CANDIDATES: readonly string[] = [
  'openai-codex/gpt-6-luna',
  'aperture/gpt-6-luna',
];

const CROSS_FAMILY_CANDIDATES: readonly string[] = [
  'openai-codex/gpt-6-luna',
  'aperture/gpt-6-luna',
  'openai-codex/gpt-6-sol',
];

export function modelFamily(modelSpec: string): string {
  const lower = modelSpec.toLowerCase();
  const slash = lower.indexOf('/');
  const provider = slash > 0 ? lower.slice(0, slash) : '';
  const id = slash > 0 ? lower.slice(slash + 1) : lower;
  if (provider === 'openai-codex' || id.startsWith('gpt-')) return 'openai';
  if (id.startsWith('claude')) return 'anthropic';
  if (id.startsWith('gemini')) return 'google';
  if (id.startsWith('deepseek')) return 'deepseek';
  if (id.startsWith('qwen')) return 'qwen';
  if (id.startsWith('glm')) return 'glm';
  if (id.startsWith('kimi')) return 'kimi';
  if (id.startsWith('step')) return 'step';
  if (id.startsWith('hy')) return 'hunyuan';
  return provider || id;
}

function lookupModel(
  setup: ModelSetup,
  wanted: string,
): Model<Api> | undefined {
  const slash = wanted.indexOf('/');
  if (slash <= 0) return undefined;
  return setup.direct.getModel(wanted.slice(0, slash), wanted.slice(slash + 1));
}

export function resolveSubagentModel(options: {
  readonly roleSpec: SubagentRoleSpec;
  readonly routing?: SubagentRouting | undefined;
  readonly requestedModel?: string | null;
  readonly requestedThinking?: ThinkingLevel | null;
  readonly agentDefaultModel?: string | null;
  readonly parentModel: Model<Api>;
  readonly parentThinking: ThinkingLevel;
  readonly setup: ModelSetup;
  readonly availableModels?: readonly string[];
}): { readonly model: Model<Api>; readonly thinking: ThinkingLevel } {
  const {
    roleSpec,
    requestedModel,
    requestedThinking,
    agentDefaultModel,
    parentModel,
    parentThinking,
    setup,
    availableModels,
  } = options;
  const allow = (candidate: string) =>
    !availableModels || availableModels.includes(candidate);

  if (requestedModel) {
    const found = allow(requestedModel)
      ? lookupModel(setup, requestedModel)
      : undefined;
    if (!found) {
      throw new Error(`Model ${requestedModel} is not available for subagents`);
    }
    return {
      model: found,
      thinking: clampThinkingLevel(found, requestedThinking ?? parentThinking),
    };
  }

  if (agentDefaultModel && allow(agentDefaultModel)) {
    const found = lookupModel(setup, agentDefaultModel);
    if (found) {
      return {
        model: found,
        thinking: clampThinkingLevel(
          found,
          requestedThinking ?? parentThinking,
        ),
      };
    }
  }

  const parentSpec = spec(parentModel);
  const parentFamily = modelFamily(parentSpec);
  const chatgptFallback = setup.router?.status().now.route === 'fallback';

  let chosen: Model<Api> = parentModel;
  let defaultThinking: ThinkingLevel = parentThinking;

  const tier = options.routing ?? roleSpec.modelTier;
  if (tier === 'fast') {
    defaultThinking = 'low';
    for (const candidate of FAST_CANDIDATES) {
      if (chatgptFallback && candidate.startsWith('openai-codex/')) continue;
      if (!allow(candidate)) continue;
      const model = lookupModel(setup, candidate);
      if (model) {
        chosen = model;
        break;
      }
    }
  } else if (tier === 'cross-family') {
    defaultThinking = 'medium';
    const pool = [...CROSS_FAMILY_CANDIDATES, ...(availableModels ?? [])];
    for (const candidate of pool) {
      if (!allow(candidate)) continue;
      if (chatgptFallback && candidate.startsWith('openai-codex/')) continue;
      const family = modelFamily(candidate);
      if (family === 'qwen' || family === parentFamily) continue;
      const model = lookupModel(setup, candidate);
      if (model) {
        chosen = model;
        break;
      }
    }
  }

  return {
    model: chosen,
    thinking: clampThinkingLevel(chosen, requestedThinking ?? defaultThinking),
  };
}

export function needsIsolatedSandbox(
  parent: Profile,
  target: Profile,
): boolean {
  return (
    target.id !== parent.id ||
    target.sandbox.network !== parent.sandbox.network ||
    !sameGrants(parent.grants, target.grants) ||
    (target.workspace?.key ?? null) !== (parent.workspace?.key ?? null)
  );
}

function githubPolicy(profile: Profile): GithubPolicy | null {
  if (profile.githubPolicy) return profile.githubPolicy;
  if (profile.workspace) {
    return {
      mode: 'selected',
      repos: profile.workspace.repositories.map((repo) => ({
        repo: repo.name.toLowerCase(),
        preset: repo.access === 'read-write' ? 'contribute' : 'read',
      })),
    };
  }
  return profile.grants.github ? null : emptyGithubPolicy();
}

export function peerToolBoundaryFingerprint(
  parentProfile: Profile,
  peerProfile: Profile,
  roleSpec: SubagentRoleSpec,
): string {
  const boundary = (profile: Profile) => ({
    id: profile.id,
    coordinator: profile.team?.coordinator,
    mode: profile.mode,
    tools: profile.tools,
    grants: profile.grants,
    githubPolicy: githubPolicy(profile),
    githubPolicyIsDefault: profile.githubPolicyIsDefault,
    personalCheckout: profile.personalCheckout,
    enginePolicy: profile.enginePolicy,
    siteAccess: profile.siteAccess,
    siteTools: profile.siteTools,
    privateMcp: profile.privateMcp,
    skills: profile.skills,
    network: profile.sandbox.network,
    workspaceKey: profile.workspace?.key,
    workspaceRepositories: profile.workspace?.repositories,
    workspaceSkills: profile.workspace?.skills,
  });
  const canonical = JSON.stringify(
    [
      boundary(parentProfile),
      boundary(peerProfile),
      {
        id: roleSpec.id,
        readOnly: roleSpec.readOnly,
        allowRecall: roleSpec.allowRecall,
        baseTools: roleSpec.baseTools,
      },
    ],
    (_key, value) =>
      value !== null && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, value[key]]),
          )
        : value,
  );
  return `v1:${createHash('sha256').update(canonical).digest('hex')}`;
}

function githubPolicyWithin(child: Profile, parent: Profile): boolean {
  const requested = githubPolicy(child);
  const limit = parent.personalCheckout?.workerPolicy ?? githubPolicy(parent);
  if (!requested) return !limit;
  return isGithubPolicyWithin(requested, limit ?? emptyGithubPolicy());
}

function enginePolicyWithin(child: Profile, parent: Profile): boolean {
  const role = (profile: Profile) => profile.enginePolicy?.role ?? 'viewer';
  const childRole = role(child);
  if (childRole === 'none') return true;
  const ranks = EngineRoleSchema.options;
  const within = (scope: 'allowedApps' | 'allowedCommands') => {
    const limit = parent.enginePolicy?.[scope];
    if (!limit) return true;
    const requested = child.enginePolicy?.[scope];
    return Boolean(
      requested?.length && requested.every((entry) => limit.includes(entry)),
    );
  };
  return (
    ranks.indexOf(childRole) <= ranks.indexOf(role(parent)) &&
    within('allowedApps') &&
    within('allowedCommands')
  );
}

export function validateSubagentDelegation(options: {
  readonly parentProfile: Profile;
  readonly roleSpec: SubagentRoleSpec;
  readonly agentProfile?: Profile | null;
  readonly requestedIsolation?: SubagentIsolation | 'auto';
}): string | null {
  const { parentProfile, roleSpec, agentProfile, requestedIsolation } = options;
  const access = parentProfile.tools.subagents ?? false;
  if (!access) {
    return `Profile ${parentProfile.id} cannot launch subagents`;
  }
  if (
    !agentProfile &&
    parentProfile.personalCheckout?.workerPolicy &&
    (requestedIsolation === 'shared' || requestedIsolation === 'worktree')
  )
    return 'Personal GitHub grants require ephemeral-sandbox isolation.';
  if (agentProfile?.personalChat) return 'Personal chat is not a teammate.';
  if (agentProfile?.team) return 'A Team cannot act as a teammate.';
  if (agentProfile) {
    if (parentProfile.delegationLimits?.length) {
      const { delegationLimits, ...base } = parentProfile;
      for (const limit of delegationLimits) {
        const denial = validateSubagentDelegation({
          ...options,
          parentProfile: { ...base, ...limit },
        });
        if (denial) return denial;
      }
    }
    if (
      agentProfile.id !== parentProfile.id &&
      parentProfile.teammates !== undefined &&
      !parentProfile.teammates.includes(agentProfile.id)
    ) {
      return 'Agent is not on the parent team';
    }
    if (
      !grantsWithin(agentProfile.grants, parentProfile.grants) ||
      (agentProfile.installationAuthority &&
        !parentProfile.installationAuthority)
    ) {
      return `Agent ${agentProfile.id} exceeds ${parentProfile.id} permission grants`;
    }
    if (
      parentProfile.sandbox.network === 'mate-sandbox-reader' &&
      agentProfile.sandbox.network !== parentProfile.sandbox.network
    ) {
      return 'Agent exceeds parent sandbox network';
    }
    if (!githubPolicyWithin(agentProfile, parentProfile)) {
      return 'Agent exceeds parent GitHub policy';
    }
    if (!enginePolicyWithin(agentProfile, parentProfile)) {
      return 'Agent exceeds parent engine policy';
    }
    if (
      (requestedIsolation === 'shared' || requestedIsolation === 'worktree') &&
      needsIsolatedSandbox(parentProfile, agentProfile)
    ) {
      return 'This delegation requires ephemeral-sandbox isolation';
    }
  }
  if (roleSpec.readOnly && requestedIsolation === 'worktree')
    return 'Read-only roles cannot create writable worktrees';
  if (agentProfile?.grants.kthxSites && parentProfile.siteAccess) {
    const limit = parentProfile.siteAccess;
    const child = agentProfile.siteAccess;
    const ranks = { viewer: 0, editor: 1, admin: 2 };
    if (
      ranks[child?.maxRole ?? 'admin'] > ranks[limit.maxRole ?? 'admin'] ||
      (limit.allowedSites &&
        (!child?.allowedSites ||
          child.allowedSites.some(
            (name) => !limit.allowedSites?.includes(name),
          )))
    )
      return 'Agent exceeds parent site policy';
  }
  if (access === 'readonly') {
    if (!roleSpec.readOnly) {
      return `Read-only profile ${parentProfile.id} cannot launch ${roleSpec.id} subagents`;
    }
    if (requestedIsolation === 'worktree') {
      return `Read-only profile ${parentProfile.id} cannot create writable worktrees`;
    }
    if (
      agentProfile &&
      (agentProfile.grants.github ||
        agentProfile.grants.kube === 'admin' ||
        agentProfile.grants.ssh ||
        agentProfile.grants.talos ||
        agentProfile.grants.vault)
    ) {
      return `Read-only profile ${parentProfile.id} cannot delegate to privileged agent ${agentProfile.id}`;
    }
  }
  return null;
}
