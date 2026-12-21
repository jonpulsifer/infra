import type { ModelThinkingLevel as ThinkingLevel } from '@earendil-works/pi-ai';
import type { AgentSprite } from '@repo/agent-sprites/recipe';
import type { AgentDefinition, AgentWorkspace } from './agents.ts';
import { ConfigError } from './config.ts';
import {
  type EngineAccessPolicy,
  EngineRoleSchema,
  type GithubPolicy,
  isGithubPolicyWithin,
  type SiteAccessPolicy,
  SiteRoleSchema,
} from './github-policy.ts';
import { RECALL_TOOLS } from './recall.ts';
import { SITE_TOOL_SET } from './site-tools.ts';
import { chatAddress, teamAddress } from './team-chat.ts';
import { WAKE_TOOL } from './wakes.ts';

export type Mode = 'interactive' | 'automation' | 'job';
export const LANES = ['interactive', 'automation'] as const;
export type Lane = (typeof LANES)[number];
export type BaseTool = 'read' | 'write' | 'edit' | 'bash';
export type SubagentAccess = false | 'readonly' | 'full';
export const SUBAGENT_RUN_TOOL = 'subagent_run';
export const SUBAGENT_SPAWN_TOOL = 'subagent_spawn';
export const SUBAGENT_MESSAGE_TOOL = 'subagent_message';
export const SUBAGENT_WAIT_TOOL = 'subagent_wait';
export const SUBAGENT_MANAGE_TOOL = 'subagent_manage';
export const SUBAGENT_TOOLS: readonly string[] = [
  SUBAGENT_RUN_TOOL,
  SUBAGENT_SPAWN_TOOL,
  SUBAGENT_MESSAGE_TOOL,
  SUBAGENT_WAIT_TOOL,
  SUBAGENT_MANAGE_TOOL,
];
export const WORKTREE_TOOL = 'worktree';
export const HANDOFF_TOOL = 'handoff';
export const REPORT_HANDOFF_TOOL = 'report_handoff';
export const NETWORKS = ['mate-sandbox', 'mate-sandbox-reader'] as const;
export type Network = (typeof NETWORKS)[number];

export const DREAMER_PROFILE = 'dreamer';
export const AUTOMATION_CONCURRENCY = 1;
export const PROFILE_LABEL = 'lolwtf.ca/profile';
export const BASE_TOOLS: readonly BaseTool[] = [
  'read',
  'write',
  'edit',
  'bash',
];

const ID = /^[a-z][a-z0-9-]{0,30}$/;
export const MCP_PATTERN = /^[a-z][a-z0-9]*_(\*|[A-Za-z0-9_-]+)$/;
const TEAM_TAG =
  /^\+team:([a-z][a-z0-9-]{0,30})(?=$|[\s,:;.!?\u2013\u2014])[,:;.!?\u2013\u2014]?\s*/i;
const TAG =
  /^\+([a-z][a-z0-9-]{0,30})(?=$|[^a-z0-9-])[,:;.!?\u2013\u2014]?\s*/i;

export interface Grants {
  readonly kube: 'admin' | 'reader' | null;
  readonly github: boolean;
  readonly ssh: boolean;
  readonly talos: boolean;
  readonly kthxSites: boolean;
  readonly switchboard: boolean;
  readonly vault: boolean;
}

export interface Configured {
  readonly github: boolean;
  readonly vault: boolean;
  readonly kube: Readonly<Record<NonNullable<Grants['kube']>, boolean>>;
}

export function effectiveGrants(
  grants: Grants,
  configured: Configured,
): Grants {
  return {
    ...grants,
    github: grants.github && configured.github,
    vault: grants.vault && configured.vault,
    kube: grants.kube && configured.kube[grants.kube] ? grants.kube : null,
  };
}

export interface Budget {
  readonly turnMinutes: number | null;
  readonly turnsPerThread: number | null;
  readonly turnsPerDay: number | null;
}

export interface PreambleOptions {
  readonly workspace: string;
  readonly checkoutRef: string;
  readonly effectiveGrants?: Grants;
  readonly hasWorkspace?: boolean;
}

