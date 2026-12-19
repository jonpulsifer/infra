import type {
  Api,
  CredentialStore,
  Model,
  Models,
  Provider,
  ModelThinkingLevel as ThinkingLevel,
} from '@earendil-works/pi-ai';
import type { ToolRegistration } from '@earendil-works/pi-durable';
import type { ChannelName } from './channel.ts';
import type { Clock } from './clock.ts';
import type { Log } from './log.ts';
import type { Instruments } from './metrics.ts';
import type { Configured, Profile } from './profiles.ts';
import type { PromptLookup } from './prompt-catalog.ts';
import type { PromptTurn } from './prompt-compiler.ts';
import type { ModelRouter } from './route.ts';

export interface ModelSetupOptions {
  readonly spec: string;
  readonly promptOverride?: PromptLookup;
  readonly thinking: ThinkingLevel;
  readonly fallbackSpec?: string | null;
  readonly fallbackThinking?: ThinkingLevel | null;
  readonly keyFile: string;
  readonly credentials?: CredentialStore;
  readonly providers?: readonly Provider[];
  readonly log: Log;
  readonly clock?: Clock;
  readonly metrics?: Pick<
    Instruments,
    'modelRouted' | 'primaryFailed' | 'primaryUp'
  >;
}

export interface ModelSetup {
  readonly models: Models;
  readonly direct: Models;
  readonly model: Model<Api>;
  readonly thinking: ThinkingLevel;
  readonly router: ModelRouter | null;
}

export interface ProfileOptions {
  readonly promptOverride?: PromptLookup;
  readonly guardrails?: () => string | null | undefined;
  readonly personalInstructions?: () => string | null | undefined;
  readonly trustedRepositoryContext?: (
    profile: Profile,
    capabilities: readonly string[],
  ) => Promise<import('./repo-source.ts').RepoSourceContext>;
  readonly memory?: () => string;
  readonly githubLogin?: () => string | null;
  readonly root: string;
  readonly workspace: string;
  readonly checkoutRef: string;
  readonly configured: Configured;
  readonly log: Log;
}

export type SystemPrompts = Readonly<Record<ChannelName, string>> & {
  readonly compile?: (
    channel: ChannelName,
    turn?: PromptTurn,
    profile?: Profile,
  ) => string;
};

export type ProfilePrompts = Readonly<Record<string, SystemPrompts>>;

export interface BrainProfile {
  readonly profile: Profile;
  readonly prompts: SystemPrompts;
  readonly model: Model<Api>;
  readonly thinking: ThinkingLevel;
  readonly turnTimeoutMs: number;
}

export type BridgedTool = ToolRegistration & {
  readonly voice?: boolean;
  readonly speaker?: boolean;
};

export const KTHX_TOOL_PREFIX = 'kthx_';

export interface McpInstruments {
  mcpUp(server: string, up: boolean): void;
  mcpCall(
    server: string,
    result: 'ok' | 'error' | 'unavailable' | 'aborted',
  ): void;
}

export interface McpBridgeOptions {
  readonly custom?: import('./config.ts').CustomMcpServer;
  readonly relay?: string;
  readonly name: string;
  readonly prefix: string;
  readonly url: string;
  readonly token?: string;
  readonly oauth?: import('./mcp-oauth.ts').McpOAuth;
  readonly proxyTokenFile?: string | null;
  readonly discoveryHeaders?: Record<string, string>;
  readonly log: Log;
  readonly clock?: Clock;
  readonly metrics?: McpInstruments;
}

export interface McpStatus {
  generatedSlug?: boolean;
  disconnected?: boolean;
  localTools?: string[];
  host?: string;
  label?: string;
  access?: 'read-only' | 'owner';
  prefix?: string;
  grantHint?: string;
  name: string;
  online: boolean;
  tools: string[];
}
export interface McpBridge {
  ownerTools?(): readonly BridgedTool[];
  status?(): McpStatus[];
  reload?(name: string): Promise<void>;
  tools(): readonly BridgedTool[];
  onChange(listener: () => void): () => void;
  start(): void;
  ready(timeoutMs: number): Promise<boolean>;
  close(): Promise<void>;
}
