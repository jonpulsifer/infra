import { join } from 'node:path';
import { GCP_CREDENTIALS_VAR } from '@repo/archive/federation-credential';
import type { ConnectTargetInput } from '../../src/commands/targets/connect.ts';
import {
  type AuthoredManifest,
  type TargetAdapter,
  toAuthoredManifest,
} from '../../src/config/manifest.schema.ts';
import {
  HOSTNAME_VAR,
  type InstallationManifest,
  PUBLIC_HOSTNAME_VAR,
  parseManifest,
  RESERVED_HOSTNAMES_VAR,
  resolveManifest,
  VERSION_VAR,
} from '../../src/config/manifest.ts';
import type { Database } from '../../src/db/client.ts';
import {
  type NewTarget,
  type NewVessel,
  type Vessel,
  vessels,
} from '../../src/db/schema.ts';
import {
  type DeployTargetRef,
  deployTargetOf,
  type TargetConnection,
} from '../../src/domain/target.ts';
import type { VesselKind, VesselLocation } from '../../src/domain/vessel.ts';
import { defaultVesselId } from './db.ts';

const FIXTURE = join(import.meta.dir, '../fixtures/installation.example.yaml');

export const FIXTURE_DEPLOYMENT_ENV: Record<string, string> = {
  [GCP_CREDENTIALS_VAR]: join(
    import.meta.dir,
    '../fixtures/gcp-credentials.json',
  ),
  [HOSTNAME_VAR]: 'spindrift.example.test',
  [PUBLIC_HOSTNAME_VAR]: 'spindrift-control.example.test',
  [RESERVED_HOSTNAMES_VAR]: 'kthx.example.test',
  [VERSION_VAR]: 'sha256:deadbeef0123',
};

let cached: InstallationManifest | null = null;

export async function fixtureManifest(): Promise<InstallationManifest> {
  if (cached === null) {
    cached = await resolveManifest(
      parseManifest(await Bun.file(FIXTURE).text(), FIXTURE),
      FIXTURE_DEPLOYMENT_ENV,
    );
  }
  return cached;
}

export async function authoredFixture(): Promise<AuthoredManifest> {
  return toAuthoredManifest(await fixtureManifest());
}

export function clusterInput(
  overrides: Partial<KubernetesConnectInput> = {},
): KubernetesConnectInput {
  return {
    kind: 'cluster',
    vessel: 'cluster',
    apiServer: 'https://cluster.example.test',
    namespace: 'apps',
    delivery: {
      flavour: 'flux-helmrelease',
      namespace: 'apps',
      sourceRef: { name: 'charts', namespace: 'delivery' },
    },
    authReaches: ['private'],
    chartValues: {
      platform: {
        gateway: { name: 'cluster-gateway', namespace: 'gateway' },
        externalAuth: {
          name: 'oauth2-proxy',
          namespace: 'oauth2-proxy',
          port: 80,
        },
        dns: {
          privateAddress: '10.0.0.1',
          tunnelHostname: 'tunnel.example.test',
        },
      },
    },
    ...overrides,
  };
}

export type KubernetesConnectInput = Extract<
  ConnectTargetInput,
  { kind: 'cluster' }
>;

export const CLOUD_ENDPOINTS = {
  run: 'https://run.example.test',
  hosting: 'https://hosting.example.test',
  policy: 'https://admission.example.test',
  scheduler: 'https://scheduler.example.test',
} as const;

export function cloudInput(
  overrides: Partial<CloudConnectInput> = {},
): CloudConnectInput {
  return {
    kind: 'gcp-project',
    vessel: 'cloud',
    project: 'example-vessel',
    region: 'somewhere',
    runEndpoint: CLOUD_ENDPOINTS.run,
    hostingEndpoint: CLOUD_ENDPOINTS.hosting,
    serviceAccount: 'runtime@example-vessel.iam.gserviceaccount.com',
    ...overrides,
  };
}

export type CloudConnectInput = Extract<
  ConnectTargetInput,
  { kind: 'gcp-project' }
>;

export const VERCEL_ENDPOINT = 'https://vercel.example.test';

