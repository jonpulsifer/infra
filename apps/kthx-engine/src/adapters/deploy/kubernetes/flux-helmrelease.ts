import type { FailureReason } from '../contract.ts';
import type { KubernetesObject } from './api.ts';
import type { DeliveryStatus } from './status.ts';

export const HELM_RELEASE = {
  apiVersion: 'helm.toolkit.fluxcd.io/v2',
  kind: 'HelmRelease',
  plural: 'helmreleases',
} as const;

export const GIT_REPOSITORY = {
  apiVersion: 'source.toolkit.fluxcd.io/v1',
  kind: 'GitRepository',
  plural: 'gitrepositories',
} as const;

export const OCI_REPOSITORY = {
  apiVersion: 'source.toolkit.fluxcd.io/v1',
  kind: 'OCIRepository',
  plural: 'ocirepositories',
} as const;

export function chartSourceKind(
  chart: string,
): typeof GIT_REPOSITORY | typeof OCI_REPOSITORY {
  return chart.startsWith('oci://') ? OCI_REPOSITORY : GIT_REPOSITORY;
}

export interface HelmReleaseSpec {
  name: string;
  namespace: string;
  targetNamespace: string;
  chart: string;
  sourceRef: { name: string; namespace: string };
  labels: Record<string, string>;
  values: Record<string, unknown>;
  timeout?: string;
}

export function helmRelease(spec: HelmReleaseSpec): KubernetesObject {
  const source = chartSourceKind(spec.chart);
  const sourceRef = {
    kind: source.kind,
    name: spec.sourceRef.name,
    namespace: spec.sourceRef.namespace,
  };
  return {
    apiVersion: HELM_RELEASE.apiVersion,
    kind: HELM_RELEASE.kind,
    metadata: {
      name: spec.name,
      namespace: spec.namespace,
      labels: spec.labels,
    },
    spec: {
      interval: '10m',
      releaseName: spec.name,
      targetNamespace: spec.targetNamespace,
      storageNamespace: spec.targetNamespace,
      ...(source === OCI_REPOSITORY
        ? { chartRef: sourceRef }
        : {
            chart: {
              spec: {
                chart: spec.chart,
                reconcileStrategy: 'Revision',
                sourceRef,
              },
            },
          }),
      ...(spec.timeout === undefined ? {} : { timeout: spec.timeout }),
      install: { remediation: { retries: 0, remediateLastFailure: true } },
      upgrade: {
        remediation: {
          retries: 0,
          remediateLastFailure: true,
          strategy: 'rollback',
        },
      },
      values: spec.values,
    },
  };
}

interface Condition {
  type: string;
  status: 'True' | 'False' | 'Unknown';
  reason?: string;
  message?: string;
}

function conditions(object: KubernetesObject): Condition[] {
  const status = object.status as { conditions?: Condition[] } | undefined;
  return status?.conditions ?? [];
}

function condition(object: KubernetesObject, type: string): Condition | null {
  return conditions(object).find((entry) => entry.type === type) ?? null;
}

const REASONS: Record<string, FailureReason> = {
  ArtifactFailed: 'ARTIFACT_UNAVAILABLE',
  ChartPullFailed: 'ARTIFACT_UNAVAILABLE',
  SourceNotReady: 'ARTIFACT_UNAVAILABLE',
  DependencyNotReady: 'ARTIFACT_UNAVAILABLE',
  InvalidChartReference: 'ARTIFACT_UNAVAILABLE',
  ValuesError: 'REJECTED',
  InvalidSpec: 'REJECTED',
  ReconciliationFailed: 'REJECTED',
};

export function helmReleaseStatus(object: KubernetesObject): DeliveryStatus {
  const ready = condition(object, 'Ready');
  const generation = (object.metadata as { generation?: number }).generation;
  const observed = (
    object.status as { observedGeneration?: number } | undefined
  )?.observedGeneration;

  if (ready === null || (generation !== undefined && observed !== generation)) {
    return { phase: 'APPLYING', detail: ready?.message };
  }

  if (ready.status === 'True') {
    return { phase: 'LIVE', detail: ready.message };
  }

  const stalled = condition(object, 'Stalled');
  const terminal =
    stalled?.status === 'True' || ready.reason === 'RetriesExceeded';
  if (!terminal) {
    return { phase: 'WAITING', detail: ready.message };
  }

  const reason = ready.reason === undefined ? undefined : REASONS[ready.reason];
  return {
    phase: 'FAILED',
    reason,
    detail: ready.message,
    debug: { conditions: conditions(object) },
  };
}

export function helmReleaseValues(
  object: KubernetesObject,
): Record<string, unknown> {
  const spec = object.spec as { values?: Record<string, unknown> } | undefined;
  return spec?.values ?? {};
}
