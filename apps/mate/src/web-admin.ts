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
import {
  cleanPrincipalOverrides,
  cleanProfileOverrides,
  type PrincipalLimitOverride,
  type ProfileLimitOverride,
  resolvePrincipalLimits,
} from './limits.ts';
import { isAdmin, type People, type PersonEntry } from './people.ts';
import { type Mode, PROFILES } from './profiles.ts';
import {
  DEFAULT_SHAPE,
  runtimesFor,
  type SandboxShape,
} from './sandbox-shape.ts';
import type { EditableSettings, RuntimeSettings } from './settings.ts';
import type { ThreadStore } from './thread-store.ts';
import { utcDay } from './threads.ts';
import type { TurnMeterSummary } from './turn-meter.ts';
import { DEFAULT_VOICE_PERSONA } from './voice-lane.ts';

export class AdminError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 503,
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
  readonly admin: boolean;
  readonly superAdmin: boolean;
  readonly defaultSuperAdmin: boolean;
  readonly unlimited: boolean;
  readonly defaultDailyTurns: number;
  readonly dailyTurns: number | null;
  readonly turnsPerThread: number | null;
  readonly turnsToday: number;
  readonly override: PrincipalLimitOverride | null;
}

export interface ProfileLimitOverview {
  readonly id: string;
  readonly mode: Mode;
  readonly defaultTurnsPerThread: number | null;
  readonly defaultTurnsPerDay: number | null;
  readonly turnsPerThread: number | null;
  readonly turnsPerDay: number | null;
  readonly override: ProfileLimitOverride | null;
}

