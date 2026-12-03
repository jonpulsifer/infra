import type { TargetAdapter } from '../../config/manifest.schema.ts';
import type { TargetInspection } from '../../domain/capabilities.ts';
import type { ArtifactType, DesiredState } from '../../domain/desired-state.ts';
import type {
  AdapterConnection,
  KubernetesDeliveryFlavour,
} from '../../domain/target.ts';

export interface DeployTarget {
  readonly vessel: string;
  readonly adapter: TargetAdapter;
  readonly connection: AdapterConnection;
}

export type DeployRef = string;

export const DEPLOY_PHASES = [
  'PENDING',
  'APPLYING',
  'WAITING',
  'LIVE',
  'FAILED',
] as const;

export type DeployPhase = (typeof DEPLOY_PHASES)[number];

export type TerminalPhase = Extract<DeployPhase, 'LIVE' | 'FAILED'>;

export const FAILURE_REASONS = [
  'BUILD_FAILED',
  'ARTIFACT_UNAVAILABLE',
  'REJECTED',
  'STARTUP_FAILED',
  'UNHEALTHY',
  'TIMEOUT',
  'TARGET_UNREACHABLE',
  'INTERNAL',
] as const;

export type FailureReason = (typeof FAILURE_REASONS)[number];

export const BLAMES = ['developer', 'platform'] as const;

export type Blame = (typeof BLAMES)[number];

export const BLAME = {
  BUILD_FAILED: 'developer',
  ARTIFACT_UNAVAILABLE: 'platform',
  REJECTED: 'developer',
  STARTUP_FAILED: 'developer',
  UNHEALTHY: 'developer',
  TIMEOUT: null,
  TARGET_UNREACHABLE: 'platform',
  INTERNAL: 'platform',
} as const satisfies Record<FailureReason, Blame | null>;

export function blameFor(reason: FailureReason): Blame | null {
  return BLAME[reason];
}

function unreachable(value: never): never {
  throw new Error(`unhandled failure reason: ${String(value)}`);
}

export function reasonCovers(reason: FailureReason): string {
  switch (reason) {
    case 'BUILD_FAILED':
      return 'compile error, failed build step';
    case 'ARTIFACT_UNAVAILABLE':
      return 'image pull failure, registry auth, missing object';
    case 'REJECTED':
      return 'admission webhook, invalid spec, quota, org policy';
    case 'STARTUP_FAILED':
      return 'crash loop, exits non-zero, revision will not start';
    case 'UNHEALTHY':
      return 'readiness never passed';
    case 'TIMEOUT':
      return 'no terminal state within budget';
    case 'TARGET_UNREACHABLE':
      return 'credentials expired, cluster down, API unreachable';
    case 'INTERNAL':
      return 'adapter bug';
    default:
      return unreachable(reason);
  }
}

export type DeployEvent =
  | {
      type: 'log';
      at: Date;
      line: string;
      resource?: string;
    }
  | {
      type: 'status';
      at: Date;
      phase: DeployPhase;
      resource?: string;
      reason?: FailureReason;
      blame?: Blame | null;
      detail?: string;
    };

export type DeployVerdict =
  | {
      phase: 'LIVE';
      ref: DeployRef;
      url?: string;
      address?: {
        readonly recordType: 'CNAME';
        readonly target: string;
        readonly proxied: boolean;
      };
    }
  | {
      phase: 'FAILED';
      ref?: DeployRef;
      reason: FailureReason;
      detail?: string;
      debug?: unknown;
    };

export interface ObservedState {
  ref: DeployRef;
  phase: DeployPhase;
  artifactDigest: string;
  reason?: FailureReason;
  detail?: string;
  debug?: unknown;
  schedule?: string | null;
}

export interface RuntimeLogSubject {
  readonly app: string;
  readonly component: string;
  readonly execution?: string;
}

export interface JobExecution {
  readonly name: string;
  readonly outcome: 'passed' | 'failed' | 'running';
  readonly startedAt: Date | null;
  readonly detail?: string;
}

export interface RunOptions {
  readonly env?: Readonly<Record<string, string>>;
}

export type StartedRun =
  | { readonly kind: 'started'; readonly execution: JobExecution }
  | { readonly kind: 'none'; readonly because: string };

export type Restarted =
  | {
      readonly kind: 'restarted';
      readonly detail: string;
    }
  | { readonly kind: 'none'; readonly because: string };

export const RESTART_STAMP = 'kthx.dev/restarted-at';

export type JobRuns =
  | {
      readonly kind: 'executions';
      readonly executions: readonly JobExecution[];
    }
  | { readonly kind: 'none'; readonly because: string };

export interface RuntimeLogEntry {
  readonly cursor: string;
  readonly at: Date;
  readonly line: string;
  readonly replica: string;
  readonly deployId?: string;
}

export interface RuntimeLogTailOptions {
  readonly after?: string;
  readonly limit?: number;
}

export type RuntimeLogPage =
  | {
      readonly kind: 'stream';
      readonly entries: readonly RuntimeLogEntry[];
      readonly cursor: string | null;
      readonly reach: number;
    }
  | {
      readonly kind: 'none';
      readonly because: string;
    };

export interface ClusterProbe {
  readonly reachable: boolean;
  readonly because?: string;
  readonly deliveryFlavours: readonly KubernetesDeliveryFlavour[];
  readonly namespaces: readonly string[];
  readonly chartSources: readonly { name: string; namespace: string }[];
  readonly secretStores: readonly string[];
  readonly gateways: readonly {
    name: string;
    namespace: string;
    address: string | null;
  }[];
}

export interface DeployAdapter {
  readonly adapter: TargetAdapter;

  readonly artifactTypes: readonly ArtifactType[];

  apply(
    target: DeployTarget,
    desired: DesiredState,
  ): AsyncGenerator<DeployEvent, DeployVerdict, void>;

  observe(target: DeployTarget, ref: DeployRef): Promise<ObservedState | null>;

  destroy(target: DeployTarget, ref: DeployRef): Promise<void>;

  sweepApp?(target: DeployTarget, app: string): Promise<void>;

  run(
    target: DeployTarget,
    ref: DeployRef,
    options?: RunOptions,
  ): Promise<StartedRun>;

  restart(target: DeployTarget, ref: DeployRef): Promise<Restarted>;

  executions(
    target: DeployTarget,
    ref: DeployRef,
    limit?: number,
  ): Promise<JobRuns>;

  tail(
    target: DeployTarget,
    subject: RuntimeLogSubject,
    options?: RuntimeLogTailOptions,
  ): Promise<RuntimeLogPage>;

  inspect(target: DeployTarget): Promise<TargetInspection>;

  probe?(apiServer: string): Promise<ClusterProbe>;
}
