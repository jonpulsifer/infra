import { isDeepStrictEqual } from 'node:util';
import { REALTIME_MODELS } from '@repo/mate-voice-speech';
import { z } from 'zod';
import {
  type AgentCatalogue,
  type AgentDefinition,
  AgentDefinitionSchema,
  type AgentRegistry,
  agentEntry,
  checkBlockPins,
  isScopedCeiling,
  linksRevision,
  scopedCapabilities,
  scopedSites,
  scopedVoice,
} from './agents.ts';
import type { ChannelName } from './channel.ts';
import {
  type ChatgptAccount,
  ChatgptActionError,
  type ChatgptSnapshot,
  PAUSE_DEFAULT_MINUTES,
  PAUSE_MAX_MINUTES,
} from './chatgpt.ts';
import type { Clock } from './clock.ts';
import { systemClock } from './clock.ts';
import type { Config } from './config.ts';
import type { DiscoveredRepo } from './github-app.ts';
import {
  isPermissionsWithin,
  normalizeRepoName,
  permissionsForEntry,
} from './github-policy.ts';
import { agentEmail } from './identity.ts';
import type { TokenSource } from './lease.ts';
import {
  cleanPrincipalOverrides,
  cleanProfileOverrides,
  type PrincipalLimitOverride,
  type ProfileLimitOverride,
  resolvePrincipalLimits,
} from './limits.ts';
import { CHATGPT_PROVIDER } from './model.ts';
import { grantKey, isAdmin, type People, type PersonEntry } from './people.ts';
import {
  checkoutName,
  contributes,
  type PersonalGithubChange,
  type PersonalGithubView,
  personalGithubEligible,
  personalGithubView,
} from './personal-github.ts';
import type { createPlayground, PlaygroundInput } from './playground.ts';
import type { PromptSection } from './profile.ts';
import { lists, type Mode, type Profile } from './profiles.ts';
import { DEFAULT_GUARDRAILS } from './prompt-defaults.ts';
import type { ProviderHealth } from './provider-health.ts';
import { RADIO_PROFILE, RADIO_TOOL } from './radio.ts';
import type { RexRows } from './rex-hosts.ts';
import {
  DEFAULT_SHAPE,
  runtimesFor,
  type SandboxShape,
} from './sandbox-shape.ts';
import type {
  AgentVersions,
  EditableSettings,
  GuardrailsChange,
  GuardrailsState,
  RuntimeSettings,
} from './settings.ts';
import type { CallerIdentity, KthxSitesClient } from './site-tools.ts';
import type { SnapshotStats } from './snapshot-store.ts';
import { SUBAGENT_ROLES } from './subagent-roles.ts';
import type { ThreadStore } from './thread-store.ts';
import { utcDay } from './threads.ts';
import type { TurnMeterSummary } from './turn-meter.ts';
import { DEFAULT_VOICE_PERSONA } from './voice-lane.ts';
import type { VoiceTuning } from './voice-tuning.ts';

export class AdminError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 429 | 503,
    message: string,
  ) {
    super(message);
  }
}

export interface PrincipalLimitOverview {
  readonly id: string;
  readonly name: string;
  readonly logins: readonly string[];
  readonly profile: string;
  readonly agentGrants: string[];
  readonly registryProfile: string;
  readonly profileOverride: string | null;
  readonly admin: boolean;
  readonly superAdmin: boolean;
  readonly owner?: boolean;
  readonly defaultSuperAdmin: boolean;
  readonly unlimited: boolean;
  readonly defaultDailyTurns: number;
  readonly dailyTurns: number | null;
  readonly turnsPerThread: number | null;
  readonly turnsToday: number;
  readonly override: PrincipalLimitOverride | null;
}

export interface ProfileLimitOverview {
  readonly personalChat?: true;
  readonly displayName?: string | undefined;
  readonly id: string;
  readonly mode: Mode;
  readonly defaultTurnsPerThread: number | null;
  readonly defaultTurnsPerDay: number | null;
  readonly turnsPerThread: number | null;
  readonly turnsPerDay: number | null;
  readonly override: ProfileLimitOverride | null;
}

interface ModelControl {
  readonly selected: string | null;
  readonly choices: readonly string[];
  readonly effective: readonly string[];
}

export interface SandboxPoolOverview {
  readonly name: string;
  readonly primary: boolean;
  readonly spares: number;
  readonly egressBandwidth: string | null;
  readonly mirror: string | null;
  readonly runtimes: readonly string[];
}

export interface AdminOverview {
  readonly modelControls?: {
    readonly fallback?: ModelControl;
    readonly titles: ModelControl;
    readonly voice: ModelControl;
    readonly realtime: ModelControl | null;
  };
  readonly providers: {
    readonly opencodeGo: {
      configured: false;
      readable: false;
      models: never[];
    };
    readonly health?: ReturnType<ProviderHealth['snapshot']>;
    readonly codex: ChatgptSnapshot;
  };
  readonly settings: {
    readonly voiceTranscripts: boolean;
    readonly discordVoiceName: string;
    readonly voiceToolsDisabled: boolean;
    readonly voiceSharedToolsDisabled: boolean;
    readonly voiceMcpDisabled: boolean;
    readonly voicePrivateLookupsDisabled: boolean;
    readonly voiceDelegationDisabled: boolean;
    readonly voiceConfirmTasks: boolean;
    readonly voiceTuning: VoiceTuning;
    readonly voicePrompt: string;
    readonly defaultVoicePrompt: string;
    readonly spaces: string[];
    readonly dreamMemory: string;
    readonly maxTurnsPerThread: number | null;
    readonly apertureBudget?: EditableSettings['apertureBudget'];
    readonly apertureSpend?: {
      day: string;
      billedUsd: number;
      estimatedUsd: number;
      heldUsd: number;
    } | null;
    readonly maxTurnsPerDay: number | null;
    readonly defaultMaxTurnsPerThread: number;
    readonly defaultMaxTurnsPerDay: number;
    readonly sandboxShape: SandboxShape;
    readonly defaultSandboxShape: SandboxShape;
    readonly sandboxPool: string | null;
    readonly turnCap: number | null;
    readonly sandboxCap: number | null;
  };
  readonly limits: {
    readonly principals: readonly PrincipalLimitOverview[];
    readonly teams?: readonly { id: string; displayName: string }[];
    readonly profiles: readonly ProfileLimitOverview[];
  };
  readonly sandboxes: {
    readonly runtimes: readonly string[];
    readonly mirror: string | null;
    readonly spares: number;
    readonly pools?: readonly SandboxPoolOverview[];
    readonly meter: TurnMeterSummary | null;
    readonly snapshots: {
      readonly storageClass: string | null;
      readonly homeSize: string;
      readonly workspaceSize: string;
      readonly s3Configured: boolean;
      readonly s3Bucket: string | null;
      readonly maxSuspendMinutes: number;
      readonly retentionDays: number;
      readonly maxSnapshotsPerThread: number;
      readonly count: number;
      readonly totalBytes: number;
    };
  };
  readonly channels: {
    readonly web: {
      readonly enabled: true;
      readonly peopleCount: number;
      readonly voiceEnabled: boolean;
    };
    readonly discord: {
      readonly configured: boolean;
      readonly allowedChannels: number;
      readonly voiceBridgeConnected: boolean;
      readonly inCall: boolean;
    };
    readonly slack: {
      readonly configured: boolean;
      readonly connected: boolean;
      readonly allowedChannels: number;
    };
  };
  readonly system: {
    readonly storeUp: boolean;
    readonly githubConfigured: boolean;
    readonly mcpServers: readonly string[];
    readonly turnMinutes: number;
    readonly voiceModel: string;
  };
}

