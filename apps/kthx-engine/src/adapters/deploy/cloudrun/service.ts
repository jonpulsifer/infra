import type {
  Auth,
  ConfigEntry,
  DesiredState,
  Reach,
} from '../../../domain/desired-state.ts';
import { workloadName } from '../../../domain/workload-name.ts';

export const INGRESS = {
  all: 'INGRESS_TRAFFIC_ALL',
  internalOnly: 'INGRESS_TRAFFIC_INTERNAL_ONLY',
} as const;

export const CONTAINER_PORT = 8080;

export interface CloudRunRenderContext {
  readonly project: string;
  readonly image: string;
  readonly serviceAccount: string | null;
  readonly useProjectAdmissionPolicy: boolean;
}

export function ingressFor(reach: Reach): string {
  return reach === 'none' ? INGRESS.internalOnly : INGRESS.all;
}

export function allowsUnauthenticated(reach: Reach, auth: Auth): boolean {
  return reach === 'public' && auth === 'none';
}

export function cloudRunService(
  desired: DesiredState,
  context: CloudRunRenderContext,
): Record<string, unknown> {
  const labels = workloadLabels(desired);

  return {
    labels,
    ingress: ingressFor(desired.reach),
    invokerIamDisabled: allowsUnauthenticated(desired.reach, desired.auth),
    ...(context.useProjectAdmissionPolicy
      ? { binaryAuthorization: { useDefault: true } }
      : {}),
    template: {
      labels: { ...labels, 'kthx-engine-deploy': desired.deploy },
      ...(context.serviceAccount === null
        ? {}
        : { serviceAccount: context.serviceAccount }),
      containers: [
        {
          ...workloadContainer(desired, context),
          ports: [{ containerPort: CONTAINER_PORT }],
        },
      ],
    },
  };
}

export function workloadLabels(desired: DesiredState): Record<string, string> {
  return {
    'kthx-engine-managed': 'true',
    'kthx-engine-app': desired.app,
    'kthx-engine-component': desired.component,
  };
}

export function workloadContainer(
  desired: DesiredState,
  context: CloudRunRenderContext,
): Record<string, unknown> {
  const limits = resourceLimits(desired);
  return {
    image: context.image,
    ...(desired.command === undefined ? {} : { command: [...desired.command] }),
    ...(desired.args === undefined ? {} : { args: [...desired.args] }),
    env: environment(desired.config, context.project),
    ...(limits === null ? {} : { resources: { limits } }),
  };
}

function environment(
  config: readonly ConfigEntry[],
  project: string,
): readonly Record<string, unknown>[] {
  return config.map((entry) => ({
    name: entry.name,
    valueSource: {
      secretKeyRef: {
        secret: `projects/${project}/secrets/${entry.secret.key}`,
        version: entry.secret.version,
      },
    },
  }));
}

function resourceLimits(desired: DesiredState): Record<string, string> | null {
  const limits: Record<string, string> = {};
  if (desired.requirements.resources.cpu !== undefined) {
    limits.cpu = desired.requirements.resources.cpu;
  }
  if (desired.requirements.resources.memory !== undefined) {
    limits.memory = desired.requirements.resources.memory;
  }
  return Object.keys(limits).length === 0 ? null : limits;
}

export interface InvokerPolicy {
  readonly policy: {
    readonly bindings: readonly {
      readonly role: string;
      readonly members: readonly string[];
    }[];
  };
}

export const CLOSED_INVOKER_POLICY: InvokerPolicy = {
  policy: { bindings: [] },
};

const WORKLOAD_ID_LIMIT = 63;

export function workloadId(desired: DesiredState): string {
  return workloadName(desired, WORKLOAD_ID_LIMIT);
}
