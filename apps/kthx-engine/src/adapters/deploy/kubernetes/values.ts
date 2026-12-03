import {
  artifactAddress,
  type DatastoreAttachment,
  type DesiredState,
} from '../../../domain/desired-state.ts';
import {
  appNamespaceFor,
  type KubernetesConnection,
} from '../../../domain/target.ts';

export const VALUES_CONTRACT = '5';

export const VALUE_CLASSES = {
  app: 'engine',
  platform: 'operator',
  shared: 'both',
} as const;

export type ValueClass = keyof typeof VALUE_CLASSES;

export interface ValuesIssue {
  readonly path: string;
  readonly message: string;
}

export function operatorValuesIssues(
  values: Record<string, unknown> | undefined,
): readonly ValuesIssue[] {
  if (values === undefined) return [];
  const issues: ValuesIssue[] = [];
  for (const key of Object.keys(values)) {
    if (!Object.hasOwn(VALUE_CLASSES, key)) {
      issues.push({
        path: key,
        message: `the App chart has no ${key} values`,
      });
      continue;
    }
    if (VALUE_CLASSES[key as ValueClass] === 'engine') {
      issues.push({
        path: key,
        message: `${key} values are the engine's to write, not an operator's`,
      });
    }
  }
  return issues;
}

interface SecretEnvValue {
  name: string;
  secretName: string;
  remote: { key: string; version: string };
}

export type DatastoreValue =
  | { name: string; secretName: string; secretKey: string }
  | { name: string; remoteSecretName: string; secretKey: string }
  | { name: string; value: string };

export interface AppValues {
  name: string;
  component: string;
  kind: DesiredState['kind'];
  image: string;
  port: number;
  expose: boolean;
  reach: DesiredState['reach'];
  auth: DesiredState['auth'];
  schedule: string;
  command: string[];
  args: string[];
  deployId: string;
  artifactDigest: string;
  hostnames: string[];
  secretEnv: SecretEnvValue[];
  datastores: DatastoreValue[];
}

export interface ChartValues {
  app: AppValues;
  shared: Record<string, unknown>;
  [key: string]: unknown;
}

export function configSecretName(desired: DesiredState): string {
  return `${desired.app}-${desired.component}`;
}

export function imageReference(
  desired: DesiredState,
  reachable: readonly string[] = [],
): string | null {
  return artifactAddress(desired.artifact, reachable);
}

function exposes(desired: DesiredState): boolean {
  return (
    desired.kind === 'website' ||
    (desired.kind === 'service' && desired.expose === true)
  );
}

export function routed(desired: DesiredState): boolean {
  return exposes(desired) && desired.reach !== 'none';
}

export function appValues(
  desired: DesiredState,
  image: string,
  releaseNamespace: string,
): AppValues {
  return {
    name: desired.app,
    component: desired.component,
    kind: desired.kind,
    image,
    port: 8080,
    expose: exposes(desired),
    reach: desired.reach,
    auth: desired.auth,
    schedule: desired.schedule ?? '',
    command: [...(desired.command ?? [])],
    args: [...(desired.args ?? [])],
    deployId: desired.deploy,
    artifactDigest: desired.artifact.digest,
    hostnames: [
      desired.hostname.canonical,
      ...(desired.hostname.vanity === undefined
        ? []
        : [desired.hostname.vanity]),
    ],
    secretEnv: desired.config.map((entry) => ({
      name: entry.name,
      secretName: configSecretName(desired),
      remote: { key: entry.secret.key, version: entry.secret.version },
    })),
    datastores: (desired.datastores ?? []).map((attachment) =>
      datastoreValue(attachment, releaseNamespace),
    ),
  };
}

function datastoreValue(
  attachment: DatastoreAttachment,
  releaseNamespace: string,
): DatastoreValue {
  const SECRET = 'secret://';
  if (!attachment.connection.startsWith(SECRET)) {
    return { name: attachment.name, value: attachment.connection };
  }
  const path = attachment.connection.slice(SECRET.length);
  const separator = path.indexOf('/');
  const namespace = path.slice(0, separator);
  const secretName = path.slice(separator + 1);
  return namespace === releaseNamespace
    ? { name: attachment.name, secretName, secretKey: 'uri' }
    : { name: attachment.name, remoteSecretName: secretName, secretKey: 'uri' };
}

export function chartValues(
  desired: DesiredState,
  connection: KubernetesConnection,
  image: string,
): ChartValues {
  const operator = connection.chartValues ?? {};
  const shared = {
    ...((operator.shared as Record<string, unknown> | undefined) ?? {}),
    ...(hasResources(desired) ? { resources: resources(desired) } : {}),
  };

  return {
    ...operator,
    app: appValues(desired, image, appNamespaceFor(connection, desired.app)),
    shared,
  };
}

function hasResources(desired: DesiredState): boolean {
  const { cpu, memory } = desired.requirements.resources;
  return cpu !== undefined || memory !== undefined;
}

function resources(desired: DesiredState): Record<string, unknown> {
  const { cpu, memory } = desired.requirements.resources;
  return {
    requests: {
      ...(cpu === undefined ? {} : { cpu }),
      ...(memory === undefined ? {} : { memory }),
    },
  };
}
