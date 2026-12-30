import type { FederationConfig } from '@repo/archive/federation';
import { loadDeploymentFederation } from '@repo/archive/federation-credential';
import { engineEnvVar, readEnv } from './env.ts';
import {
  type ClusterAnchor,
  type InstallationConfig,
  installationConfigSchema,
} from './installation.schema.ts';
import {
  type AuthoredManifest,
  externalMcpAppsSchema,
  type InstallationManifest,
  installationManifestSchema,
  type TargetSeed,
  type VesselSeed,
} from './manifest.schema.ts';

export const INSTALLATION_PATH_VAR = engineEnvVar(
  'KTHX_ENGINE_INSTALLATION_PATH',
);
export const HOSTNAME_VAR = engineEnvVar('KTHX_ENGINE_HOSTNAME');
export const PUBLIC_HOSTNAME_VAR = engineEnvVar('KTHX_ENGINE_PUBLIC_HOSTNAME');
export const RESERVED_HOSTNAMES_VAR = engineEnvVar(
  'KTHX_ENGINE_RESERVED_HOSTNAMES',
);
export const EXTERNAL_MCP_APPS_VAR = engineEnvVar(
  'KTHX_ENGINE_EXTERNAL_MCP_APPS',
);
export const VERSION_VAR = engineEnvVar('KTHX_ENGINE_VERSION');

export const UNSERVED_HOSTNAME = 'spindrift.example.com';

export const DEFAULT_APP_CHART = 'oci://ghcr.io/kthx/charts/kthx-app';
export const DEFAULT_ZERO_CONFIG_FRONTEND =
  'ghcr.io/railwayapp/railpack-frontend:v0.35.0';
export const DEFAULT_GITHUB_WEB_URL = 'https://github.com';
export const DEFAULT_GITHUB_API_URL = 'https://api.github.com';
export const DEFAULT_BINAUTHZ_ENDPOINT =
  'https://binaryauthorization.googleapis.com';
export const DEFAULT_IN_CLUSTER_API_SERVER = 'https://kubernetes.default.svc';
export const DEFAULT_VERIFIER = 'ghcr.io/kthx/verifier';

const SERVICE_ACCOUNT_PROJECT =
  /@([a-z][a-z0-9-]{5,29})\.iam\.gserviceaccount\.com/;

export class ManifestError extends Error {
  override readonly name = 'ManifestError';
}

type Env = Record<string, string | undefined>;

export interface ClusterConnectorPolicy {
  readonly name: string;
  readonly apiServer: string;
  readonly namespace: string;
  readonly appNamespace: string;
  readonly datastoreNamespace: string;
  readonly tunnelHostname?: string;
  readonly logHistorySeconds?: number;
  readonly externalAuth?: {
    readonly name: string;
    readonly namespace: string;
    readonly port: number;
  };
}

export interface InstallationPolicy {
  readonly clusters: ReadonlyMap<string, ClusterConnectorPolicy>;
  readonly gcpRegion: string | null;
  readonly gcpArtifactsProject: string | null;
  readonly gcpSourceBucketExplicit: boolean;
  readonly gcpRegistryExplicit: boolean;
  readonly gcpSignerExplicit: boolean;
  readonly gcpAttestorExplicit: boolean;
  readonly cloudflareEnabled: boolean;
  readonly cloudflareAccountExplicit: boolean;
  readonly vercelEnabled: boolean;
  readonly vercelTeamExplicit: boolean;
  readonly dnsZoneOverrides: ReadonlyMap<
    string,
    readonly ('private' | 'public')[]
  >;
  readonly targetOrder: readonly string[];
}

export function inferProjectFromFederation(
  federation: FederationConfig | null,
): string | null {
  const url = federation?.impersonationUrl;
  if (!url) return null;
  return SERVICE_ACCOUNT_PROJECT.exec(url)?.[1] ?? null;
}

