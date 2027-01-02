import { createHash } from 'node:crypto';
import { z } from 'zod';
import type {
  KthxConfig,
  KthxGcpConfig,
  SandboxConfig,
  SwitchboardConfig,
  VaultConfig,
} from './config.ts';
import {
  KUBECONFIG_PATH,
  kubeAccount,
  REPOSITORY_CREDENTIALS_PATH,
  TOKEN_PATH,
} from './credentials.ts';
import { AGENT_HOME, WORKSPACE } from './lease.ts';
import type { Profile } from './profiles.ts';

export const HARNESS_CONTAINER = 'harness';
export const SANDBOXD_REST_PORT = 8080;
export const SANDBOXD_GRPC_PORT = 9090;
export const SANDBOXD_TOKEN_SECRET = 'crew-sandboxd-token';
export const SANDBOXD_TOKEN_FILE = '/home/agent/.mate-broker-token';

import type { KubeObject } from './kube.ts';
export const SANDBOX_API = 'agents.x-k8s.io/v1beta1';
export const EXTENSIONS_API = 'extensions.agents.x-k8s.io/v1beta1';
export const IMAGE_ANNOTATION = 'lolwtf.ca/image';
export const SHAPE_LABEL = 'lolwtf.ca/shape';
export const WORKSPACE_LABEL = 'lolwtf.ca/workspace';
export const EPHEMERAL_PVC_LABEL = 'lolwtf.ca/ephemeral-pvc';
export const PERSISTENT_VOLUME_ANNOTATION = 'lolwtf.ca/volumes';
export const EGRESS_BANDWIDTH_ANNOTATION = 'kubernetes.io/egress-bandwidth';
export const EGRESS_BANDWIDTH_META_ANNOTATION = 'lolwtf.ca/egress-bandwidth';
export const RUNC = 'runc';

export interface SandboxShape {
  readonly runtime: string;
  readonly cpuRequest: string;
  readonly cpuLimit: string | null;
  readonly memoryRequest: string;
  readonly memoryLimit: string;
  readonly scratchLimit: string | null;
}

export const DEFAULT_SHAPE: SandboxShape = {
  runtime: RUNC,
  cpuRequest: '250m',
  cpuLimit: '2',
  memoryRequest: '512Mi',
  memoryLimit: '4Gi',
  scratchLimit: '20Gi',
};

const CPU = /^(\d+(\.\d+)?|\d+m)$/;
const BYTES = /^\d+(Ki|Mi|Gi|Ti)?$/;
const BINARY: Record<string, number> = {
  '': 1,
  Ki: 2 ** 10,
  Mi: 2 ** 20,
  Gi: 2 ** 30,
  Ti: 2 ** 40,
};

export function cpuMillis(quantity: string): number {
  return quantity.endsWith('m')
    ? Number(quantity.slice(0, -1))
    : Math.round(Number(quantity) * 1000);
}

export function bytesOf(quantity: string): number {
  const match = /^(\d+)(Ki|Mi|Gi|Ti)?$/.exec(quantity);
  if (!match) return Number.NaN;
  return Number(match[1]) * (BINARY[match[2] ?? ''] ?? 1);
}

const cpu = z.string().trim().regex(CPU, 'a CPU quantity such as 250m or 2');
const bytes = z
  .string()
  .trim()
  .regex(BYTES, 'a memory quantity such as 512Mi or 4Gi');

export const SandboxShapeSchema = z
  .strictObject({
    runtime: z
      .string()
      .trim()
      .regex(/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/, 'a RuntimeClass name or runc'),
    cpuRequest: cpu,
    cpuLimit: cpu.nullable(),
    memoryRequest: bytes,
    memoryLimit: bytes,
    scratchLimit: bytes.nullable(),
  })
  .refine(
    (s) =>
      s.cpuLimit === null || cpuMillis(s.cpuRequest) <= cpuMillis(s.cpuLimit),
    { message: 'the CPU request is above its limit', path: ['cpuRequest'] },
  )
  .refine((s) => bytesOf(s.memoryRequest) <= bytesOf(s.memoryLimit), {
    message: 'the memory request is above its limit',
    path: ['memoryRequest'],
  })
  .refine((s) => cpuMillis(s.cpuRequest) > 0 && bytesOf(s.memoryRequest) > 0, {
    message: 'requests must be above zero',
    path: ['cpuRequest'],
  });