export const ScopedAgentSettingsSchema = AgentDefinitionSchema.pick({
  description: true,
  displayName: true,
  defaultModel: true,
  delegationFlow: true,
  disabledSubagentRoles: true,
  specialists: true,
  subagentDefaults: true,
  prompt: true,
  communication: true,
  teammates: true,
  sandboxPool: true,
  persona: true,
  webNarration: true,
  sitePalette: true,
})
  .partial()
  .extend({
    tools: z
      .array(z.enum(['read', ...scopedVoice, ...scopedSites, RADIO_TOOL]))
      .max(9)
      .refine((names) => new Set(names).size === names.length)
      .optional()
      .describe(
        'Replace exact tools. Private integrations run only in private owner chats, never on schedules.',
      ),
    readonlySubagents: z.boolean().optional(),
    sourceSite: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{0,62}$/)
      .nullable()
      .optional(),
    turnMinutes: z.number().int().positive().nullable().optional(),
    turnsPerThread: z.number().int().positive().nullable().optional(),
  });
export type ScopedAgentSettings = z.infer<typeof ScopedAgentSettingsSchema>;

export interface AgentRemoval {
  readonly owner: string;
  readonly sites: readonly string[];
  readonly blockers: readonly string[];
  readonly recipients: readonly { login: string; label: string }[];
}

export function managesConnectors(admin: AdminControl, person: PersonEntry) {
  return (
    !!person.ownerLogin &&
    admin.canManageAgents?.(person) === true &&
    admin.isSuperAdmin?.(person) === true
  );
}

type GuardrailsView = GuardrailsState & { defaultText: string };

type AgentChange = {
  linksRevision?: string;
  person: PersonEntry;
  expected?: number;
  draft?: boolean;
  label?: string;
  createOnly?: boolean;
};

type Playground = ReturnType<typeof createPlayground>;
export interface AdminControl {
  playgroundOptions?(person: PersonEntry): Playground['options'] | undefined;
  runPlayground?(
    person: PersonEntry,
    id: string,
    input: PlaygroundInput,
    signal: AbortSignal,
  ): ReturnType<Playground['run']>;
  isAdmin(person: PersonEntry): boolean;
  isSuperAdmin?(person: PersonEntry): boolean;
  overview(): Promise<AdminOverview>;
  guardrails?(person: PersonEntry): Promise<GuardrailsView>;
  changeGuardrails?(
    person: PersonEntry,
    change: GuardrailsChange,
  ): Promise<GuardrailsView>;
  canManageAgents?(person: PersonEntry): boolean;
  agents?(): AgentCatalogue;
  personalChatSiteIdentity?(): string | undefined;
  previewAgent?(
    id: string,
    definition: AgentDefinition,
    channel: ChannelName,
    person: PersonEntry,
    owner: boolean,
    mockRequester?: string | null,
  ): PromptSection[] | Promise<PromptSection[]>;
  agentVersions?(
    id: string,
    person: PersonEntry,
  ): Promise<AgentVersions & { live: AgentDefinition }>;
  saveAgent?(
    id: string,
    definition: AgentDefinition,
    owner?: boolean,
    change?: AgentChange,
  ): Promise<AgentCatalogue>;
  crewOperator?(): string;
  isScopedAgent?(id: string): boolean;
  scopedOptions?(person: PersonEntry): {
    tools: string[];
    sandboxPools: readonly string[];
    readonlySubagents: boolean;
    maxTurnMinutes: number;
    maxTurnsPerThread: number | null;
  };
  scopedSettings?(id: string): ScopedAgentSettings;
  saveScopedAgent?(
    person: PersonEntry,
    id: string,
    input: ScopedAgentSettings,
  ): Promise<AgentCatalogue>;
  inspectAgentRemoval?(id: string, person: PersonEntry): Promise<AgentRemoval>;
  reassignAgentSite?(
    id: string,
    person: PersonEntry,
    site: string,
    recipient: string,
  ): Promise<AgentRemoval>;
  deleteAgent?(id: string, person: PersonEntry): Promise<AgentCatalogue>;
  personalGithub?(person: PersonEntry): PersonalGithubView | undefined;
  savePersonalGithub?(
    person: PersonEntry,
    change: PersonalGithubChange,
  ): Promise<PersonalGithubView>;
  githubRepositories?(options?: { readonly refresh?: boolean }): Promise<{
    readonly repositories: readonly DiscoveredRepo[];
    readonly fallback?: boolean;
    readonly ceiling: readonly string[];
    readonly configured: boolean;
  }>;
  startCodexLogin(): Promise<ChatgptSnapshot>;
  cancelCodexLogin(): Promise<ChatgptSnapshot>;
  logoutCodex(): Promise<ChatgptSnapshot>;
  testCodex(): Promise<ChatgptSnapshot>;
  pauseRouting(minutes: number): Promise<ChatgptSnapshot>;
  resumeRouting(): Promise<ChatgptSnapshot>;
  rexHosts?(): RexRows | null;
  saveRexHosts?(rows: RexRows): Promise<void>;
  updateSettings(
    patch: EditableSettings,
    actor?: PersonEntry,
  ): Promise<AdminOverview>;
}

export function disabledCodexSnapshot(model: string): ChatgptSnapshot {
  return {
    enabled: false,
    usesPrimary: false,
    model,
    signIn: { state: 'none' },
    route: null,
    pendingLogin: null,
    proof: null,
    lastError: null,
  };
}

