import type { FailureReason } from '../contract.ts';
import type { KubernetesObject } from './api.ts';
import { chartSourceKind, OCI_REPOSITORY } from './flux-helmrelease.ts';
import type { DeliveryStatus } from './status.ts';

export const APPLICATION = {
  apiVersion: 'argoproj.io/v1alpha1',
  kind: 'Application',
  plural: 'applications',
} as const;

const OCI_SCHEME = 'oci://';

export function argoRepository(reference: string): string {
  return reference.startsWith(OCI_SCHEME)
    ? reference.slice(OCI_SCHEME.length)
    : reference;
}

export function argoChartRef(chart: string): {
  readonly repository: string;
  readonly chart: string;
} {
  const reference = argoRepository(chart);
  const at = reference.lastIndexOf('/');
  return at === -1
    ? { repository: '', chart: reference }
    : { repository: reference.slice(0, at), chart: reference.slice(at + 1) };
}

export interface ApplicationSpec {
  name: string;
  namespace: string;
  destinationNamespace: string;
  server: string;
  project: string;
  repoUrl: string;
  revision: string;
  chart: string;
  labels: Record<string, string>;
  values: Record<string, unknown>;
  namespaceMetadata: Record<string, string>;
}

export function argoApplication(spec: ApplicationSpec): KubernetesObject {
  return {
    apiVersion: APPLICATION.apiVersion,
    kind: APPLICATION.kind,
    metadata: {
      name: spec.name,
      namespace: spec.namespace,
      labels: spec.labels,
    },
    spec: {
      project: spec.project,
      destination: {
        server: spec.server,
        namespace: spec.destinationNamespace,
      },
      source: {
        repoURL: argoRepository(spec.repoUrl),
        targetRevision: spec.revision,
        ...(chartSourceKind(spec.chart) === OCI_REPOSITORY
          ? { chart: argoChartRef(spec.chart).chart }
          : { path: spec.chart }),
        helm: {
          releaseName: spec.name,
          valuesObject: spec.values,
        },
      },
      syncPolicy: {
        automated: { prune: true, selfHeal: true },
        ...(Object.keys(spec.namespaceMetadata).length === 0
          ? {}
          : {
              syncOptions: ['CreateNamespace=true'],
              managedNamespaceMetadata: { labels: spec.namespaceMetadata },
            }),
      },
    },
  };
}

interface ApplicationStatus {
  sync?: { status?: string };
  health?: { status?: string; message?: string };
  operationState?: { phase?: string; message?: string };
  conditions?: { type?: string; message?: string }[];
}

const CONDITION_REASONS: Record<string, FailureReason> = {
  ComparisonError: 'REJECTED',
  InvalidSpecError: 'REJECTED',
  SyncError: 'REJECTED',
  UnknownError: 'INTERNAL',
};

export function applicationStatus(object: KubernetesObject): DeliveryStatus {
  const status = object.status as ApplicationStatus | undefined;

  if (status === undefined || status.health?.status === undefined) {
    return { phase: 'APPLYING' };
  }

  const failing = (status.conditions ?? []).find(
    (condition) =>
      condition.type !== undefined &&
      CONDITION_REASONS[condition.type] !== undefined,
  );
  if (failing !== undefined) {
    return {
      phase: 'FAILED',
      reason: CONDITION_REASONS[failing.type as string],
      detail: failing.message,
      debug: { conditions: status.conditions },
    };
  }

  const operation = status.operationState?.phase;
  if (operation === 'Failed' || operation === 'Error') {
    return {
      phase: 'FAILED',
      detail: status.operationState?.message,
      debug: { operationState: status.operationState },
    };
  }

  switch (status.health.status) {
    case 'Healthy':
      return status.sync?.status === 'Synced'
        ? { phase: 'LIVE', detail: status.health.message }
        : { phase: 'WAITING', detail: status.health.message };
    case 'Degraded':
      return {
        phase: 'FAILED',
        detail: status.health.message,
        debug: { health: status.health },
      };
    case 'Missing':
    case 'Progressing':
    case 'Suspended':
      return { phase: 'WAITING', detail: status.health.message };
    default:
      return { phase: 'WAITING', detail: status.health.message };
  }
}

export function applicationValues(
  object: KubernetesObject,
): Record<string, unknown> {
  const spec = object.spec as
    | { source?: { helm?: { valuesObject?: Record<string, unknown> } } }
    | undefined;
  return spec?.source?.helm?.valuesObject ?? {};
}