export function shapeKey(shape: SandboxShape): string {
  const canonical = JSON.stringify([
    shape.runtime,
    shape.cpuRequest,
    shape.cpuLimit,
    shape.memoryRequest,
    shape.memoryLimit,
    shape.scratchLimit,
  ]);
  return createHash('sha256').update(canonical).digest('hex').slice(0, 12);
}

export function runtimesFor(config: Pick<SandboxConfig, 'runtimeClasses'>) {
  return [RUNC, ...config.runtimeClasses.filter((name) => name !== RUNC)];
}

export function usableShape(
  shape: SandboxShape,
  runtimes: readonly string[],
): SandboxShape {
  return runtimes.includes(shape.runtime) ? shape : { ...shape, runtime: RUNC };
}

function shapeResources(shape: SandboxShape): Record<string, unknown> {
  return {
    requests: { cpu: shape.cpuRequest, memory: shape.memoryRequest },
    limits: {
      ...(shape.cpuLimit === null ? {} : { cpu: shape.cpuLimit }),
      memory: shape.memoryLimit,
    },
  };
}

function scratch(shape: SandboxShape): Record<string, string> {
  return shape.scratchLimit === null ? {} : { sizeLimit: shape.scratchLimit };
}

export const CHECKOUT_CONTAINER = 'checkout';
export const AGENT_UID = 1337;
const GIT_HTTPS_USER = 'x-access-token';
const CHECKOUT_DEPTH = 50;
const TOKEN_FILE_ENV = 'MATE_GITHUB_TOKEN_FILE';
const TOKEN_FILE = `${AGENT_HOME}/${TOKEN_PATH}`;
const KUBECONFIG_FILE = `${AGENT_HOME}/${KUBECONFIG_PATH}`;
const CREDENTIAL_KEY = 'credential.https://github.com.helper';
const CREDENTIAL_HELPER = `!f() { test "$1" = get || exit 0; if [ -n "$MATE_TOKEN_BROKER_URL" ]; then exec /usr/local/bin/git-credential-crew "$@"; fi; t=$(cat "$${TOKEN_FILE_ENV}" 2>/dev/null) || exit 1; test -n "$t" || exit 1; printf "username=${GIT_HTTPS_USER}\\npassword=%s\\n" "$t"; }; f`;

const CHECKOUT_SCRIPT = `set -e
workspace=$1
depth=$2
ref=$3
repo=$4
mirror=$5
marker="$workspace/.git/mate-checkout-complete"
if [ -f "$marker" ]; then exit 0; fi
if [ -n "$mirror" ]; then
  if timeout 60 git clone --depth "$depth" --branch "$ref" "$mirror" "$workspace"; then
    git -C "$workspace" remote set-url origin "$repo"
    : > "$marker"
    echo "mate-checkout: cloned $ref from the mirror"
    exit 0
  fi
  echo "mate-checkout: the mirror failed, cloning $ref from $repo" >&2
fi
git clone --depth "$depth" --branch "$ref" "$repo" "$workspace"
: > "$marker"`;

const CONTAINER_SECURITY = {
  allowPrivilegeEscalation: false,
  capabilities: { drop: ['ALL'] },
  runAsNonRoot: true,
  runAsUser: AGENT_UID,
  seccompProfile: { type: 'RuntimeDefault' },
};

function pullPolicy(image: string): string {
  return image.includes('@sha256:') ? 'IfNotPresent' : 'Always';
}

const SCOPED_CREDENTIAL_HELPER = `!f() { test "$1" = get || exit 0; if [ -n "$MATE_TOKEN_BROKER_URL" ]; then exec /usr/local/bin/git-credential-crew "$@"; fi; exec git credential-store --file=${AGENT_HOME}/${REPOSITORY_CREDENTIALS_PATH} "$@"; }; f`;

export function gitEnv(
  github: boolean,
  scoped = false,
): { name: string; value: string }[] {
  const settings: [string, string][] = [['safe.directory', WORKSPACE]];
  if (scoped) {
    settings.push(
      [CREDENTIAL_KEY, ''],
      ['credential.https://github.com.useHttpPath', 'true'],
      [CREDENTIAL_KEY, SCOPED_CREDENTIAL_HELPER],
      ['http.https://github.com.followRedirects', 'false'],
    );
  } else if (github) {
    settings.push(
      [CREDENTIAL_KEY, ''],
      ['credential.https://github.com.useHttpPath', 'true'],
      [CREDENTIAL_KEY, CREDENTIAL_HELPER],
    );
  }
  return [
    { name: 'GIT_CONFIG_COUNT', value: String(settings.length) },
    ...settings.flatMap(([key, value], index) => [
      { name: `GIT_CONFIG_KEY_${index}`, value: key },
      { name: `GIT_CONFIG_VALUE_${index}`, value },
    ]),
    ...(github || scoped ? [{ name: 'GIT_TERMINAL_PROMPT', value: '0' }] : []),
    ...(github && !scoped ? [{ name: TOKEN_FILE_ENV, value: TOKEN_FILE }] : []),
  ];
}