export interface AdminControlDeps {
  readonly radio?: boolean;
  readonly playground?: Playground | undefined;
  readonly config: Config;
  readonly people: People;
  apertureStatus?(): Promise<{
    day: string;
    billedUsd: number;
    estimatedUsd: number;
    heldUsd: number;
  }>;
  readonly settings: RuntimeSettings;
  readonly agents?: AgentRegistry;
  readonly chatProfiles?: ReadonlyMap<string, Profile>;
  readonly promptSections?: (
    profile: Profile,
    channel: ChannelName,
    requester: string | null,
    person: PersonEntry,
  ) => PromptSection[] | Promise<PromptSection[]>;
  readonly agentRemoval?: {
    readonly sites: Pick<
      KthxSitesClient,
      'listSites' | 'revokeToken' | 'setOwner'
    > | null;
    readonly busy: (id: string) => boolean;
    readonly scheduled: (id: string) => Promise<boolean>;
    readonly pause: <T>(id: string, action: () => Promise<T>) => Promise<T>;
  };
  readonly rows?: Pick<ThreadStore, 'personTurns'>;
  readonly clock?: Clock;
  readonly providerHealth?: ProviderHealth | undefined;
  readonly chatgpt: ChatgptAccount | null;
  readonly modelChoices?: {
    readonly fallbackChoices?: readonly string[];
    readonly titleChoices: readonly string[];
    readonly titleModelOrder: (selected: string | null) => readonly string[];
    readonly voiceChoices: readonly string[];
  };
  readonly storeUp: () => boolean;
  readonly slackConnected: () => boolean;
  readonly githubConfigured: boolean;
  readonly githubApp?: TokenSource | null;
  readonly voiceStatus: () => {
    readonly bridgeConnected: boolean;
    readonly inCall: boolean;
    readonly transcripts: boolean;
  };
  readonly setVoiceTranscripts: (enabled: boolean) => void;
  readonly meterSummary?: () => Promise<TurnMeterSummary | null>;
  readonly snapshotStats?: () => Promise<SnapshotStats>;
  readonly sandboxPools?: () => readonly SandboxPoolOverview[];
}

function wrapCodexError(error: unknown): never {
  if (error instanceof AdminError) throw error;
  if (error instanceof ChatgptActionError) {
    throw new AdminError(error.status, error.message);
  }
  throw error;
}

