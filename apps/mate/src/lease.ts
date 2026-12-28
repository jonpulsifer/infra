import type { ExecutionEnv } from '@earendil-works/pi-durable/env';
import type { RepositoryAccess } from './agents.ts';
import type { ThreadRef } from './channel.ts';
import type { Clock } from './clock.ts';
import type { SandboxConfig } from './config.ts';
import type { DiscoveredRepo } from './github-app.ts';
import type {
  EngineAccessPolicy,
  GithubPolicy,
  SiteAccessPolicy,
} from './github-policy.ts';
import type { ResolvedTurnIdentity } from './identity.ts';
import type { Kube } from './kube.ts';
import type { Log } from './log.ts';
import type { Lane, Profile } from './profiles.ts';
import type { SandboxImage } from './sandbox-image.ts';
import type { SandboxShape } from './sandbox-shape.ts';
import type { KthxSitesClient } from './site-tools.ts';
import type { Skill } from './skills.ts';
import type { SnapshotObjectStore, SnapshotStore } from './snapshot-store.ts';
import type { ThreadStore } from './thread-store.ts';
import type { SandboxMeter } from './turn-meter.ts';

export const WORKSPACE = '/workspace';
export const AGENT_HOME = '/home/agent';
export const TTL_MS = 2 * 60 * 60_000;
export const SANDBOX_CARD_ID = 'sandbox';
export const EXECUTOR_LABEL = 'lolwtf.ca/hands';
export const ABANDON_BUDGET_MS = 3_000;
export const START_BUDGET_MS = 30_000;

export type SandboxSource = 'fresh' | 'reused' | 'spare';

export type MintStep =
  | 'reusing'
  | 'resuming'
  | 'adopting'
  | 'restoring'
  | 'refreshing'
  | 'creating'
  | 'booting';

export type SandboxState = 'active' | 'suspended' | 'snapshotted' | 'none';

export type OnMintStep = (step: MintStep) => void;

export type TurnSandboxSource = SandboxSource | 'none' | 'failed';

export type TeardownReason =
  | 'quiet'
  | 'archived'
  | 'error'
  | 'restart'
  | 'thread-deleted'
  | 'preempted'
  | 'inherited'
  | 'finished'
  | 'suspended';

export type SandboxGoneReason = TeardownReason | 'lost';

export type LeaseEvent =
  | { readonly kind: 'waiting'; readonly ahead: number }
  | { readonly kind: 'step'; readonly step: MintStep }
  | { readonly kind: 'connecting' }
  | {
      readonly kind: 'ready';
      readonly sandbox: string;
      readonly source: SandboxSource;
    }
  | { readonly kind: 'failed'; readonly error: string }
  | { readonly kind: 'lost'; readonly sandbox: string; readonly error: string };

export interface ThreadExecutorHooks {
  onSandbox(name: string, pod?: string): void;
  onSandboxSuspended?(name: string | null, snapshotId?: string | null): void;
  onSandboxGone(reason: SandboxGoneReason): void;
}

export interface TurnIdentityContext {
  readonly identity: ResolvedTurnIdentity;
  readonly githubPolicy?: GithubPolicy;
  readonly siteAccess?: SiteAccessPolicy;
  readonly enginePolicy?: EngineAccessPolicy;
}

export interface TurnLeaseOptions {
  readonly privateOwner?: () => Promise<boolean>;
  onEvent(event: LeaseEvent): void;
  signal: AbortSignal;
  turnContext?: TurnIdentityContext;
}

export interface TurnLeaseSummary {
  source: TurnSandboxSource;
  sandbox: string | null;
  stamped: boolean;
  meter: SandboxMeter | null;
}

export interface TurnLease {
  warm(): Promise<void>;
  finish(): Promise<TurnLeaseSummary>;
  abandon(): Promise<void>;
}

export interface EphemeralSandboxOptions {
  readonly parentRef: ThreadRef;
  readonly subagentId: string;
  readonly profile: Profile;
  readonly turnContext?: TurnIdentityContext;
  readonly signal?: AbortSignal;
  readonly onEvent?: (event: LeaseEvent) => void;
}

export interface EphemeralSandboxHandle {
  readonly sandboxName: string;
  readonly env: ExecutionEnv;
  envFor(cwd: string): ExecutionEnv;
  close(): Promise<void>;
}

