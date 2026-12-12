import type { ExecutionEnv } from '@earendil-works/pi-durable/env';
import type { Clock } from './clock.ts';
import type { SandboxConfig } from './config.ts';
import type { Kube } from './kube.ts';
import type { Log } from './log.ts';
import type { Lane, Profile } from './profiles.ts';
import type { SandboxImage } from './sandbox-image.ts';
import type { SandboxShape } from './sandbox-shape.ts';
import type { ThreadRef } from './surface.ts';
import type { SandboxMeter } from './turn-meter.ts';

export const WORKSPACE = '/workspace';
export const AGENT_HOME = '/home/agent';
export const TTL_MS = 2 * 60 * 60_000;
export const SANDBOX_CARD_ID = 'sandbox';
export const HANDS_LABEL = 'lolwtf.ca/hands';
export const ABANDON_BUDGET_MS = 3_000;
export const START_BUDGET_MS = 30_000;

export type SandboxSource = 'fresh' | 'reused' | 'spare';

export type MintStep =
  | 'reusing'
  | 'adopting'
  | 'refreshing'
  | 'creating'
  | 'booting';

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
  | 'finished';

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

export interface ThreadHandsHooks {
  onSandbox(name: string): void;
  onSandboxGone(reason: SandboxGoneReason): void;
}

export interface TurnLeaseOptions {
  onEvent(event: LeaseEvent): void;
  signal: AbortSignal;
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

export interface ThreadHands {
  readonly env: ExecutionEnv;
  beginTurn(options: TurnLeaseOptions): TurnLease;
}

export interface Hands {
  thread(
    ref: ThreadRef,
    hooks: ThreadHandsHooks,
    profile: Profile,
  ): ThreadHands;
  release(ref: ThreadRef, reason: TeardownReason): Promise<void>;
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
  revoke(token: string): Promise<void>;
}

export interface KubeHandsDeps {
  kube: Kube;
  config: SandboxConfig;
  image: SandboxImage;
  guildId: string;
  capacity?: () => number | null;
  shape?: () => SandboxShape;
  log: Log;
  clock?: Clock;
  metrics?: HandsInstruments;
  githubApp?: TokenSource | null;
  clusterCa?: string | null;
  sshKey?: string | null;
  talosconfig?: string | null;
  ttlMs?: number;
  readyTimeoutMs?: number;
  goneTimeoutMs?: number;
}

export type MintResult = 'ok' | 'mint-failed' | 'connect-failed';

export interface MintSample {
  source: SandboxSource;
  mintMs?: number | null;
}

export type HandsConnectResult = 'ok' | 'superseded' | 'mismatch' | 'failed';

export interface HandsConnectSample {
  reconnect: boolean;
  execOpenMs?: number | null;
  connectMs?: number | null;
}

export type HandsCallResult = 'ok' | 'error' | 'aborted' | 'deadline' | 'lost';

export type HandsDropReason =
  | 'closed'
  | 'unresponsive'
  | 'deadline'
  | 'abort-grace';

export interface HandsInstruments {
  sandboxesLive(count: number): void;
  sandboxWaiters(count: number, lane: Lane): void;
  spares(ready: number, wanted: number): void;
  minted(result: MintResult, sample?: MintSample): void;
  handsConnected(result: HandsConnectResult, sample: HandsConnectSample): void;
  handsCall(method: string, result: HandsCallResult, ms: number): void;
  handsDropped(reason: HandsDropReason): void;
  githubTokenMinted(result: string): void;
  githubTokenStamped(result: string): void;
  teardown(reason: TeardownReason): void;
  turnSandbox(source: TurnSandboxSource): void;
}