export function profileIdentities(
  ids: readonly string[],
  profiles?: ReadonlyMap<string, Profile>,
) {
  return {
    profileNames: Object.fromEntries(
      ids.map((id) => [id, profiles?.get(id)?.displayName ?? id]),
    ),
    profileSprites: Object.fromEntries(
      ids.map((id) => [id, profiles?.get(id)?.sprite]),
    ),
  };
}

export interface Profile {
  readonly sprite?: AgentSprite;
  readonly id: string;
  readonly personalChat?: true;
  readonly team?: {
    readonly id: string;
    readonly description: string;
    readonly coordinator: string;
    readonly coordinatorName: string;
  };
  readonly installationAuthority?: boolean;
  readonly authorizationId?: string;
  readonly description?: string | undefined;
  readonly displayName?: string | undefined;
  readonly webNarration?: boolean | undefined;
  readonly sitePalette?: boolean | undefined;
  readonly persona?: string;
  readonly prompt?: string;
  readonly delegationFlow?: string | undefined;
  readonly delegationLimits?: readonly Pick<
    Profile,
    'githubPolicy' | 'siteAccess' | 'enginePolicy'
  >[];
  readonly teammates?: readonly string[];
  readonly disabledSubagentRoles?: AgentDefinition['disabledSubagentRoles'];
  readonly specialists?: AgentDefinition['specialists'];
  readonly subagentDefaults?: AgentDefinition['subagentDefaults'];
  readonly defaultModel?: string | undefined;
  readonly skills?: readonly string[] | null;
  readonly siteTools?: boolean;
  readonly radio?: boolean;
  readonly privateSiteTools?: readonly string[];
  readonly privateMcp?: readonly string[];
  readonly workspace?: AgentWorkspace;
  readonly githubPolicy?: GithubPolicy;
  readonly githubPolicyIsDefault?: boolean;
  readonly personalCheckout?: {
    readonly repo: string;
    readonly contribute: boolean;
    readonly actionsWrite: boolean;
    readonly workerPolicy?: GithubPolicy;
  };
  readonly siteAccess?: SiteAccessPolicy;
  readonly enginePolicy?: EngineAccessPolicy;
  readonly mode: Mode;
  readonly preamble: (channel: string, options: PreambleOptions) => string;
  readonly communication?: AgentDefinition['communication'];
  readonly overrides: (grants: Grants, githubLogin?: string | null) => string;
  readonly model: {
    readonly spec: string;
    readonly thinking: ThinkingLevel;
  } | null;
  readonly tools: {
    readonly base: readonly BaseTool[];
    readonly mcp: readonly string[];
    readonly wake: boolean;
    readonly recall: boolean;
    readonly subagents?: SubagentAccess;
    readonly handoff?: boolean;
    readonly worktree?: boolean;
  };
  readonly grants: Grants;
  readonly sandbox: {
    readonly network: Network;
    readonly spares: boolean;
    readonly pool?: string | null;
  };
  readonly budget: Budget;
}

export function jobProfile(profile: Profile): Profile {
  const checkout = profile.personalCheckout;
  return {
    ...profile,
    personalChat: undefined,
    mode: 'job',
    ...(checkout
      ? {
          githubPolicy: checkout.workerPolicy ?? profile.githubPolicy,
          personalCheckout: { ...checkout, actionsWrite: false },
        }
      : {}),
  };
}

export function runProfile(profile: Profile, automationId?: string): Profile {
  return automationId ? jobProfile(profile) : profile;
}

export function authorizationId(profile: Profile): string {
  return profile.authorizationId ?? profile.id;
}

export function personalChatSlot(
  profiles: ReadonlyMap<string, Profile>,
): Profile | undefined {
  return [...profiles.values()].find((profile) => profile.personalChat);
}

export const CHAT_ONLY: Profile = {
  id: 'personal.chat',
  mode: 'interactive',
  preamble: deploymentPreamble,
  overrides: () => '',
  model: null,
  skills: [],
  tools: { base: [], mcp: [], wake: false, recall: false },
  grants: {
    kube: null,
    github: false,
    ssh: false,
    talos: false,
    kthxSites: false,
    switchboard: false,
    vault: false,
  },
  sandbox: { network: 'mate-sandbox-reader', spares: false },
  budget: { turnMinutes: null, turnsPerThread: null, turnsPerDay: null },
};
const personalProfiles = new WeakMap<Profile, WeakMap<Profile, Profile>>();

