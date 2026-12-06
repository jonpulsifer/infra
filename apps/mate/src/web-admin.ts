import {
  type ChatgptAccount,
  ChatgptActionError,
  type ChatgptSnapshot,
  PAUSE_DEFAULT_MINUTES,
  PAUSE_MAX_MINUTES,
} from './chatgpt.ts';
import type { Config } from './config.ts';
import { isAdmin, type People, type PersonEntry } from './people.ts';
import type { EditableSettings, RuntimeSettings } from './settings.ts';
import { DEFAULT_VOICE_PERSONA } from './voice-lane.ts';

export class AdminError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 503,
    message: string,
  ) {
    super(message);
  }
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
    readonly maxConcurrent: number;
    readonly maxSandboxes: number;
    readonly turnMinutes: number;
    readonly voiceModel: string;
  };
}

export interface AdminControl {
  isAdmin(person: PersonEntry): boolean;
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

  const overview = async (): Promise<AdminOverview> => {
    const current = deps.settings.get();
    const voice = deps.voiceStatus();
    const keyReadable = await deps.keyReadable().catch(() => false);
    const custodianSurface = deps.custodianSurface();
    const dreamsSurface = deps.dreamsSurface();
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
        maxConcurrent: deps.config.maxConcurrent,
        maxSandboxes: deps.config.maxSandboxes,
        turnMinutes: Math.round(deps.config.sandbox.turnTimeoutMs / 60_000),
        voiceModel:
          deps.config.voice.realtime?.model ?? deps.config.voice.model,
      },
    };
  };

  return {
    isAdmin: (person) => isAdmin(person, deps.people, owners),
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
      const normalized: EditableSettings =
        patch.voicePrompt !== undefined
          ? {
              ...patch,
              voicePrompt: patch.voicePrompt.trim() || DEFAULT_VOICE_PERSONA,
            }
          : patch;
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