export function vercelInput(
  overrides: Partial<VercelConnectInput> = {},
): VercelConnectInput {
  return {
    kind: 'vercel-team',
    vessel: 'edge',
    team: 'example-team',
    endpoint: VERCEL_ENDPOINT,
    ...overrides,
  };
}

export type VercelConnectInput = Extract<
  ConnectTargetInput,
  { kind: 'vercel-team' }
>;

export type CloudflareConnectInput = Extract<
  ConnectTargetInput,
  { kind: 'cloudflare-account' }
>;

export const CLOUDFLARE_ENDPOINT = 'https://cloudflare.example.test';

export function cloudflareInput(
  overrides: Partial<CloudflareConnectInput> = {},
): CloudflareConnectInput {
  return {
    kind: 'cloudflare-account',
    vessel: 'cloudflare',
    account: 'example-account',
    endpoint: CLOUDFLARE_ENDPOINT,
    ...overrides,
  };
}

export function connectionFor(adapter: TargetAdapter): TargetConnection {
  switch (adapter) {
    case 'kubernetes': {
      const input = clusterInput();
      return {
        adapter,
        namespace: input.namespace,
        delivery: input.delivery,
        ...(input.chartValues === undefined
          ? {}
          : { chartValues: input.chartValues }),
      };
    }
    case 'cloudrun': {
      const input = cloudInput();
      return {
        adapter,
        region: input.region,
        endpoint: input.runEndpoint,
        policyEndpoint: CLOUD_ENDPOINTS.policy,
        ...(input.serviceAccount === undefined
          ? {}
          : { serviceAccount: input.serviceAccount }),
      };
    }
    case 'static': {
      const input = cloudInput();
      return { adapter, endpoint: input.hostingEndpoint };
    }
    case 'vercel':
      return { adapter, endpoint: vercelInput().endpoint };
    case 'cloudflare-pages':
      return { adapter, endpoint: cloudflareInput().endpoint };
  }
}

const FIXTURE_VESSEL_KIND = {
  kubernetes: 'cluster',
  cloudrun: 'gcp-project',
  static: 'gcp-project',
  vercel: 'vercel-team',
  'cloudflare-pages': 'cloudflare-account',
} as const satisfies Record<TargetAdapter, VesselKind>;

export function fixtureVesselKind(adapter: TargetAdapter): VesselKind {
  return FIXTURE_VESSEL_KIND[adapter];
}

export function vesselFor(adapter: TargetAdapter): NewVessel {
  const kind = fixtureVesselKind(adapter);
  return {
    name: `vessel-${crypto.randomUUID()}`,
    kind,
    location: fixtureLocation(kind),
  };
}

function fixtureLocation(kind: VesselKind): VesselLocation {
  switch (kind) {
    case 'cluster':
      return { kind, apiServer: clusterInput().apiServer };
    case 'gcp-project':
      return { kind, project: cloudInput().project };
    case 'vercel-team':
      return { kind, team: vercelInput().team };
    case 'cloudflare-account':
      return { kind, account: cloudflareInput().account };
  }
}

export async function insertVessel(
  db: Database,
  adapter: TargetAdapter = 'kubernetes',
  overrides: Partial<NewVessel> = {},
): Promise<Vessel> {
  const [row] = await db
    .insert(vessels)
    .values({ ...vesselFor(adapter), ...overrides })
    .returning();
  return row!;
}

export function deployTargetFor(
  adapter: TargetAdapter,
  vesselName = `vessel-${adapter}`,
): DeployTargetRef {
  const vessel = vesselFor(adapter);
  return deployTargetOf(
    { adapter, connection: connectionFor(adapter) },
    {
      name: vesselName,
      location: vessel.location!,
      servedHosts: vessel.servedHosts ?? null,
      reachableRegistries: vessel.reachableRegistries ?? null,
    },
  );
}

export function targetValues(overrides: Partial<NewTarget> = {}): NewTarget {
  const adapter = overrides.adapter ?? 'kubernetes';
  return {
    adapter,
    rank: 0,
    vesselId: defaultVesselId(fixtureVesselKind(adapter)),
    connection: connectionFor(adapter),
    health: 'healthy',
    ...(adapter === 'kubernetes' ? { authReaches: ['private' as const] } : {}),
    ...overrides,
  };
}