function connectEnv(vault: VaultConfig): Record<string, unknown>[] {
  return [
    { name: 'OP_CONNECT_HOST', value: vault.connectHost },
    {
      name: 'OP_CONNECT_TOKEN',
      valueFrom: {
        secretKeyRef: {
          name: vault.connectSecret,
          key: 'OP_CONNECT_TOKEN',
          optional: true,
        },
      },
    },
  ];
}

function kthxEnv(kthx: KthxConfig): Record<string, unknown>[] {
  return [
    ...(kthx.origin ? [{ name: 'KTHX_ORIGIN', value: kthx.origin }] : []),
    ...(kthx.apiUrl ? [{ name: 'KTHX_API_URL', value: kthx.apiUrl }] : []),
    ...(!kthx.apiUrl && kthx.gcp
      ? [
          {
            name: 'GOOGLE_APPLICATION_CREDENTIALS',
            value: `${KTHX_GCP_DIR}/${KTHX_GCP_CREDENTIALS}`,
          },
        ]
      : []),
  ];
}

const KTHX_GCP_DIR = '/var/run/kthx';
const KTHX_GCP_CREDENTIALS = 'gcp-credentials.json';
const KTHX_GCP_TOKEN = 'gcp-token';
const KTHX_GCP_VOLUME = 'kthx-gcp';
const KTHX_GCP_TOKEN_SECONDS = 3600;

function kthxGcpVolume(gcp: KthxGcpConfig): Record<string, unknown> {
  return {
    name: KTHX_GCP_VOLUME,
    projected: {
      sources: [
        {
          serviceAccountToken: {
            audience: gcp.audience,
            expirationSeconds: KTHX_GCP_TOKEN_SECONDS,
            path: KTHX_GCP_TOKEN,
          },
        },
        {
          configMap: {
            name: gcp.credentialsConfigMap,
            items: [{ key: KTHX_GCP_CREDENTIALS, path: KTHX_GCP_CREDENTIALS }],
          },
        },
      ],
    },
  };
}

function switchboardEnv(
  switchboard: SwitchboardConfig,
): Record<string, unknown>[] {
  const token = (key: string) => ({
    name: key,
    valueFrom: {
      secretKeyRef: { name: switchboard.secret, key, optional: true },
    },
  });
  return [
    { name: 'SWITCHBOARD_URL', value: switchboard.url },
    token('SWITCHBOARD_RING_TOKEN'),
    token('SWITCHBOARD_MISSION_TOKEN'),
    token('SWITCHBOARD_PERSONA_TOKEN'),
  ];
}

function cacheEnv(
  config: SandboxConfig,
  profile: Profile,
): { name: string; value: string }[] {
  const cache = config.cache;
  const turboApi =
    profile.sandbox.network === 'mate-sandbox'
      ? (cache?.turboApi ?? null)
      : (cache?.turboReadOnlyApi ?? null);
  return [
    { name: 'BUN_INSTALL_CACHE_DIR', value: `${WORKSPACE}/.cache/bun` },
    { name: 'TURBO_TELEMETRY_DISABLED', value: '1' },
    ...(cache?.npmRegistry
      ? [{ name: 'NPM_CONFIG_REGISTRY', value: cache.npmRegistry }]
      : []),
    ...(turboApi
      ? [
          { name: 'TURBO_API', value: turboApi },
          { name: 'TURBO_TEAM', value: cache?.turboTeam ?? 'infra' },
          { name: 'TURBO_TOKEN', value: cache?.turboToken ?? 'crew-local' },
        ]
      : []),
    ...(cache?.testDatabaseUrl
      ? [
          { name: 'DATABASE_URL', value: cache.testDatabaseUrl },
          { name: 'MATE_TEST_DATABASE_URL', value: cache.testDatabaseUrl },
          { name: 'PI_STORE_TEST_DATABASE_URL', value: cache.testDatabaseUrl },
        ]
      : []),
  ];
}