export function parseInstallationConfig(
  document: string,
  source: string,
): InstallationConfig {
  let parsed: unknown;
  try {
    parsed = Bun.YAML.parse(document);
  } catch (cause) {
    throw new ManifestError(
      `${source}: not valid YAML: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }
  const result = installationConfigSchema.safeParse(parsed);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => {
        const path = issue.path.join('.');
        return `  ${path === '' ? '(root)' : path}: ${issue.message}`;
      })
      .join('\n');
    throw new ManifestError(
      `${source}: invalid installation configuration\n${issues}`,
    );
  }
  return result.data;
}

export function buildPolicyFromConfig(
  config: InstallationConfig,
  federation: FederationConfig | null = null,
): InstallationPolicy {
  const controlPlane =
    config.clusters.find((c) => c.controlPlane) ?? config.clusters[0]!;
  const clusters = new Map<string, ClusterConnectorPolicy>();
  for (const cluster of config.clusters) {
    const apiServer =
      cluster.apiServer ??
      (cluster === controlPlane ? DEFAULT_IN_CLUSTER_API_SERVER : '');
    if (!apiServer) {
      throw new ManifestError(
        `cluster ${cluster.name}: apiServer is required for non-control-plane clusters`,
      );
    }
    clusters.set(cluster.name, {
      name: cluster.name,
      apiServer,
      namespace: cluster.namespace,
      appNamespace: cluster.appNamespace,
      datastoreNamespace: cluster.datastoreNamespace,
      ...(cluster.tunnelHostname === undefined
        ? {}
        : { tunnelHostname: cluster.tunnelHostname }),
      ...(cluster.logHistorySeconds === undefined
        ? {}
        : { logHistorySeconds: cluster.logHistorySeconds }),
      ...(cluster.externalAuth === undefined
        ? {}
        : { externalAuth: cluster.externalAuth }),
    });
  }
  const inferredProject = inferProjectFromFederation(federation);
  const gcpProject = config.gcp?.project ?? inferredProject;
  const gcpArtifactsProject = config.gcp?.artifactsProject ?? gcpProject;
  const dnsZoneOverrides = new Map<string, readonly ('private' | 'public')[]>();
  for (const zone of config.dns?.zones ?? []) {
    dnsZoneOverrides.set(zone.name, zone.reaches);
  }
  return {
    clusters,
    gcpRegion: config.gcp?.region ?? null,
    gcpArtifactsProject: gcpArtifactsProject ?? null,
    gcpSourceBucketExplicit: config.gcp?.sourceBucket !== undefined,
    gcpRegistryExplicit: config.supplyChain?.registry !== undefined,
    gcpSignerExplicit:
      config.supplyChain?.signer !== undefined ||
      config.gcp?.signer !== undefined,
    gcpAttestorExplicit:
      config.supplyChain?.attestor !== undefined ||
      config.gcp?.attestor !== undefined,
    cloudflareEnabled: Boolean(config.cloudflare),
    cloudflareAccountExplicit:
      typeof config.cloudflare === 'object' &&
      config.cloudflare.account !== undefined,
    vercelEnabled: Boolean(config.vercel),
    vercelTeamExplicit:
      typeof config.vercel === 'object' && config.vercel.team !== undefined,
    dnsZoneOverrides,
    targetOrder: config.policy?.targetOrder ?? [],
  };
}

export function compileInstallationConfig(
  config: InstallationConfig,
  options: {
    readonly env?: Env;
    readonly federation?: FederationConfig | null;
  } = {},
): AuthoredManifest {
  const env = options.env ?? Bun.env;
  const federation = options.federation ?? null;
  const controlPlane =
    config.clusters.find((c) => c.controlPlane) ?? config.clusters[0]!;

  const vessels: VesselSeed[] = [];
  const targets: TargetSeed[] = [];

  for (const cluster of config.clusters) {
    const apiServer =
      cluster.apiServer ??
      (cluster === controlPlane ? DEFAULT_IN_CLUSTER_API_SERVER : undefined);
    if (apiServer === undefined) {
      throw new ManifestError(
        `cluster ${cluster.name}: apiServer is required for non-control-plane clusters`,
      );
    }
    vessels.push({
      name: cluster.name,
      kind: 'cluster',
      location: { apiServer },
      ...(cluster.servedHosts === undefined
        ? {}
        : { servedHosts: cluster.servedHosts }),
      ...(cluster.reachableRegistries === undefined
        ? {}
        : { reachableRegistries: cluster.reachableRegistries }),
    });
    const reaches: ('none' | 'private' | 'public')[] = [
      'none',
      'private',
      ...(cluster.tunnelHostname ? (['public'] as const) : []),
    ];
    targets.push({
      vessel: cluster.name,
      adapter: 'kubernetes',
      reaches,
      authReaches: cluster.externalAuth ? ['private'] : [],
      connection: {
        namespace: cluster.namespace,
        appNamespace: cluster.appNamespace,
        datastoreNamespace: cluster.datastoreNamespace,
        delivery: {
          flavour: 'flux-helmrelease',
          namespace: cluster.namespace,
          sourceRef: { name: 'kthx-app', namespace: cluster.namespace },
        },
        ...(cluster.logHistorySeconds === undefined
          ? {}
          : { logHistorySeconds: cluster.logHistorySeconds }),
        chartValues: initialClusterChartValues(cluster),
      },
    });
  }

  let homeVesselName = controlPlane.name;
  let sourceBucket = `${config.name}-source`;
  let signer =
    config.supplyChain?.signer ??
    config.gcp?.signer ??
    'gcpkms://projects/unconfigured/locations/global/keyRings/keys/cryptoKeys/signer';
  let attestor = config.supplyChain?.attestor ?? config.gcp?.attestor;

  if (config.gcp !== undefined) {
    const inferredProject = inferProjectFromFederation(federation);
    const project =
      config.gcp.project ?? inferredProject ?? config.gcp.name ?? 'gcp';
    const vesselName = config.gcp.name ?? project;
    const artifactsProject = config.gcp.artifactsProject ?? project;
    sourceBucket = config.gcp.sourceBucket ?? `${project}-kthx-engine-source`;
    signer =
      config.supplyChain?.signer ??
      config.gcp.signer ??
      `gcpkms://projects/${artifactsProject}/locations/${config.gcp.region}/keyRings/keys/cryptoKeys/signer`;
    attestor =
      config.supplyChain?.attestor ??
      config.gcp.attestor ??
      `projects/${artifactsProject}/attestors/provenance`;
    homeVesselName = vesselName;

    vessels.push({
      name: vesselName,
      kind: 'gcp-project',
      location: {
        project,
        ...(config.gcp.network === undefined
          ? {}
          : {
              network: {
                name: config.gcp.network,
                region: config.gcp.region,
              },
            }),
      },
      ...(config.gcp.servedHosts === undefined
        ? {}
        : { servedHosts: config.gcp.servedHosts }),
      ...(config.gcp.reachableRegistries === undefined
        ? {}
        : { reachableRegistries: config.gcp.reachableRegistries }),
      shared: {
        sourceBucket,
        artifactsProject,
        secretStoreContainer: project,
      },
    });
    targets.push({
      vessel: vesselName,
      adapter: 'cloudrun',
      connection: {
        region: config.gcp.region,
        policyEndpoint: config.gcp.policyEndpoint ?? DEFAULT_BINAUTHZ_ENDPOINT,
        ...(config.gcp.endpoint === undefined
          ? {}
          : { endpoint: config.gcp.endpoint }),
        ...(config.gcp.serviceAccount === undefined
          ? {}
          : { serviceAccount: config.gcp.serviceAccount }),
        ...(config.gcp.logHistorySeconds === undefined
          ? {}
          : { logHistorySeconds: config.gcp.logHistorySeconds }),
      },
    });
    targets.push({
      vessel: vesselName,
      adapter: 'static',
      connection: {
        ...(config.gcp.hostingEndpoint === undefined
          ? {}
          : { endpoint: config.gcp.hostingEndpoint }),
      },
    });
  } else {
    const first = vessels[0]!;
    first.shared = {
      sourceBucket,
      artifactsProject: config.name,
      secretStoreContainer: config.name,
    };
  }

  if (config.vercel) {
    const vercelCfg = typeof config.vercel === 'object' ? config.vercel : {};
    const team =
      vercelCfg.team ?? readEnv(env, 'KTHX_ENGINE_VERCEL_TEAM')?.trim();
    const vesselName = vercelCfg.name ?? team ?? 'vercel';
    vessels.push({
      name: vesselName,
      kind: 'vercel-team',
      ...(team ? { location: { team } } : {}),
      ...(vercelCfg.servedHosts === undefined
        ? {}
        : { servedHosts: vercelCfg.servedHosts }),
    });
    targets.push({
      vessel: vesselName,
      adapter: 'vercel',
      connection: {
        ...(vercelCfg.endpoint === undefined
          ? {}
          : { endpoint: vercelCfg.endpoint }),
      },
    });
  }

  if (config.cloudflare) {
    const cfCfg =
      typeof config.cloudflare === 'object' ? config.cloudflare : {};
    const vesselName = cfCfg.name ?? 'cloudflare';
    vessels.push({
      name: vesselName,
      kind: 'cloudflare-account',
      ...(cfCfg.account
        ? {
            location: {
              account: cfCfg.account,
              ...(cfCfg.endpoint === undefined
                ? {}
                : { endpoint: cfCfg.endpoint }),
            },
          }
        : {}),
      ...(cfCfg.servedHosts === undefined
        ? {}
        : { servedHosts: cfCfg.servedHosts }),
    });
    targets.push({
      vessel: vesselName,
      adapter: 'cloudflare-pages',
      connection: {
        ...(cfCfg.endpoint === undefined ? {} : { endpoint: cfCfg.endpoint }),
      },
    });
  }

  const orderedTargets = orderTargets(targets, config.policy?.targetOrder);
  const hooksHost = env.KTHX_HOOKS_HOSTNAME?.trim();
  const webhookUrl = hooksHost ? `https://${hooksHost}/github` : undefined;
  const fallbackZone =
    readEnv(env, 'KTHX_ENGINE_KTHX_ZONE')?.trim() || 'kthx.dev';
  const zones = config.dns?.zones ?? [
    { name: fallbackZone, reaches: ['public'] },
  ];
  const owner = config.github?.accounts?.[0];
  const registries =
    config.supplyChain?.registry ??
    (config.gcp
      ? [
          `${config.gcp.region}-docker.pkg.dev/${config.gcp.artifactsProject ?? config.gcp.project ?? 'gcp'}/i`,
        ]
      : [owner ? `ghcr.io/${owner}` : 'ghcr.io/kthx']);

  return validateManifest(
    {
      installation: {
        name: config.name,
        controlPlaneVessel: controlPlane.name,
        homeVessel: homeVesselName,
      },
      dns: { zones },
      sources: { buckets: [sourceBucket] },
      charts: { app: config.charts?.app ?? DEFAULT_APP_CHART },
      supplyChain: {
        registry: registries,
        verifier: config.supplyChain?.verifier ?? DEFAULT_VERIFIER,
        signer,
        ...(attestor === undefined ? {} : { attestor }),
      },
      github: {
        webBaseUrl: DEFAULT_GITHUB_WEB_URL,
        apiBaseUrl: DEFAULT_GITHUB_API_URL,
        buildWorkflow: config.github?.buildWorkflow ?? null,
        ...(config.github?.appSlug === undefined
          ? {}
          : { appSlug: config.github.appSlug }),
        ...(config.github?.accounts === undefined
          ? {}
          : { accounts: config.github.accounts }),
        ...(webhookUrl === undefined ? {} : { webhookUrl }),
      },
      build: {
        routes: config.build.routes,
        zeroConfigFrontend:
          config.build.zeroConfigFrontend ?? DEFAULT_ZERO_CONFIG_FRONTEND,
      },
      secretStore: {
        adapter: 'gcp-secret-manager',
      },
      vessels,
      targets: orderedTargets,
    },
    'compiled installation configuration',
  );
}

function initialClusterChartValues(
  cluster: ClusterAnchor,
): Record<string, unknown> {
  return {
    platform: {
      ...(cluster.externalAuth === undefined
        ? {}
        : {
            externalAuth: cluster.externalAuth,
            networkPolicy: {
              allowedNamespaces:
                cluster.externalAuth.namespace === cluster.namespace
                  ? []
                  : [cluster.externalAuth.namespace],
            },
          }),
      dns: {
        privateAddress: '',
        tunnelHostname: cluster.tunnelHostname ?? '',
      },
    },
  };
}

function orderTargets(
  targets: TargetSeed[],
  targetOrder: readonly string[] | undefined,
): TargetSeed[] {
  if (!targetOrder || targetOrder.length === 0) return targets;
  const rank = new Map(targetOrder.map((key, index) => [key, index]));
  return [...targets].sort((a, b) => {
    const left =
      rank.get(`${a.vessel}/${a.adapter}`) ?? Number.MAX_SAFE_INTEGER;
    const right =
      rank.get(`${b.vessel}/${b.adapter}`) ?? Number.MAX_SAFE_INTEGER;
    return left - right;
  });
}

export function parseManifest(
  document: string,
  source: string,
): AuthoredManifest {
  let parsed: unknown;
  try {
    parsed = Bun.YAML.parse(document);
  } catch (cause) {
    throw new ManifestError(
      `${source}: not valid YAML: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }
  return validateManifest(parsed, source);
}

export function validateManifest(
  manifest: unknown,
  source: string,
): AuthoredManifest {
  const result = installationManifestSchema.safeParse(
    stripLegacyManifestFields(manifest),
  );
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => {
        const path = issue.path.join('.');
        return `  ${path === '' ? '(root)' : path}: ${issue.message}`;
      })
      .join('\n');
    throw new ManifestError(
      `${source}: invalid installation manifest\n${issues}`,
    );
  }
  return result.data;
}

function stripLegacyManifestFields(value: unknown): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return value;
  }
  const doc = value as Record<string, unknown>;
  const { auth: _auth, ...rest } = doc;
  const inst =
    doc.installation !== null && typeof doc.installation === 'object'
      ? (() => {
          const { disconnectedMcpHosts: _d, ...instRest } =
            doc.installation as Record<string, unknown>;
          return instRest;
        })()
      : doc.installation;
  const github =
    doc.github !== null && typeof doc.github === 'object'
      ? (() => {
          const { infrastructureRepository: _r, ...ghRest } =
            doc.github as Record<string, unknown>;
          return ghRest;
        })()
      : doc.github;
  const vessels = Array.isArray(doc.vessels)
    ? doc.vessels.map((vessel) => {
        if (vessel === null || typeof vessel !== 'object') return vessel;
        const { terraformRoot: _tf, ...vesselRest } = vessel as Record<
          string,
          unknown
        >;
        return vesselRest;
      })
    : doc.vessels;
  return {
    ...rest,
    ...(inst === undefined ? {} : { installation: inst }),
    ...(github === undefined ? {} : { github }),
    ...(vessels === undefined ? {} : { vessels }),
  };
}

function externalMcpApps(env: Env) {
  const raw = readEnv(env, EXTERNAL_MCP_APPS_VAR)?.trim();
  if (!raw) return {};
  try {
    return { externalMcpApps: externalMcpAppsSchema.parse(JSON.parse(raw)) };
  } catch {
    throw new ManifestError(
      `${EXTERNAL_MCP_APPS_VAR} must be a JSON list of app, host and access records`,
    );
  }
}

export async function resolveManifest(
  manifest: AuthoredManifest,
  env: Env = Bun.env,
): Promise<InstallationManifest> {
  return {
    ...manifest,
    cloud: { federation: await loadDeploymentFederation(env) },
    controlPlane: {
      hostname: readEnv(env, HOSTNAME_VAR)?.trim() || UNSERVED_HOSTNAME,
      publicHostname:
        readEnv(env, PUBLIC_HOSTNAME_VAR)?.trim().toLowerCase() || null,
      reservedHostnames: (readEnv(env, RESERVED_HOSTNAMES_VAR) ?? '')
        .split(',')
        .flatMap((host) => host.trim().toLowerCase() || []),
      ...externalMcpApps(env),
      version: readEnv(env, VERSION_VAR)?.trim() || null,
    },
  };
}

export type {
  AuthoredManifest,
  InstallationManifest,
} from './manifest.schema.ts';
