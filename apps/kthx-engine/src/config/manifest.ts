import { loadDeploymentFederation } from '@repo/archive/federation-credential';
import { engineEnvVar, readEnv } from './env.ts';
import {
  type AuthoredManifest,
  externalMcpAppsSchema,
  type InstallationManifest,
  installationManifestSchema,
} from './manifest.schema.ts';
import { upgradeManifestDocument } from './manifest-upgrade.ts';

export const TRUSTED_GATEWAY_BOUNDARY_VAR = engineEnvVar(
  'KTHX_ENGINE_TRUSTED_GATEWAY_BOUNDARY',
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

export class ManifestError extends Error {
  override readonly name = 'ManifestError';
}

type Env = Record<string, string | undefined>;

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
    upgradeManifestDocument(manifest),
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

export const DEFAULT_PLACEHOLDER_MANIFEST: AuthoredManifest = {
  installation: {
    name: 'default',
    controlPlaneVessel: 'primary',
    homeVessel: 'spindrift',
  },
  auth: {
    gateway: null,
  },
  dns: {
    zones: [{ name: 'example.com', reaches: ['private', 'public'] }],
  },
  sources: {
    buckets: ['bluenose-spindrift-source'],
  },
  charts: {
    app: 'packages/charts/kthx-app',
  },
  supplyChain: {
    registry: ['ghcr.io/spindrift'],
    verifier: 'ghcr.io/spindrift/spindrift-verifier',
    signer:
      'gcpkms://projects/spindrift-artifacts/locations/us-central1/keyRings/keys/cryptoKeys/signer',
  },
  github: {
    webBaseUrl: 'https://github.com',
    apiBaseUrl: 'https://api.github.com',
    buildWorkflow: null,
  },
  build: {
    routes: [{ name: 'github', adapter: 'github-actions' }],
    zeroConfigFrontend: 'ghcr.io/railwayapp/railpack-frontend:v0.35.0',
  },
  secretStore: {
    adapter: 'onepassword',
    endpoint:
      'http://onepassword-connect.external-secrets.svc.cluster.local:8080',
  },
  vessels: [
    {
      name: 'primary',
      kind: 'cluster',
      location: { apiServer: 'https://kubernetes.default.svc' },
    },
    {
      name: 'spindrift',
      kind: 'gcp-project',
      location: { project: 'spindrift-vessel' },
      shared: {
        sourceBucket: 'bluenose-spindrift-source',
        artifactsProject: 'spindrift-artifacts',
        secretStoreContainer: 'spindrift-vault',
      },
    },
  ],
  targets: [
    {
      vessel: 'primary',
      adapter: 'kubernetes',
      connection: {
        namespace: 'kthx-apps',
        appNamespace: 'app-{app}',
        datastoreNamespace: 'kthx-datastores',
        delivery: {
          flavour: 'flux-helmrelease',
          namespace: 'kthx-apps',
          sourceRef: { name: 'infra', namespace: 'flux-system' },
        },
      },
    },
    {
      vessel: 'spindrift',
      adapter: 'cloudrun',
      connection: {
        region: 'spindrift-region',
        endpoint: 'https://run.googleapis.com',
      },
    },
    {
      vessel: 'spindrift',
      adapter: 'static',
      connection: {
        endpoint: 'https://firebasehosting.googleapis.com',
      },
    },
  ],
};

export function isUnconfiguredInstallation(
  manifest: AuthoredManifest,
): boolean {
  const stand = DEFAULT_PLACEHOLDER_MANIFEST;
  return (
    manifest.installation.name === stand.installation.name &&
    manifest.secretStore.adapter === stand.secretStore.adapter &&
    Bun.deepEquals(manifest.supplyChain.registry, stand.supplyChain.registry)
  );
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
    boundary: {
      trustedGateway: readEnv(env, TRUSTED_GATEWAY_BOUNDARY_VAR) === 'true',
    },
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

export function trustedGatewayRefusal(
  manifest: Pick<InstallationManifest, 'auth' | 'boundary'>,
): string | null {
  if (manifest.auth.gateway === null || manifest.boundary.trustedGateway) {
    return null;
  }
  return `auth.gateway requires ${TRUSTED_GATEWAY_BOUNDARY_VAR}=true from a deployment that strips identity headers and restricts ingress to the trusted Gateway`;
}

export function assertTrustedGatewayBoundary(
  manifest: Pick<InstallationManifest, 'auth' | 'boundary'>,
): void {
  const refusal = trustedGatewayRefusal(manifest);
  if (refusal !== null) throw new ManifestError(refusal);
}

export type {
  AuthoredManifest,
  GatewayAuthConfig,
  InstallationManifest,
} from './manifest.schema.ts';
