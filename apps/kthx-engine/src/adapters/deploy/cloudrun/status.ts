import type { DeployPhase, FailureReason } from '../contract.ts';

export interface CloudRunConditions {
  readonly terminalCondition?: CloudRunCondition;
  readonly conditions?: readonly CloudRunCondition[];
}

export interface CloudRunTaskTemplate {
  readonly containers?: readonly { readonly image?: string }[];
}

export interface CloudRunWorkload extends CloudRunConditions {
  readonly uri?: string;
  readonly template?: CloudRunTaskTemplate & {
    readonly template?: CloudRunTaskTemplate;
  };
}

export interface CloudRunCondition {
  readonly type?: string;
  readonly state?: string;
  readonly message?: string;
  readonly reason?: string;
  readonly revisionReason?: string;
  readonly executionReason?: string;
}

export interface CloudRunStatus {
  phase: DeployPhase;
  reason?: FailureReason;
  detail?: string;
  debug?: unknown;
}

const REASONS: Readonly<Record<string, FailureReason>> = {
  CONTAINER_MISSING: 'ARTIFACT_UNAVAILABLE',
  CONTAINER_IMAGE_UNAUTHORIZED: 'ARTIFACT_UNAVAILABLE',
  CONTAINER_IMAGE_AUTHORIZATION_CHECK_FAILED: 'ARTIFACT_UNAVAILABLE',
  CONTAINER_PERMISSION_DENIED: 'ARTIFACT_UNAVAILABLE',

  PROGRESS_DEADLINE_EXCEEDED: 'TIMEOUT',

  HEALTH_CHECK_CONTAINER_ERROR: 'UNHEALTHY',

  ENCRYPTION_KEY_PERMISSION_DENIED: 'REJECTED',
  ACTIVE_REVISION_LIMIT_REACHED: 'REJECTED',
  MIN_INSTANCES_NOT_PROVISIONED: 'REJECTED',
};

const SUCCEEDED = 'CONDITION_SUCCEEDED';
const FAILED = 'CONDITION_FAILED';

export function cloudRunStatus(service: CloudRunConditions): CloudRunStatus {
  const terminal = service.terminalCondition;
  if (terminal === undefined) {
    return { phase: 'WAITING' };
  }

  if (terminal.state === SUCCEEDED) return { phase: 'LIVE' };

  if (terminal.state !== FAILED) {
    return {
      phase: 'WAITING',
      ...(terminal.message === undefined ? {} : { detail: terminal.message }),
    };
  }

  const stated =
    terminal.revisionReason ?? terminal.executionReason ?? terminal.reason;
  const mapped = stated === undefined ? undefined : REASONS[stated];
  const failing = failingCondition(service);

  return {
    phase: 'FAILED',
    reason: mapped ?? 'STARTUP_FAILED',
    detail:
      terminal.message ??
      failing?.message ??
      (stated === undefined
        ? 'the runtime reported the rollout failed and gave no reason'
        : `the runtime reported ${stated}`),
    debug: {
      terminalCondition: terminal,
      ...(failing === undefined ? {} : { condition: failing }),
    },
  };
}

function failingCondition(
  service: CloudRunConditions,
): CloudRunCondition | undefined {
  return (service.conditions ?? []).find(
    (condition) => condition.state === FAILED,
  );
}

export function servingDigest(workload: CloudRunWorkload): string {
  const template = workload.template?.template ?? workload.template;
  const image = template?.containers?.[0]?.image ?? '';
  const at = image.lastIndexOf('@');
  return at === -1 ? '' : image.slice(at + 1);
}