export interface ThreadExecutor {
  readonly env: ExecutionEnv;
  envFor?(cwd: string): ExecutionEnv;
  beginTurn(options: TurnLeaseOptions, profile?: Profile): TurnLease;
}

export interface Executor {
  thread(
    ref: ThreadRef,
    hooks: ThreadExecutorHooks,
    profile: Profile,
  ): ThreadExecutor;
  ephemeralSandbox?(
    options: EphemeralSandboxOptions,
  ): Promise<EphemeralSandboxHandle>;
  release(ref: ThreadRef, reason: TeardownReason): Promise<void>;
  suspend?(ref: ThreadRef): Promise<'suspended' | 'snapshotted' | 'none'>;
  deleteThreadSnapshots?(key: string): Promise<void>;
  ensureSpares(): Promise<void>;
  start(): Promise<readonly ThreadRef[]>;
  shutdown(): Promise<void>;
}

export interface GitAuthor {
  readonly name: string;
  readonly email: string;
}

export interface TokenSource {
  readonly author?: GitAuthor | null;
  token(): Promise<{ token: string }>;
  repositoryToken?(
    names: readonly string[],
    access: RepositoryAccess,
  ): Promise<{ token: string }>;
  scopedToken?(
    repo: string,
    permissions: Readonly<Record<string, string>>,
  ): Promise<{ token: string; expiresAt: number }>;
  listRepositories?(opts?: {
    readonly refresh?: boolean;
  }): Promise<readonly DiscoveredRepo[]>;
  revoke(token: string): Promise<void>;
}

export interface KubeExecutorDeps {
  profiles?: ReadonlyMap<string, Profile>;
  defaultProfile?: () => string;
  kube: Kube;
  tokenKube?: Kube;
  tokenNamespace?: string;
  clusterName?: string;
  reconcileThreads?: boolean;
  config: SandboxConfig;
  image: SandboxImage;
  guildId: string;
  capacity?: () => number | null;
  shape?: () => SandboxShape;
  skills?: (profile: Profile) => readonly Skill[];
  log: Log;
  clock?: Clock;
  metrics?: ExecutorInstruments;
  snapshots?: SnapshotStore;
  objects?: SnapshotObjectStore;
  threadStore?: ThreadStore;
  onDetachedSnapshot?: (key: string, id: string | null) => void;
  checkpoint?: (key: string, text: string) => Promise<void>;
  githubApp?: TokenSource | null;
  kthxSites?: KthxSitesClient | null;
  kthxApiUrl?: string | null;
  credentialTtlMs?: number;
  githubAllowedRepos?: readonly string[];
  clusterCa?: string | null;
  sshKey?: string | null;
  talosconfig?: string | null;
  ttlMs?: number;
  readyTimeoutMs?: number;
  goneTimeoutMs?: number;
  maxSubagentSandboxes?: number;
}

export type MintResult = 'ok' | 'mint-failed' | 'connect-failed';

export interface MintSample {
  source: SandboxSource;
  mintMs?: number | null;
}

export type ExecutorConnectResult = 'ok' | 'superseded' | 'mismatch' | 'failed';

export interface ExecutorConnectSample {
  reconnect: boolean;
  execOpenMs?: number | null;
  connectMs?: number | null;
}

export type ExecutorCallResult =
  'ok' | 'error' | 'aborted' | 'deadline' | 'lost';

export type ExecutorDropReason =
  'closed' | 'unresponsive' | 'deadline' | 'abort-grace';

export interface ExecutorInstruments {
  sandboxesLive(count: number): void;
  sandboxWaiters(count: number, lane: Lane): void;
  spares(ready: number, wanted: number): void;
  minted(result: MintResult, sample?: MintSample): void;
  executorConnected(
    result: ExecutorConnectResult,
    sample: ExecutorConnectSample,
  ): void;
  executorCall(method: string, result: ExecutorCallResult, ms: number): void;
  executorDropped(reason: ExecutorDropReason): void;
  crewBrokerDecision?(sample: import('./crew-shadow.ts').CrewSample): void;
  githubTokenMinted(result: string): void;
  githubTokenStamped(result: string): void;
  teardown(reason: TeardownReason): void;
  turnSandbox(source: TurnSandboxSource): void;
  snapshotOp?(
    op: 'capture' | 'restore' | 'delete' | 'suspend' | 'resume',
    result: 'ok' | 'error',
    bytes?: number,
  ): void;
}