export interface AdminOverview {
  readonly providers: {
    readonly codex: ChatgptSnapshot;
    readonly opencodeGo: {
      readonly configured: boolean;
      readonly readable: boolean;
      readonly models: readonly string[];
    };
  };
  readonly settings: {
    readonly voiceTranscripts: boolean;
    readonly voicePrompt: string;
    readonly defaultVoicePrompt: string;
    readonly custodianEnabled: boolean;
    readonly dreamsEnabled: boolean;
    readonly dreamMemory: string;
    readonly maxTurnsPerThread: number | null;
    readonly maxTurnsPerDay: number | null;
    readonly defaultMaxTurnsPerThread: number;
    readonly defaultMaxTurnsPerDay: number;
    readonly sandboxShape: SandboxShape;
    readonly defaultSandboxShape: SandboxShape;
    readonly turnCap: number | null;
    readonly sandboxCap: number | null;
  };
  readonly limits: {
    readonly principals: readonly PrincipalLimitOverview[];
    readonly profiles: readonly ProfileLimitOverview[];
  };
  readonly sandboxes: {
    readonly runtimes: readonly string[];
    readonly mirror: string | null;
    readonly spares: number;
    readonly meter: TurnMeterSummary | null;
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
  readonly automation: {
    readonly custodian: {
      readonly configured: boolean;
      readonly enabled: boolean;
      readonly surface: 'web' | 'slack' | null;
      readonly schedule: string;
      readonly canTrigger: boolean;
    };
    readonly dreams: {
      readonly configured: boolean;
      readonly enabled: boolean;
      readonly surface: 'web' | 'slack' | null;
      readonly schedule: string;
      readonly canTrigger: boolean;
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

export interface AdminControl {
  isAdmin(person: PersonEntry): boolean;
  isSuperAdmin?(person: PersonEntry): boolean;
  overview(): Promise<AdminOverview>;
  startCodexLogin(): Promise<ChatgptSnapshot>;
  cancelCodexLogin(): Promise<ChatgptSnapshot>;
  logoutCodex(): Promise<ChatgptSnapshot>;
  testCodex(): Promise<ChatgptSnapshot>;
  pauseRouting(minutes: number): Promise<ChatgptSnapshot>;
  resumeRouting(): Promise<ChatgptSnapshot>;
  updateSettings(patch: EditableSettings): Promise<AdminOverview>;
  triggerAutomation?(
    job: 'custodian' | 'dreams',
  ): Promise<{ readonly started: boolean; readonly threadId?: string }>;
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
  readonly config: Config;
  readonly people: People;
  readonly settings: RuntimeSettings;
  readonly rows?: Pick<ThreadStore, 'personTurns'>;
  readonly clock?: Clock;
  readonly chatgpt: ChatgptAccount | null;
  readonly opencodeModels: readonly string[];
  readonly storeUp: () => boolean;
  readonly keyReadable: () => Promise<boolean>;
  readonly slackConnected: () => boolean;
  readonly githubConfigured: boolean;
  readonly voiceStatus: () => {
    readonly bridgeConnected: boolean;
    readonly inCall: boolean;
    readonly transcripts: boolean;
  };
  readonly setVoiceTranscripts: (enabled: boolean) => void;
  readonly custodianSurface: () => 'web' | 'slack' | null;
  readonly dreamsSurface: () => 'web' | 'slack' | null;
  readonly meterSummary?: () => Promise<TurnMeterSummary | null>;
  readonly triggerAutomation?: (
    job: 'custodian' | 'dreams',
  ) => Promise<{ readonly started: boolean; readonly threadId?: string }>;
}

function wrapCodexError(error: unknown): never {
  if (error instanceof AdminError) throw error;
  if (error instanceof ChatgptActionError) {
    throw new AdminError(error.status, error.message);
  }
  throw error;
}

export function createAdminControl(deps: AdminControlDeps): AdminControl {
  const owners = {
    discord: deps.config.allowedUserIds,
    ...(deps.config.slack ? { slack: deps.config.slack.allowedUserIds } : {}),
  };

  const requireCodex = (): ChatgptAccount => {
    if (!deps.chatgpt) {
      throw new AdminError(
        400,
        'OpenAI Codex is not active on this mate instance.',
      );
    }
    return deps.chatgpt;
  };

  const clock = deps.clock ?? systemClock;
  const isSuperAdmin = (person: PersonEntry): boolean =>
    resolvePrincipalLimits(person, deps.settings.get()).superAdmin;
  const adminCheck = (person: PersonEntry): boolean =>
    isAdmin(person, deps.people, owners) || isSuperAdmin(person);

  const overview = async (): Promise<AdminOverview> => {
    const current = deps.settings.get();
    const voice = deps.voiceStatus();
    const keyReadable = await deps.keyReadable().catch(() => false);
    const custodianSurface = deps.custodianSurface();
    const dreamsSurface = deps.dreamsSurface();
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
          admin: adminCheck(person),
          superAdmin: effective.superAdmin,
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
    const profiles: ProfileLimitOverview[] = [...PROFILES.values()].map(
      (profile) => {
        const raw = current.profileLimits[profile.id];
        const cleaned =
          raw &&
          (raw.turnsPerThread !== undefined || raw.turnsPerDay !== undefined)
            ? raw
            : null;
        return {
          id: profile.id,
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
    return {
      providers: {
        codex:
          deps.chatgpt?.snapshot() ??
          disabledCodexSnapshot(deps.config.brain.model),
        opencodeGo: {
          configured: Boolean(deps.config.brain.modelKeyFile),
          readable: keyReadable,
          models: deps.opencodeModels,
        },
      },
      settings: {
        voiceTranscripts: current.voiceTranscripts,
        voicePrompt: current.voicePrompt || DEFAULT_VOICE_PERSONA,
        defaultVoicePrompt: DEFAULT_VOICE_PERSONA,
        custodianEnabled: current.custodianEnabled,
        dreamsEnabled: current.dreamsEnabled,
        dreamMemory: current.dreamMemory,
        maxTurnsPerThread: current.maxTurnsPerThread,
        maxTurnsPerDay: current.maxTurnsPerDay,
        defaultMaxTurnsPerThread: deps.config.maxTurnsPerThread,
        defaultMaxTurnsPerDay: deps.config.maxTurnsPerDay,
        sandboxShape: current.sandboxShape,
        defaultSandboxShape: DEFAULT_SHAPE,
        turnCap: current.turnCap,
        sandboxCap: current.sandboxCap,
      },
      limits: {
        principals,
        profiles,
      },
      sandboxes: {
        runtimes: runtimesFor(deps.config.sandbox),
        mirror: deps.config.sandbox.checkoutMirror,
        spares: deps.config.sandbox.spares,
        meter,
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
      automation: {
        custodian: {
          configured: custodianSurface !== null,
          enabled: custodianSurface !== null && current.custodianEnabled,
          surface: custodianSurface,
          schedule: 'Daily at 18:00 America/Halifax',
          canTrigger:
            custodianSurface !== null && deps.triggerAutomation !== undefined,
        },
        dreams: {
          configured: dreamsSurface !== null,
          enabled: dreamsSurface !== null && current.dreamsEnabled,
          surface: dreamsSurface,
          schedule: 'Nightly at 03:00 America/Halifax',
          canTrigger:
            dreamsSurface !== null && deps.triggerAutomation !== undefined,
        },
      },
      system: {
        storeUp: deps.storeUp(),
        githubConfigured: deps.githubConfigured,
        mcpServers: deps.config.brain.mcpServers.map((server) => server.name),
        turnMinutes: Math.round(deps.config.sandbox.turnTimeoutMs / 60_000),
        voiceModel:
          deps.config.voice.realtime?.model ?? deps.config.voice.model,
      },
    };
  };

  return {
    isAdmin: adminCheck,
    isSuperAdmin,
    overview,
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
    async updateSettings(patch: EditableSettings) {
      if (!deps.storeUp()) {
        throw new AdminError(
          503,
          'mate cannot save settings while its memory is unreachable',
        );
      }
      let principalLimits = patch.principalLimits;
      if (principalLimits !== undefined) {
        for (const id of Object.keys(principalLimits)) {
          if (!deps.people.get(id)) {
            throw new AdminError(400, `unknown person id: ${id}`);
          }
        }
        principalLimits = cleanPrincipalOverrides(principalLimits);
      }
      let profileLimits = patch.profileLimits;
      if (profileLimits !== undefined) {
        for (const id of Object.keys(profileLimits)) {
          if (!PROFILES.has(id)) {
            throw new AdminError(400, `unknown profile id: ${id}`);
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
      const normalized: EditableSettings = {
        ...patch,
        ...(patch.voicePrompt !== undefined
          ? {
              voicePrompt: patch.voicePrompt.trim() || DEFAULT_VOICE_PERSONA,
            }
          : {}),
        ...(principalLimits !== undefined ? { principalLimits } : {}),
        ...(profileLimits !== undefined ? { profileLimits } : {}),
      };
      const next = await deps.settings.update(normalized);
      if (patch.voiceTranscripts !== undefined) {
        deps.setVoiceTranscripts(next.voiceTranscripts);
      }
      return overview();
    },
    ...(deps.triggerAutomation
      ? { triggerAutomation: deps.triggerAutomation }
      : {}),
  };
}