export function createAdminControl(deps: AdminControlDeps): AdminControl {
  const requireCodex = (): ChatgptAccount => {
    if (!deps.chatgpt) {
      throw new AdminError(
        400,
        'OpenAI Codex is not active on this Crew instance.',
      );
    }
    return deps.chatgpt;
  };

  const clock = deps.clock ?? systemClock;
  const registered = (person: PersonEntry) =>
    deps.people.get(person.id) === person &&
    person.logins.length > 0 &&
    person.logins.every((login) => deps.people.signedIn(login) === person);
  const registry = deps.agents;
  const agentProfiles = registry?.profiles ?? new Map();
  const targets = () =>
    [...(deps.chatProfiles ?? agentProfiles).values()].filter(
      (p) => p.mode === 'interactive' && !p.personalChat,
    );
  let agentWrites = Promise.resolve<unknown>(undefined);
  const access = (person: PersonEntry) => {
    if (!registered(person))
      return { admin: false, superAdmin: false, canManageAgents: false };
    const registryAdmin = isAdmin(person);
    const { superAdmin } = resolvePrincipalLimits(person, deps.settings.get());
    return {
      admin: registryAdmin || superAdmin,
      superAdmin,
      canManageAgents:
        !!registry &&
        (superAdmin ||
          (registryAdmin && person.profile === registry.defaultAgent())),
    };
  };
  const canManageAgents = (person: PersonEntry) =>
    access(person).canManageAgents;

  const personalGithub = (person: PersonEntry) => {
    const saved = deps.settings.get().personalGithub;
    if (
      !saved ||
      !person.ownerLogin ||
      !access(person).superAdmin ||
      !deps.githubConfigured ||
      !deps.storeUp() ||
      person.id !== saved.owner ||
      person.profile !== saved.agent ||
      !personalGithubEligible(agentProfiles.get(person.profile)) ||
      saved.checkout !== checkoutName(deps.config)
    )
      return;
    return personalGithubView(saved, deps.config);
  };

  const activePlayground = new Set<string>();
  const recentPlayground = new Map<string, number[]>();
  const allowPlayground = (person: PersonEntry) => {
    const grants = access(person);
    return grants.superAdmin && grants.canManageAgents;
  };
  const rosterForWrite = () => {
    const roster = deps.settings.get().agentRoster;
    if (!roster || !deps.storeUp()) {
      throw new AdminError(503, 'Crew’s agent roster is unavailable.');
    }
    return roster;
  };
  const conflict = () =>
    new AdminError(
      409,
      'The roster or version history changed. Reload before editing again.',
    );
  const capabilities = scopedCapabilities();
  const scopedOptions = (person: PersonEntry) => {
    if (
      registry?.defaultAgent() !== person.profile ||
      !person.ownerLogin ||
      !access(person).superAdmin ||
      !canManageAgents(person)
    )
      throw new AdminError(
        403,
        'This action requires owner access and Crew superadmin privileges.',
      );
    const operator = agentProfiles.get(person.profile)!;
    const available = registry.availableTools();
    const tools = [
      'read',
      ...scopedVoice,
      ...(deps.agentRemoval?.sites ? scopedSites : []),
    ].filter(
      (name) =>
        lists(operator, name) &&
        (!['site_write_files', 'site_create'].includes(name) ||
          (!operator.siteAccess?.allowedSites &&
            operator.siteAccess?.maxRole !== 'viewer')) &&
        (!scopedVoice.includes(name) || available.has(name)),
    );
    return {
      tools: deps.radio ? [...tools, RADIO_TOOL] : tools,
      sandboxPools: registry.sandboxPools.filter(
        (pool) => !operator.sandbox.pool || operator.sandbox.pool === pool,
      ),
      readonlySubagents: !!operator.tools.subagents,
      maxTurnMinutes: Math.floor(deps.config.sandbox.turnTimeoutMs / 60000),
      maxTurnsPerThread: deps.settings.get().maxTurnsPerThread,
    };
  };
  const isScopedAgent = (id: string) => {
    const roster = rosterForWrite();
    if (roster.defaultAgent === id || !Object.hasOwn(roster.entries, id))
      return false;
    const entry = roster.entries[id];
    if (
      !entry ||
      !isScopedCeiling(entry.capabilities) ||
      roster.retired.includes(id) ||
      id === 'custodian'
    )
      return false;
    const d = entry.definition;
    return (
      !d.setup &&
      !d.repositories.length &&
      !d.githubPolicy &&
      !d.enginePolicy &&
      !d.links &&
      (!d.sandboxPool || !!registry?.sandboxPools.includes(d.sandboxPool)) &&
      (d.tools?.includes('site_read_files')
        ? d.siteAccess?.allowedSites?.length === 1 &&
          /^[a-z0-9][a-z0-9-]{0,62}$/.test(
            d.siteAccess.allowedSites[0] ?? '',
          ) &&
          (!d.siteAccess.maxRole || d.siteAccess.maxRole === 'viewer')
        : !d.siteAccess) &&
      !!d.tools?.every(
        (name) =>
          (name === RADIO_TOOL && id === RADIO_PROFILE) ||
          ['read', 'subagent_*', ...scopedSites, ...scopedVoice].includes(name),
      ) &&
      isDeepStrictEqual(d.skills, [])
    );
  };
  const removal = deps.agentRemoval;
  const siteAdmin = (person: PersonEntry): CallerIdentity => {
    const login = person.logins[0];
    if (!login)
      throw new AdminError(
        403,
        'A linked login is required to verify site ownership.',
      );
    return { ownerLogin: login, role: 'admin', principalKind: 'human' };
  };

  const inspectAgentRemoval = async (
    id: string,
    person: PersonEntry,
  ): Promise<AgentRemoval> => {
    if (!canManageAgents(person))
      throw new AdminError(403, 'Qualified administrator required.');
    if (!deps.storeUp())
      throw new AdminError(503, 'Crew’s settings store is unavailable.');
    const agents = registry?.catalogue().agents ?? [];
    const agent = agents.find((entry) => entry.id === id);
    if (!agent) throw new AdminError(404, 'No such agent.');
    const owner = agent.identityEmail;
    const blockers: string[] = [];
    if (agent.requiredFor) blockers.push(`Required for ${agent.requiredFor}.`);
    if (deps.people.list().some((entry) => entry.profile === id))
      blockers.push('This agent is assigned to a person.');
    if (
      agents.some(
        (entry) => entry.id !== id && entry.identityEmail === owner,
      ) ||
      id.startsWith('automation-') ||
      deps.people.list().some((entry) => entry.logins.includes(owner))
    )
      blockers.push('This identity is shared or reserved.');
    if (blockers.length) return { owner, blockers, sites: [], recipients: [] };
    if (!removal?.sites?.revokeToken)
      throw new AdminError(
        503,
        'Crew cannot verify kthx site ownership or revoke site tokens.',
      );
    if (await removal.scheduled(id))
      blockers.push('Reassign automations that use this agent first.');
    if (removal.busy(id))
      blockers.push('Wait for this agent’s current turn to finish.');
    const sites: string[] = [];
    try {
      const caller = siteAdmin(person);
      let cursor: string | undefined;
      const seen = new Set<string>();
      do {
        const page = await removal.sites.listSites(caller, 'all', cursor);
        for (const site of page.items)
          if (site.owner === owner) sites.push(site.name);
        cursor = page.next ?? undefined;
        if (cursor && seen.has(cursor)) throw new Error('Repeated site cursor');
        if (cursor) seen.add(cursor);
      } while (cursor);
    } catch {
      throw new AdminError(503, 'Crew cannot verify kthx site ownership.');
    }
    const recipients = new Map<string, { login: string; label: string }>();
    for (const entry of deps.people.list()) {
      for (const login of entry.logins) {
        if (login !== owner)
          recipients.set(login, { login, label: entry.name });
      }
    }
    for (const entry of agents) {
      if (entry.identityEmail !== owner)
        recipients.set(entry.identityEmail, {
          login: entry.identityEmail,
          label: entry.id,
        });
    }
    return { owner, blockers, sites, recipients: [...recipients.values()] };
  };

  const overview = async (): Promise<AdminOverview> => {
    const current = deps.settings.get();
    const voice = deps.voiceStatus();
    const day = utcDay(clock.now());
    const principals: PrincipalLimitOverview[] = await Promise.all(
      deps.people.list().map(async (person) => {
        const effective = resolvePrincipalLimits(person, current);
        const turnsToday = deps.rows
          ? await deps.rows.personTurns(person.id, day).catch(() => 0)
          : 0;
        return {
          id: person.id,
          name: person.name,
          logins: person.logins,
          profile: person.profile,
          agentGrants: targets()
            .map(grantKey)
            .filter((key) => current.agentGrants?.[person.id]?.includes(key)),
          registryProfile:
            deps.people.registryProfileOf(person.id) ?? person.profile,
          profileOverride: current.personProfiles[person.id] ?? null,
          admin: access(person).admin,
          superAdmin: effective.superAdmin,
          ...(person.ownerLogin ? { owner: true } : {}),
          defaultSuperAdmin: effective.defaultSuperAdmin,
          unlimited: effective.unlimited,
          defaultDailyTurns: person.dailyTurns,
          dailyTurns: effective.dailyTurns,
          turnsPerThread: effective.turnsPerThread,
          turnsToday,
          override: effective.override,
        };
      }),
    );
    const profiles: ProfileLimitOverview[] = [...agentProfiles.values()].map(
      (profile) => {
        const raw = current.profileLimits[profile.id];
        const cleaned =
          raw &&
          (raw.turnsPerThread !== undefined || raw.turnsPerDay !== undefined)
            ? raw
            : null;
        return {
          id: profile.id,
          displayName: profile.displayName,
          ...(profile.personalChat ? { personalChat: true as const } : {}),
          mode: profile.mode,
          defaultTurnsPerThread: profile.budget.turnsPerThread,
          defaultTurnsPerDay: profile.budget.turnsPerDay,
          turnsPerThread:
            cleaned && cleaned.turnsPerThread !== undefined
              ? cleaned.turnsPerThread
              : profile.budget.turnsPerThread,
          turnsPerDay:
            cleaned && cleaned.turnsPerDay !== undefined
              ? cleaned.turnsPerDay
              : profile.budget.turnsPerDay,
          override: cleaned,
        };
      },
    );
    const meter = deps.meterSummary
      ? await deps.meterSummary().catch(() => null)
      : null;
    const stats = deps.snapshotStats
      ? await deps.snapshotStats().catch(() => ({ count: 0, totalBytes: 0 }))
      : { count: 0, totalBytes: 0 };
    const snapCfg = deps.config.sandbox.snapshots;
    const choices = deps.modelChoices;
    const voiceModel =
      current.voiceAssistantModel &&
      choices?.voiceChoices.includes(current.voiceAssistantModel)
        ? current.voiceAssistantModel
        : deps.config.voice.model;
    const realtime = deps.config.voice.realtime;
    const realtimeModel = realtime
      ? (current.realtimeVoiceModel ?? realtime.model)
      : null;
    return {
      providers: {
        ...(deps.providerHealth
          ? { health: deps.providerHealth.snapshot() }
          : {}),
        opencodeGo: { configured: false, readable: false, models: [] },
        codex:
          deps.chatgpt?.snapshot() ??
          disabledCodexSnapshot(deps.config.brain.model),
      },
      ...(choices
        ? {
            modelControls: {
              ...(choices.fallbackChoices?.length &&
              deps.config.brain.fallbackModel
                ? {
                    fallback: {
                      selected: current.fallbackModel,
                      choices: choices.fallbackChoices,
                      effective: [
                        current.fallbackModel &&
                        choices.fallbackChoices.includes(current.fallbackModel)
                          ? current.fallbackModel
                          : deps.config.brain.fallbackModel,
                      ],
                    },
                  }
                : {}),
              titles: {
                selected: current.titleModel,
                choices: choices.titleChoices,
                effective: choices.titleModelOrder(current.titleModel),
              },
              voice: {
                selected: current.voiceAssistantModel,
                choices: choices.voiceChoices,
                effective: [voiceModel],
              },
              realtime: realtimeModel
                ? {
                    selected: current.realtimeVoiceModel,
                    choices: REALTIME_MODELS,
                    effective: [realtimeModel],
                  }
                : null,
            },
          }
        : {}),
      settings: {
        voiceTranscripts: current.voiceTranscripts,
        discordVoiceName: current.discordVoiceName,
        voiceToolsDisabled: current.voiceToolsDisabled,
        voiceSharedToolsDisabled: current.voiceSharedToolsDisabled,
        voiceMcpDisabled: current.voiceMcpDisabled,
        voicePrivateLookupsDisabled: current.voicePrivateLookupsDisabled,
        voiceDelegationDisabled: current.voiceDelegationDisabled,
        voiceConfirmTasks: current.voiceConfirmTasks,
        voiceTuning: current.voiceTuning,
        voicePrompt: current.voicePrompt || DEFAULT_VOICE_PERSONA,
        defaultVoicePrompt: DEFAULT_VOICE_PERSONA,
        spaces: current.spaces,
        dreamMemory: current.dreamMemory,
        maxTurnsPerThread: current.maxTurnsPerThread,
        apertureBudget: current.apertureBudget ?? null,
        apertureSpend: await deps.apertureStatus?.().catch(() => null),
        maxTurnsPerDay: current.maxTurnsPerDay,
        defaultMaxTurnsPerThread: deps.config.maxTurnsPerThread,
        defaultMaxTurnsPerDay: deps.config.maxTurnsPerDay,
        sandboxShape: current.sandboxShape,
        defaultSandboxShape: DEFAULT_SHAPE,
        sandboxPool: current.sandboxPool,
        turnCap: current.turnCap,
        sandboxCap: current.sandboxCap,
      },
      limits: {
        principals,
        teams: targets()
          .filter((p) => p.team)
          .map((p) => ({
            id: grantKey(p),
            displayName: `Team: ${p.displayName ?? p.id} (${p.team?.coordinatorName})`,
          })),
        profiles,
      },
      sandboxes: {
        runtimes: runtimesFor(deps.config.sandbox),
        mirror: deps.config.sandbox.checkoutMirror,
        spares: deps.config.sandbox.spares,
        ...(deps.sandboxPools ? { pools: deps.sandboxPools() } : {}),
        meter,
        snapshots: {
          storageClass: snapCfg?.storageClass ?? null,
          homeSize: snapCfg?.homeSize ?? '2Gi',
          workspaceSize: snapCfg?.workspaceSize ?? '10Gi',
          s3Configured: Boolean(snapCfg?.s3),
          s3Bucket: snapCfg?.s3?.bucket ?? null,
          maxSuspendMinutes: snapCfg?.maxSuspendMinutes ?? 1440,
          retentionDays: snapCfg?.retentionDays ?? 30,
          maxSnapshotsPerThread: snapCfg?.maxSnapshotsPerThread ?? 10,
          count: stats.count,
          totalBytes: stats.totalBytes,
        },
      },
      channels: {
        web: {
          enabled: true,
          peopleCount: deps.people.ids.size,
          voiceEnabled: deps.config.voice.web !== null,
        },
        discord: {
          configured: Boolean(deps.config.token),
          allowedChannels: deps.config.allowedChannelIds.size,
          voiceBridgeConnected: voice.bridgeConnected,
          inCall: voice.inCall,
        },
        slack: {
          configured: deps.config.slack !== null,
          connected: deps.slackConnected(),
          allowedChannels: deps.config.slack?.allowedChannelIds.size ?? 0,
        },
      },
      system: {
        storeUp: deps.storeUp(),
        githubConfigured: deps.githubConfigured,
        mcpServers: deps.config.brain.mcp ? ['gateway'] : [],
        turnMinutes: Math.round(deps.config.sandbox.turnTimeoutMs / 60_000),
        voiceModel: realtimeModel ?? voiceModel,
      },
    };
  };

  return {
    isAdmin: (person) => access(person).admin,
    isSuperAdmin: (person) => access(person).superAdmin,
    overview,
    async guardrails(person) {
      if (!access(person).superAdmin)
        throw new AdminError(403, 'Superadmin required');
      if (!deps.storeUp())
        throw new AdminError(503, 'Settings store unavailable');
      return {
        ...(await deps.settings.readGuardrails()),
        defaultText: DEFAULT_GUARDRAILS,
      };
    },
    async changeGuardrails(person, change) {
      if (!access(person).superAdmin)
        throw new AdminError(403, 'Superadmin required');
      if (!deps.storeUp())
        throw new AdminError(503, 'Settings store unavailable');
      const result = await deps.settings.changeGuardrails(
        change,
        person.id,
        clock.now(),
      );
      if (result === 'conflict')
        throw new AdminError(
          409,
          'Guardrails changed. Reload before editing or rolling back.',
        );
      if (result === 'missing')
        throw new AdminError(404, 'Guardrails revision not found');
      return { ...result, defaultText: DEFAULT_GUARDRAILS };
    },
    canManageAgents,
    ...(registry
      ? {
          agents: () => registry.catalogue(),
          personalChatSiteIdentity: () =>
            registry.profiles.get(registry.defaultAgent())?.personalChat
              ? agentEmail(registry.defaultAgent(), deps.config.identityDomain)
              : undefined,
          playgroundOptions(person: PersonEntry) {
            return allowPlayground(person) &&
              deps.playground?.options.models.length
              ? deps.playground.options
              : undefined;
          },
          async runPlayground(
            person: PersonEntry,
            id: string,
            input: PlaygroundInput,
            signal: AbortSignal,
          ) {
            if (!allowPlayground(person))
              throw new AdminError(
                403,
                'Superadmin and agent management required.',
              );
            if (id === registry.defaultAgent())
              throw new AdminError(404, 'Agent unavailable.');
            const runner = deps.playground;
            if (!runner || !deps.storeUp() || signal.aborted)
              throw new AdminError(503, 'Playground unavailable.');
            if (!runner.options.models.includes(input.model))
              throw new AdminError(400, 'Choose an available model.');
            const error = registry.validate(
              id,
              input.definition,
              !!person.ownerLogin,
            );
            if (error) throw new AdminError(400, error);
            const now = clock.now();
            if (
              input.model.startsWith(`${CHATGPT_PROVIDER}/`) &&
              ((deps.settings.get().chatgptPausedUntil ?? 0) > now ||
                deps.chatgpt?.snapshot().route?.now.route === 'fallback')
            )
              throw new AdminError(
                503,
                'ChatGPT is unavailable. Choose another model.',
              );
            const recent = (recentPlayground.get(person.id) ?? []).filter(
              (at) => now - at < 60000,
            );
            if (activePlayground.has(person.id) || recent.length >= 12)
              throw new AdminError(
                429,
                'Wait for the current request or try again in a minute.',
              );
            recentPlayground.set(person.id, [...recent, now]);
            activePlayground.add(person.id);
            try {
              const answer = await runner.run(input, signal);
              if (signal.aborted || !deps.storeUp() || !allowPlayground(person))
                throw new Error();
              return answer;
            } catch {
              throw new AdminError(
                503,
                'The playground could not return a reply.',
              );
            } finally {
              activePlayground.delete(person.id);
            }
          },
          async agentVersions(id: string, person: PersonEntry) {
            if (!canManageAgents(person))
              throw new AdminError(403, 'Qualified administrator required.');
            const roster = rosterForWrite();
            if (id === roster.defaultAgent)
              throw new AdminError(404, 'Agent unavailable.');
            const live = Object.hasOwn(roster.entries, id)
              ? roster.entries[id]?.definition
              : undefined;
            if (!live) throw new AdminError(404, 'Agent unavailable.');
            const versions = await deps.settings.readAgentVersions(id);
            if (!canManageAgents(person))
              throw new AdminError(403, 'Qualified administrator required.');
            if (roster !== rosterForWrite()) throw conflict();
            return { ...versions, live };
          },
          previewAgent(
            id: string,
            definition: AgentDefinition,
            channel: ChannelName,
            person: PersonEntry,
            owner: boolean,
            mockRequester?: string | null,
          ) {
            if (!canManageAgents(person))
              throw new AdminError(403, 'Qualified administrator required');
            if (id === registry.defaultAgent())
              throw new AdminError(404, 'Agent unavailable.');
            if (!deps.promptSections)
              throw new AdminError(503, 'Preview unavailable');
            const error = registry.validate(id, definition, owner);
            if (error) throw new AdminError(400, error);
            const profile = registry.previewProfile(id, definition);
            if (!profile) throw new AdminError(404, 'Agent unavailable');
            return deps.promptSections(
              profile,
              channel,
              mockRequester === undefined ? person.name : mockRequester,
              person,
            );
          },
          inspectAgentRemoval,
          reassignAgentSite(
            id: string,
            person: PersonEntry,
            site: string,
            recipient: string,
          ) {
            const write = agentWrites.then(async () => {
              const impact = await inspectAgentRemoval(id, person);
              if (!impact.sites.includes(site))
                throw new AdminError(
                  409,
                  'This agent no longer owns that site. Refresh the ownership check.',
                );
              if (!impact.recipients.some(({ login }) => login === recipient))
                throw new AdminError(400, 'Choose an active recipient.');
              if (!removal?.sites)
                throw new AdminError(503, 'Site ownership is unavailable.');
              try {
                await removal.sites.setOwner(
                  siteAdmin(person),
                  site,
                  recipient,
                  impact.owner,
                );
              } catch {
                throw new AdminError(
                  503,
                  'Site handoff could not be confirmed. Refresh the ownership check before retrying.',
                );
              }
              return inspectAgentRemoval(id, person);
            });
            agentWrites = write.catch(() => {});
            return write;
          },
          deleteAgent(id: string, person: PersonEntry) {
            const write = agentWrites.then(async () => {
              rosterForWrite();
              if (!removal)
                throw new AdminError(503, 'Agent removal is unavailable.');
              return removal.pause(id, async () => {
                const requireEmpty = async () => {
                  const impact = await inspectAgentRemoval(id, person);
                  if (impact.blockers.length)
                    throw new AdminError(409, impact.blockers.join(' '));
                  if (impact.sites.length)
                    throw new AdminError(
                      409,
                      'Reassign all owned sites before deleting this agent.',
                    );
                  return impact.owner;
                };
                const owner = await requireEmpty();
                try {
                  await removal.sites?.revokeToken?.(siteAdmin(person), {
                    subject: owner,
                  });
                } catch {
                  throw new AdminError(
                    503,
                    'Crew could not revoke this agent’s site tokens.',
                  );
                }
                await requireEmpty();
                const roster = rosterForWrite();
                const entries = { ...roster.entries };
                delete entries[id];
                const saved = {
                  ...roster,
                  entries,
                  retired: [...roster.retired, id],
                };
                if (
                  !(await deps.settings.commitAgentVersion(
                    id,
                    undefined,
                    { actor: person.id, label: 'Remove agent' },
                    saved,
                  ))
                )
                  throw conflict();
                registry.loadRoster(saved);
                return registry.catalogue();
              });
            });
            agentWrites = write.catch(() => {});
            return write;
          },
          crewOperator: () => registry.defaultAgent(),
          isScopedAgent,
          scopedOptions,
          scopedSettings(id: string) {
            if (!isScopedAgent(id))
              throw new AdminError(403, 'Restricted agents only.');
            const {
              definition,
              capabilities: { budget },
            } = rosterForWrite().entries[id]!;
            return ScopedAgentSettingsSchema.parse({
              ...Object.fromEntries(
                Object.entries(definition).filter(([key]) =>
                  Object.hasOwn(ScopedAgentSettingsSchema.shape, key),
                ),
              ),
              tools: definition.tools!.filter((n) => n !== 'subagent_*'),
              readonlySubagents: definition.tools!.includes('subagent_*'),
              sourceSite: definition.siteAccess?.allowedSites?.[0] ?? null,
              turnMinutes: budget.turnMinutes,
              turnsPerThread: budget.turnsPerThread,
            });
          },
          async saveScopedAgent(
            person: PersonEntry,
            id: string,
            input: ScopedAgentSettings,
          ) {
            const write = agentWrites.then(async () => {
              const options = scopedOptions(person);
              const roster = rosterForWrite();
              if (
                roster.defaultAgent === id ||
                roster.retired.includes(id) ||
                Object.hasOwn(Object.prototype, id) ||
                (Object.hasOwn(roster.entries, id) && !isScopedAgent(id))
              )
                throw new AdminError(403, 'Restricted agents only.');
              const existing = roster.entries[id];
              const parsed = ScopedAgentSettingsSchema.safeParse(input);
              if (!parsed.success)
                throw new AdminError(400, 'Invalid scoped agent settings.');
              const {
                tools,
                sourceSite,
                readonlySubagents,
                turnMinutes,
                turnsPerThread,
                ...fields
              } = parsed.data;
              const old = existing?.definition;
              const pool =
                fields.sandboxPool === undefined
                  ? (old?.sandboxPool ??
                    agentProfiles.get(person.profile)?.sandbox.pool)
                  : fields.sandboxPool;
              const selected = tools ??
                old?.tools?.filter((n) => n !== 'subagent_*') ?? ['read'];
              const delegate =
                readonlySubagents ?? old?.tools?.includes('subagent_*') ?? true;
              const source =
                sourceSite === undefined
                  ? old?.siteAccess?.allowedSites?.[0]
                  : sourceSite;
              const operator = agentProfiles.get(person.profile)!;
              if (
                Object.values(fields.specialists ?? {}).some(
                  (role) => !SUBAGENT_ROLES[role.baseRole].readOnly,
                ) ||
                selected.some((n) => !options.tools.includes(n)) ||
                (pool && !options.sandboxPools.includes(pool)) ||
                (operator.sandbox.pool && pool !== operator.sandbox.pool) ||
                (delegate && !options.readonlySubagents) ||
                selected.includes('site_read_files') !== !!source ||
                (source &&
                  operator.siteAccess?.allowedSites &&
                  !operator.siteAccess.allowedSites.includes(source)) ||
                (selected.includes('site_write_files') &&
                  !selected.includes('site_create')) ||
                (fields.teammates ?? old?.teammates)?.some(
                  (peer) => !isScopedAgent(peer),
                )
              )
                throw new AdminError(400, 'Unavailable scoped grant.');
              const budget = {
                ...(existing?.capabilities.budget ?? capabilities.budget),
                ...(turnMinutes !== undefined ? { turnMinutes } : {}),
                ...(turnsPerThread !== undefined ? { turnsPerThread } : {}),
              };
              if (
                (budget.turnMinutes ?? 0) > options.maxTurnMinutes ||
                (options.maxTurnsPerThread !== null &&
                  (budget.turnsPerThread ?? 0) > options.maxTurnsPerThread)
              )
                throw new AdminError(400, 'Budget exceeds process limits.');
              const definition: AgentDefinition = {
                prompt: '',
                teammates: [],
                skills: [],
                repositories: [],
                setup: '',
                ...old,
                ...fields,
                sandboxPool: pool,
                tools: [...selected, ...(delegate ? ['subagent_*'] : [])],
                siteAccess: source
                  ? { allowedSites: [source], maxRole: 'viewer' }
                  : undefined,
              };
              const checked = AgentDefinitionSchema.safeParse(definition);
              if (!checked.success)
                throw new AdminError(400, 'Invalid agent defaults.');
              const error = registry.validate(id, checked.data, true, true);
              if (error) throw new AdminError(400, error);
              const saved = {
                ...roster,
                entries: {
                  ...roster.entries,
                  [id]: {
                    capabilities: { ...capabilities, budget },
                    definition: checked.data,
                  },
                },
              };
              if (
                !(await deps.settings.commitAgentVersion(
                  id,
                  undefined,
                  { actor: person.id, label: 'Scoped settings' },
                  saved,
                ))
              )
                throw conflict();
              registry.loadRoster(saved);
              return registry.catalogue();
            });
            agentWrites = write.catch(() => {});
            return write;
          },
          saveAgent(
            id: string,
            definition: AgentDefinition,
            owner = false,
            change?: AgentChange,
          ) {
            const write = agentWrites.then(async () => {
              const roster = rosterForWrite();
              if (deps.githubApp?.listRepositories) {
                try {
                  const discovered = await deps.githubApp.listRepositories();
                  registry.setDiscoveredRepositories(
                    discovered.map((r) => r.fullName),
                  );
                } catch {}
              }
              if (change && !canManageAgents(change.person))
                throw new AdminError(403, 'Qualified administrator required.');
              if (id === roster.defaultAgent)
                throw new AdminError(
                  400,
                  'Personal chat is not an editable agent.',
                );
              if (change?.createOnly && Object.hasOwn(roster.entries, id))
                throw conflict();
              if (
                change?.expected !== undefined &&
                !Object.hasOwn(roster.entries, id)
              )
                throw new AdminError(404, 'Agent unavailable.');
              if (roster !== rosterForWrite()) throw conflict();
              const error = registry.validate(
                id,
                definition,
                owner &&
                  (!change ||
                    (access(change.person).superAdmin &&
                      !!change.person.ownerLogin)),
              );
              if (error) throw new AdminError(400, error);
              const { entries } = roster;
              const existing = Object.hasOwn(entries, id)
                ? entries[id]
                : undefined;
              if (
                change?.linksRevision !== undefined &&
                change.linksRevision !== linksRevision(roster)
              )
                throw conflict();
              if (
                (existing?.definition.links || definition.links) &&
                !change?.linksRevision
              )
                throw conflict();
              if (!checkBlockPins(id, definition, roster)) {
                const versions = await deps.settings.readAgentVersions(id);
                if (
                  !checkBlockPins(
                    id,
                    definition,
                    roster,
                    versions.history.map((item) => item.definition),
                  )
                )
                  throw new AdminError(
                    409,
                    'The source block is missing or changed. Reload the roster and review the link.',
                  );
                if (change && !canManageAgents(change.person))
                  throw new AdminError(
                    403,
                    'Qualified administrator required.',
                  );
              }
              const saved = {
                ...roster,
                entries: {
                  ...entries,
                  [id]: agentEntry(definition, existing),
                },
              };
              if (
                !(await deps.settings.commitAgentVersion(
                  id,
                  change?.expected,
                  {
                    actor: change?.person.id ?? 'system',
                    label:
                      change?.label || (change?.draft ? 'Draft' : 'Publish'),
                    ...(change?.draft ? { draft: definition } : {}),
                  },
                  change?.draft ? undefined : saved,
                ))
              )
                throw conflict();
              if (change?.draft) return registry.catalogue();
              registry.loadRoster(saved);
              return registry.catalogue();
            });
            agentWrites = write.catch(() => {});
            return write;
          },
          personalGithub,
          async savePersonalGithub(
            person: PersonEntry,
            change: PersonalGithubChange,
          ) {
            const current = personalGithub(person);
            if (!current) throw new AdminError(403, 'Owner access required.');
            const stale = () =>
              new AdminError(
                409,
                'GitHub grants changed. Reload before saving.',
              );
            if (change.expectedRevision !== current.revision) throw stale();
            if (
              change.checkoutActionsWrite &&
              (!current.actionsWriteAllowed ||
                !contributes(change.repos, current.checkout))
            )
              throw new AdminError(
                400,
                'Actions write requires Contribute on the checkout and installation approval.',
              );
            const added = change.repos.filter((entry) => {
              const prior = current.repos.find(
                ({ repo }) => repo === entry.repo,
              );
              return (
                !prior ||
                !isPermissionsWithin(
                  permissionsForEntry(entry),
                  permissionsForEntry(prior),
                ) ||
                (entry.repo === current.checkout &&
                  change.checkoutActionsWrite &&
                  !current.checkoutActionsWrite)
              );
            });
            if (added.length) {
              const installed = await deps.githubApp
                ?.listRepositories?.({ refresh: true })
                .catch(() => undefined);
              if (!installed)
                throw new AdminError(
                  503,
                  'Cannot verify GitHub installations. Retry or remove access only.',
                );
              const available = new Set(
                installed.map(({ fullName }) => fullName.toLowerCase()),
              );
              const allowed = deps.config.githubAllowedRepos;
              if (
                added.some(
                  ({ repo }) =>
                    !available.has(repo) ||
                    (allowed?.length && !allowed.includes(repo)),
                )
              )
                throw new AdminError(
                  400,
                  'Choose an installed repository within the deployment allowlist.',
                );
            }
            if (personalGithub(person)?.revision !== current.revision)
              throw stale();
            const next = {
              owner: person.id,
              agent: person.profile,
              revision: current.revision + 1,
              checkout: current.checkout,
              repos: change.repos,
              checkoutActionsWrite: change.checkoutActionsWrite,
            };
            if (!(await deps.settings.savePersonalGithub(next))) throw stale();
            return personalGithubView(next, deps.config);
          },
          async githubRepositories(options) {
            const ceiling = deps.config.githubAllowedRepos ?? [];
            let repositories: DiscoveredRepo[] = [];
            let fallback = true;
            if (deps.githubApp?.listRepositories) {
              try {
                const discovered =
                  await deps.githubApp.listRepositories(options);
                repositories = discovered.filter(
                  (repo) =>
                    ceiling.length === 0 || ceiling.includes(repo.fullName),
                );
                fallback = false;
                registry.setDiscoveredRepositories(
                  repositories.map((r) => r.fullName),
                );
              } catch {
                repositories = [];
              }
            }
            if (fallback && deps.config.githubApp) {
              const owner = deps.config.githubApp.owner;
              for (const name of [
                deps.config.githubApp.repo,
                ...deps.config.githubApp.extraRepos,
              ]) {
                const fullName =
                  normalizeRepoName(`${owner}/${name}`) ?? `${owner}/${name}`;
                if (ceiling.length === 0 || ceiling.includes(fullName)) {
                  repositories.push({
                    fullName,
                    owner,
                    name,
                    installationId: 0,
                    private: true,
                    defaultBranch: 'main',
                  });
                }
              }
            }
            return {
              repositories,
              ...(fallback ? { fallback } : {}),
              ceiling,
              configured: deps.githubConfigured,
            };
          },
        }
      : {}),
    async startCodexLogin() {
      try {
        return await requireCodex().startWebLogin();
      } catch (error) {
        return wrapCodexError(error);
      }
    },
    async cancelCodexLogin() {
      try {
        return await requireCodex().cancelLogin();
      } catch (error) {
        return wrapCodexError(error);
      }
    },
    async logoutCodex() {
      try {
        return await requireCodex().logoutWeb();
      } catch (error) {
        return wrapCodexError(error);
      }
    },
    async testCodex() {
      try {
        return await requireCodex().testConnection();
      } catch (error) {
        return wrapCodexError(error);
      }
    },
    async pauseRouting(minutes: number) {
      const clamped = Number.isFinite(minutes)
        ? Math.min(Math.max(Math.round(minutes), 1), PAUSE_MAX_MINUTES)
        : PAUSE_DEFAULT_MINUTES;
      try {
        return await requireCodex().pauseWeb(clamped);
      } catch (error) {
        return wrapCodexError(error);
      }
    },
    async resumeRouting() {
      try {
        return await requireCodex().resumeWeb();
      } catch (error) {
        return wrapCodexError(error);
      }
    },
    rexHosts: () => deps.settings.get().rexHosts,
    async saveRexHosts(rows) {
      if (!deps.storeUp()) throw new AdminError(503, 'Settings unavailable');
      await deps.settings.set('rexHosts', rows);
    },
    async updateSettings(patch: EditableSettings, actor?: PersonEntry) {
      if (!deps.storeUp()) {
        throw new AdminError(
          503,
          'Crew cannot save settings while its memory is unreachable',
        );
      }
      if (
        patch.fallbackModel &&
        !deps.modelChoices?.fallbackChoices?.includes(patch.fallbackModel)
      ) {
        throw new AdminError(400, 'This fallback model is not available.');
      }
      if (
        patch.titleModel &&
        patch.titleModel !== 'off' &&
        !deps.modelChoices?.titleChoices.includes(patch.titleModel)
      ) {
        throw new AdminError(400, 'This session title model is not available.');
      }
      if (
        patch.voiceAssistantModel &&
        !deps.modelChoices?.voiceChoices.includes(patch.voiceAssistantModel)
      ) {
        throw new AdminError(
          400,
          'This voice assistant model is not available.',
        );
      }
      if (patch.realtimeVoiceModel && !deps.config.voice.realtime) {
        throw new AdminError(400, 'Realtime voice is not configured.');
      }
      let principalLimits = patch.principalLimits;
      if (principalLimits !== undefined) {
        for (const id of Object.keys(principalLimits)) {
          if (!deps.people.get(id)) {
            throw new AdminError(400, `unknown person id: ${id}`);
          }
        }
        const previous = deps.settings.get().principalLimits;
        for (const person of deps.people.list()) {
          const next = principalLimits[person.id]?.superAdmin;
          if (person.ownerLogin && next === false) {
            throw new AdminError(
              403,
              'The installation owner cannot be demoted.',
            );
          }
          if (
            previous[person.id]?.superAdmin !== next &&
            !(actor?.ownerLogin && registered(actor))
          ) {
            throw new AdminError(
              403,
              'Only the installation owner can change super-admin access.',
            );
          }
        }
        principalLimits = cleanPrincipalOverrides(principalLimits);
      }
      let agentGrants = patch.agentGrants;
      if (patch.agentGrants) {
        const allowed = new Set(targets().map(grantKey));
        if (!actor?.ownerLogin || !registered(actor))
          throw new AdminError(
            403,
            'Only the installation owner can change access.',
          );
        for (const [id, ids] of Object.entries(patch.agentGrants)) {
          if (!deps.people.get(id)) throw new AdminError(400, 'Unknown person');
          for (const name of ids) {
            if (!allowed.has(name)) throw new AdminError(400, 'Unknown agent');
          }
        }
        const saved = deps.settings.get().agentGrants;
        const next: Record<string, string[]> = { ...patch.agentGrants };
        for (const { id } of deps.people.list()) {
          const legacy = saved?.[id]?.filter((key) =>
            key.startsWith('automation:'),
          );
          if (legacy?.length) next[id] = [...(next[id] ?? []), ...legacy];
        }
        agentGrants = next;
      }
      let profileLimits = patch.profileLimits;
      if (profileLimits !== undefined) {
        for (const id of Object.keys(profileLimits)) {
          if (!agentProfiles.has(id)) {
            throw new AdminError(400, `unknown agent id: ${id}`);
          }
        }
        profileLimits = cleanProfileOverrides(profileLimits);
      }
      const runtimes = runtimesFor(deps.config.sandbox);
      if (
        patch.sandboxShape &&
        !runtimes.includes(patch.sandboxShape.runtime)
      ) {
        throw new AdminError(
          400,
          `the sandbox runtime must be one of ${runtimes.join(', ')}`,
        );
      }
      if (patch.sandboxPool !== undefined && patch.sandboxPool !== null) {
        const pools = deps.sandboxPools
          ? deps.sandboxPools().map((pool) => pool.name)
          : [deps.config.sandbox.kubeContext];
        if (!pools.includes(patch.sandboxPool)) {
          throw new AdminError(
            400,
            `the sandbox pool must be one of ${pools.join(', ')}`,
          );
        }
      }
      const normalized: EditableSettings = {
        ...patch,
        ...(patch.voicePrompt !== undefined
          ? {
              voicePrompt: patch.voicePrompt.trim() || DEFAULT_VOICE_PERSONA,
            }
          : {}),
        ...(agentGrants ? { agentGrants } : {}),
        ...(principalLimits !== undefined ? { principalLimits } : {}),
        ...(profileLimits !== undefined ? { profileLimits } : {}),
      };
      const next = await deps.settings.update(normalized);

      if (patch.voiceTranscripts !== undefined) {
        deps.setVoiceTranscripts(next.voiceTranscripts);
      }
      return overview();
    },
  };
}