export function composePersonalChat(slot: Profile, ceiling: Profile): Profile {
  let variants = personalProfiles.get(slot);
  if (!variants) {
    variants = new WeakMap();
    personalProfiles.set(slot, variants);
  }
  const existing = variants.get(ceiling);
  if (existing) return existing;
  const profile: Profile = {
    ...ceiling,
    id: slot.id,
    authorizationId: ceiling.id,
    personalChat: true,
    description: slot.description,
    displayName: slot.displayName,
    sprite: slot.sprite,
    preamble: deploymentPreamble,
    overrides: ceiling.personalChat ? ceiling.overrides : () => '',
    persona: undefined,
    prompt: undefined,
    model: null,
    defaultModel: undefined,
    communication: undefined,
    webNarration: undefined,
    sitePalette: undefined,
    delegationFlow: undefined,
    teammates: undefined,
    specialists: undefined,
    subagentDefaults: undefined,
  };
  variants.set(ceiling, profile);
  return profile;
}

export function deploymentPreamble(
  channel: string,
  {
    workspace,
    checkoutRef,
    effectiveGrants,
    hasWorkspace = true,
  }: PreambleOptions,
): string {
  return [
    `You are answering in a ${channel} thread.`,
    hasWorkspace && worker(workspace, checkoutRef),
    hasWorkspace &&
      'A restart can interrupt a running command with unknown outcome; inspect its effects before retrying.',
    hasWorkspace &&
      effectiveGrants?.kube === 'reader' &&
      'The Kubernetes reader may inspect both contexts, but not read Secrets, exec, or port-forward.',
    hasWorkspace &&
      effectiveGrants?.kube &&
      'Use the Grafana query runbook at docs/runbooks/query-grafana-as-mate.md for retained metrics and logs.',
    hasWorkspace &&
      effectiveGrants?.talos &&
      'Talos credentials are read-only under the offsite and folly contexts.',
    hasWorkspace &&
      'Use the repository’s configured validation tasks. Nix builds run in CI.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function worker(workspace: string, checkoutRef: string): string {
  return `The deployment is checked out at ${workspace} at \`${checkoutRef}\`. The first workspace operation may take a minute to assign the worker. Answer directly when no tools are needed. Worker files are temporary; background processes and turn credentials expire at turn end.`;
}

export function githubProjectGuidance(
  grants: Grants,
  githubLogin: string | null = null,
): string {
  const actor = githubLogin ?? 'the configured GitHub App';
  return [
    'Durable infrastructure changes go through Git. Never author live state with kubectl apply or run tofu apply against remote state.',
    grants.github &&
      `Project authorization: You may merge PRs you opened as ${actor} after required checks pass and no review blocks them. You may comment \`atlantis apply\` on a PR you opened only after reading its plan. A task restriction against merging or applying takes precedence.`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function laneOf(profile: Profile): Lane {
  return profile.mode === 'interactive' ? 'interactive' : 'automation';
}

export function lists(profile: Profile, name: string): boolean {
  if (name === WAKE_TOOL) return profile.tools.wake;
  if (RECALL_TOOLS.includes(name)) return profile.tools.recall;
  if (SUBAGENT_TOOLS.includes(name)) return Boolean(profile.tools.subagents);
  if (name === WORKTREE_TOOL) {
    return (
      Boolean(profile.tools.worktree) && profile.tools.subagents === 'full'
    );
  }
  if (name === HANDOFF_TOOL) return Boolean(profile.tools.handoff);
  if (SITE_TOOL_SET.has(name))
    return profile.grants.kthxSites && profile.siteTools !== false;
  if ((BASE_TOOLS as readonly string[]).includes(name)) {
    return (profile.tools.base as readonly string[]).includes(name);
  }
  return profile.tools.mcp.some((pattern) =>
    pattern.endsWith('*')
      ? name.startsWith(pattern.slice(0, -1))
      : name === pattern,
  );
}

export function turnTimeoutMs(profile: Profile, processMs: number): number {
  return profile.budget.turnMinutes === null
    ? processMs
    : profile.budget.turnMinutes * 60_000;
}

export function sameGrants(a: Grants, b: Grants): boolean {
  return (
    a.kube === b.kube &&
    a.github === b.github &&
    a.ssh === b.ssh &&
    a.talos === b.talos &&
    a.kthxSites === b.kthxSites &&
    a.switchboard === b.switchboard &&
    a.vault === b.vault
  );
}

const KUBE_REACH: Readonly<Record<string, number>> = { admin: 2, reader: 1 };

export function grantsWithin(inner: Grants, outer: Grants): boolean {
  const reach = (kube: Grants['kube']) => (kube ? (KUBE_REACH[kube] ?? 0) : 0);
  const flags = [
    'github',
    'ssh',
    'talos',
    'kthxSites',
    'switchboard',
    'vault',
  ] as const;
  return (
    reach(inner.kube) <= reach(outer.kube) &&
    flags.every((flag) => !inner[flag] || outer[flag])
  );
}

function allowsSubset(
  parent?: readonly string[] | null,
  child?: readonly string[] | null,
): boolean {
  return (
    parent == null || (child?.every((item) => parent.includes(item)) ?? false)
  );
}

export function profileWithin(profile: Profile, ceiling: Profile): boolean {
  if (profile.installationAuthority && !ceiling.installationAuthority)
    return false;
  if (!grantsWithin(profile.grants, ceiling.grants)) return false;
  if (profile === ceiling) return true;
  if (
    profile.grants.github &&
    ceiling.githubPolicy &&
    (!profile.githubPolicy ||
      !isGithubPolicyWithin(profile.githubPolicy, ceiling.githubPolicy))
  )
    return false;
  if (
    profile.grants.kthxSites &&
    ceiling.siteAccess &&
    (!allowsSubset(
      ceiling.siteAccess.allowedSites,
      profile.siteAccess?.allowedSites,
    ) ||
      SiteRoleSchema.options.indexOf(profile.siteAccess?.maxRole ?? 'admin') >
        SiteRoleSchema.options.indexOf(ceiling.siteAccess.maxRole ?? 'admin'))
  )
    return false;
  const parent = ceiling.enginePolicy ?? {
    role: 'viewer',
  };
  if (
    profile.tools.mcp.some((name) => name.startsWith('kthx_')) ||
    profile.privateMcp?.some((name) => name.startsWith('kthx_'))
  ) {
    const child = profile.enginePolicy ?? {
      role: 'viewer',
    };
    if (
      EngineRoleSchema.options.indexOf(child.role) >
        EngineRoleSchema.options.indexOf(parent.role) ||
      !allowsSubset(parent.allowedApps, child.allowedApps) ||
      !allowsSubset(parent.allowedCommands, child.allowedCommands)
    )
      return false;
  }
  return true;
}

export function withinCeiling(
  ceiling: Profile,
  profiles: ReadonlyMap<string, Profile>,
): Profile[] {
  return [...profiles.values()].filter(
    (profile) =>
      profile.mode === 'interactive' && profileWithin(profile, ceiling),
  );
}

export function sweepable(
  profiles: ReadonlyMap<string, Profile>,
  defaultId = personalChatSlot(profiles)?.id ?? '',
): string[] {
  const base = profiles.get(defaultId);
  return [...profiles.values()]
    .filter(
      (profile) =>
        !profile.personalChat &&
        base &&
        sameGrants(profile.grants, base.grants),
    )
    .map((profile) => profile.id);
}

export function profileTag(text: string): { id: string; text: string } | null {
  const normal = text.normalize('NFKC');
  if (/^\+team:(?:[^\s]|$)/i.test(normal)) {
    const team = TEAM_TAG.exec(normal);
    return {
      id: team ? teamAddress(team[1]!.toLowerCase()) : 'team_',
      text: team ? normal.slice(team[0].length).trim() : normal,
    };
  }
  const match = TAG.exec(normal);
  if (!match) return null;
  return {
    id: (match[1] as string).toLowerCase(),
    text: normal.slice(match[0].length).trim(),
  };
}

export function strayTag(text: string, ids: Iterable<string>): string | null {
  const normal = text.normalize('NFKC');
  for (const id of ids) {
    const tag = new RegExp(
      `(^|[^a-z0-9+])\\+${chatAddress(id)}(?=$|[^a-z0-9-])`,
      'i',
    );
    if (tag.test(normal)) return id;
  }
  return null;
}

function samePod(a: Profile, b: Profile): boolean {
  return (
    a.sandbox.network === b.sandbox.network &&
    (a.grants.kube === null) === (b.grants.kube === null) &&
    a.grants.github === b.grants.github &&
    a.grants.kthxSites === b.grants.kthxSites &&
    a.grants.switchboard === b.grants.switchboard &&
    a.grants.vault === b.grants.vault
  );
}

export function validateProfiles(
  profiles: ReadonlyMap<string, Profile>,
  limits: { readonly turnTimeoutMs: number },
  defaultId = personalChatSlot(profiles)?.id ?? '',
  readOnlyPrefixes: readonly string[] = [],
): void {
  const fail = (id: string, why: string): never => {
    throw new ConfigError(`profile ${id}: ${why}`);
  };
  const base = profiles.get(defaultId);
  if (!base)
    throw new ConfigError(
      `no profile ${defaultId}, which is bound as the default agent`,
    );
  if (base.mode !== 'interactive')
    fail(base.id, 'the default profile must be interactive');
  for (const [key, profile] of profiles) {
    const { id, mode, tools, grants, sandbox, budget } = profile;
    if (key !== id || !ID.test(id))
      fail(key, 'its id must be its key and a label value');
    if (!(NETWORKS as readonly string[]).includes(sandbox.network))
      fail(id, `network must be one of ${NETWORKS.join(', ')}`);
    if (
      new Set(tools.base).size !== tools.base.length ||
      tools.base.some((tool) => !BASE_TOOLS.includes(tool))
    ) {
      fail(
        id,
        `base tools must be distinct names from ${BASE_TOOLS.join(', ')}`,
      );
    }
    for (const pattern of tools.mcp) {
      if (!MCP_PATTERN.test(pattern))
        fail(
          id,
          `MCP pattern ${pattern} must be <server>_* or <server>_<tool>`,
        );
    }
    const { turnMinutes, turnsPerThread, turnsPerDay } = budget;
    if (
      turnMinutes !== null &&
      (!Number.isInteger(turnMinutes) ||
        turnMinutes < 1 ||
        turnMinutes * 60_000 > limits.turnTimeoutMs)
    ) {
      fail(
        id,
        `turnMinutes must be a whole number from 1 to MATE_TURN_MINUTES, ${limits.turnTimeoutMs / 60_000}`,
      );
    }
    if (
      turnsPerThread !== null &&
      (!Number.isInteger(turnsPerThread) || turnsPerThread < 1)
    ) {
      fail(id, 'turnsPerThread must be a whole number of at least 1');
    }
    if (mode === 'interactive' && turnsPerDay !== null) {
      fail(
        id,
        'an interactive profile shares MATE_MAX_TURNS_PER_DAY, so turnsPerDay must be null',
      );
    }
    if (
      mode !== 'interactive' &&
      !(Number.isInteger(turnsPerDay) && (turnsPerDay as number) >= 1)
    ) {
      fail(id, 'an automation or job profile needs a turnsPerDay of its own');
    }
    if (grants.kube === 'reader' && sandbox.network !== 'mate-sandbox-reader') {
      fail(
        id,
        'the reader identity runs only on the mate-sandbox-reader network',
      );
    }
    if (sandbox.network === 'mate-sandbox-reader') {
      if (
        grants.kube === 'admin' ||
        grants.github ||
        grants.ssh ||
        grants.talos ||
        (tools.base.length > 0 && grants.kthxSites) ||
        grants.switchboard ||
        grants.vault
      ) {
        fail(
          id,
          'the mate-sandbox-reader network holds no grant but the reader identity',
        );
      }
      if (
        tools.mcp.some(
          (pattern) =>
            !readOnlyPrefixes.some((prefix) => pattern.startsWith(prefix)),
        )
      ) {
        fail(
          id,
          'the mate-sandbox-reader network lists only configured read-only MCP tools',
        );
      }
    }
    if (sandbox.spares && !samePod(profile, base)) {
      fail(
        id,
        `spares are minted for ${defaultId}, so only a profile with its pod adopts one`,
      );
    }
  }
}