export interface WorkerDeclaration {
  name: string;
  namespace: string;
  labels: Record<string, string>;
  config: SandboxConfig;
  image: string;
  profile: Profile;
  shape: SandboxShape;
  brokerUrl?: string;
  tokenSecretName?: string;
}

export function persistentVolumesFor(
  config: SandboxConfig,
  profile: Profile,
): boolean {
  return (
    profile.mode === 'interactive' && Boolean(config.snapshots?.storageClass)
  );
}

export function workerTemplate(declaration: WorkerDeclaration): KubeObject<{
  podTemplate: {
    metadata: {
      labels: Record<string, string>;
      annotations?: Record<string, string>;
    };
    spec: Record<string, unknown>;
  };
  networkPolicyManagement: 'Unmanaged';
  envVarsInjectionPolicy: 'Disallowed';
  volumeClaimTemplatesPolicy?: 'Disallowed';
  persistentVolumeClaimRetentionPolicy?: { whenDeleted: 'Retain' | 'Delete' };
  volumeClaimTemplates?: Record<string, unknown>[];
}> {
  const {
    name,
    namespace,
    labels,
    config,
    image,
    profile,
    shape,
    brokerUrl,
    tokenSecretName = SANDBOXD_TOKEN_SECRET,
  } = declaration;
  const { grants } = profile;
  const gcp = grants.kthxSites && !config.kthx.apiUrl ? config.kthx.gcp : null;
  const snapshots = config.snapshots;
  const egressBandwidth = config.egressBandwidth ?? null;
  const persistent = persistentVolumesFor(config, profile);
  const volumeTag =
    persistent && snapshots?.storageClass
      ? `${snapshots.storageClass}:${snapshots.homeSize}:${snapshots.workspaceSize}`
      : 'emptyDir';
  return {
    apiVersion: EXTENSIONS_API,
    kind: 'SandboxTemplate',
    metadata: {
      name,
      namespace,
      labels,
      annotations: {
        [SHAPE_LABEL]: shapeKey(shape),
        [IMAGE_ANNOTATION]: image,
        [PERSISTENT_VOLUME_ANNOTATION]: volumeTag,
        ...(egressBandwidth
          ? { [EGRESS_BANDWIDTH_META_ANNOTATION]: egressBandwidth }
          : {}),
      },
    },
    spec: {
      networkPolicyManagement: 'Unmanaged',
      envVarsInjectionPolicy: 'Disallowed',
      ...(persistent && snapshots?.storageClass
        ? {
            volumeClaimTemplatesPolicy: 'Disallowed' as const,
            persistentVolumeClaimRetentionPolicy: {
              whenDeleted: 'Retain' as const,
            },
            volumeClaimTemplates: [
              {
                metadata: {
                  name: 'home',
                  labels: {
                    ...labels,
                    [SHAPE_LABEL]: shapeKey(shape),
                    [EPHEMERAL_PVC_LABEL]: 'true',
                  },
                },
                spec: {
                  accessModes: ['ReadWriteOnce'],
                  storageClassName: snapshots.storageClass,
                  resources: { requests: { storage: snapshots.homeSize } },
                },
              },
              {
                metadata: {
                  name: 'workspace',
                  labels: {
                    ...labels,
                    [SHAPE_LABEL]: shapeKey(shape),
                    [EPHEMERAL_PVC_LABEL]: 'true',
                  },
                },
                spec: {
                  accessModes: ['ReadWriteOnce'],
                  storageClassName: snapshots.storageClass,
                  resources: { requests: { storage: snapshots.workspaceSize } },
                },
              },
            ],
          }
        : {}),
      podTemplate: {
        metadata: {
          labels: { ...labels, [SHAPE_LABEL]: shapeKey(shape) },
          ...(egressBandwidth
            ? {
                annotations: {
                  [EGRESS_BANDWIDTH_ANNOTATION]: egressBandwidth,
                },
              }
            : {}),
        },
        spec: {
          ...(shape.runtime === RUNC
            ? {}
            : { runtimeClassName: shape.runtime }),
          affinity: {
            nodeAffinity: {
              requiredDuringSchedulingIgnoredDuringExecution: {
                nodeSelectorTerms: [
                  {
                    matchExpressions: [
                      {
                        key: 'node-role.kubernetes.io/control-plane',
                        operator: 'DoesNotExist',
                      },
                      ...(config.nodeLabel === null
                        ? []
                        : [
                            {
                              key: config.nodeLabel.key,
                              operator: 'In',
                              values: [config.nodeLabel.value],
                            },
                          ]),
                    ],
                  },
                ],
              },
            },
          },
          ...(config.nodeLabel === null
            ? {}
            : {
                tolerations: [
                  {
                    key: config.nodeLabel.key,
                    operator: 'Equal',
                    value: config.nodeLabel.value,
                    effect: 'NoSchedule',
                  },
                ],
              }),
          restartPolicy: 'Always',
          ...(gcp ? { serviceAccountName: gcp.serviceAccount } : {}),
          automountServiceAccountToken: false,
          enableServiceLinks: false,
          securityContext: {
            runAsNonRoot: true,
            runAsUser: AGENT_UID,
            runAsGroup: AGENT_UID,
            fsGroup: AGENT_UID,
            seccompProfile: { type: 'RuntimeDefault' },
          },
          initContainers: profile.workspace
            ? []
            : [
                {
                  name: CHECKOUT_CONTAINER,
                  image,
                  imagePullPolicy: pullPolicy(image),
                  command: [
                    '/bin/sh',
                    '-c',
                    CHECKOUT_SCRIPT,
                    'mate-checkout',
                    WORKSPACE,
                    String(CHECKOUT_DEPTH),
                    config.checkoutRef,
                    config.checkoutRepo,
                    config.checkoutMirror ?? '',
                  ],
                  env: gitEnv(false),
                  volumeMounts: [{ name: 'workspace', mountPath: WORKSPACE }],
                  securityContext: CONTAINER_SECURITY,
                  resources: {
                    requests: { cpu: '100m', memory: '128Mi' },
                    limits: { memory: '512Mi' },
                  },
                },
              ],
          containers: [
            {
              name: HARNESS_CONTAINER,
              image,
              imagePullPolicy: pullPolicy(image),
              command: [
                '/usr/bin/tini',
                '--',
                '/usr/local/bin/sandboxd',
                '--listen-host=0.0.0.0',
                `--rest-port=${SANDBOXD_REST_PORT}`,
                `--grpc-port=${SANDBOXD_GRPC_PORT}`,
                '--root-dir=/',
                '--auth-token-file=/var/run/sandboxd/token',
              ],
              ports: [
                {
                  name: 'rest',
                  containerPort: SANDBOXD_REST_PORT,
                  protocol: 'TCP',
                },
                {
                  name: 'grpc',
                  containerPort: SANDBOXD_GRPC_PORT,
                  protocol: 'TCP',
                },
              ],
              readinessProbe: {
                httpGet: { path: '/v1/health', port: SANDBOXD_REST_PORT },
                initialDelaySeconds: 1,
                periodSeconds: 5,
              },
              env: [
                ...(brokerUrl
                  ? [
                      { name: 'MATE_TOKEN_BROKER_URL', value: brokerUrl },
                      {
                        name: 'MATE_TOKEN_BROKER_SECRET_FILE',
                        value: SANDBOXD_TOKEN_FILE,
                      },
                    ]
                  : []),
                ...(config.vault && grants.vault
                  ? connectEnv(config.vault)
                  : []),
                ...(grants.kthxSites ? kthxEnv(config.kthx) : []),
                ...(config.switchboard && grants.switchboard
                  ? switchboardEnv(config.switchboard)
                  : []),
                ...gitEnv(
                  config.github && grants.github,
                  Boolean(profile.workspace),
                ),
                ...(kubeAccount(config, grants.kube)
                  ? [{ name: 'KUBECONFIG', value: KUBECONFIG_FILE }]
                  : []),
                ...cacheEnv(config, profile),
              ],
              volumeMounts: [
                { name: 'home', mountPath: AGENT_HOME },
                { name: 'workspace', mountPath: WORKSPACE },
                {
                  name: 'sandboxd-token',
                  mountPath: '/var/run/sandboxd',
                  readOnly: true,
                },
                ...(gcp
                  ? [
                      {
                        name: KTHX_GCP_VOLUME,
                        mountPath: KTHX_GCP_DIR,
                        readOnly: true,
                      },
                    ]
                  : []),
              ],
              securityContext: CONTAINER_SECURITY,
              resources: shapeResources(shape),
            },
          ],
          volumes: [
            ...(persistent
              ? []
              : [
                  { name: 'home', emptyDir: scratch(shape) },
                  { name: 'workspace', emptyDir: scratch(shape) },
                ]),
            {
              name: 'sandboxd-token',
              secret: { secretName: tokenSecretName, optional: true },
            },
            ...(gcp ? [kthxGcpVolume(gcp)] : []),
          ],
        },
      },
    },
  };
}
