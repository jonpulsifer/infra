import { join } from 'node:path';
import { GCP_CREDENTIALS_VAR } from '@repo/archive/federation-credential';
import { count } from 'drizzle-orm';
import type { CommandContext } from '../../src/commands/types.ts';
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
  type Target,
  targets,
  type Vessel,
  vessels,
} from '../../src/db/schema.ts';
import {
  deriveHealth,
  unreachablePrerequisites,
} from '../../src/domain/capabilities.ts';
import {
  type DeployTargetRef,
  deployTargetOf,
  type KubernetesDelivery,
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

export interface KubernetesConnectInput {
  readonly kind: 'cluster';
  readonly vessel: string;
  readonly apiServer: string;
  readonly namespace: string;
  readonly delivery: KubernetesDelivery;
  readonly reaches?: readonly ('none' | 'private' | 'public')[];
  readonly authReaches?: readonly ('none' | 'private' | 'public')[];
  readonly servedHosts?: readonly string[];
  readonly reachableRegistries?: readonly string[];
  readonly logHistorySeconds?: number;
  readonly chartValues?: Record<string, unknown>;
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

export const CLOUD_ENDPOINTS = {
  run: 'https://run.example.test',
  hosting: 'https://hosting.example.test',
  policy: 'https://admission.example.test',
  scheduler: 'https://scheduler.example.test',
} as const;

export interface CloudConnectInput {
  readonly kind: 'gcp-project';
  readonly vessel: string;
  readonly project: string;
  readonly region: string;
  readonly runEndpoint?: string;
  readonly hostingEndpoint?: string;
  readonly policyEndpoint?: string;
  readonly serviceAccount?: string;
  readonly servedHosts?: readonly string[];
  readonly reachableRegistries?: readonly string[];
  readonly logHistorySeconds?: number;
}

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

export const VERCEL_ENDPOINT = 'https://vercel.example.test';

export interface VercelConnectInput {
  readonly kind: 'vercel-team';
  readonly vessel: string;
  readonly team: string;
  readonly endpoint?: string;
  readonly servedHosts?: readonly string[];
}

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

export interface CloudflareConnectInput {
  readonly kind: 'cloudflare-account';
  readonly vessel: string;
  readonly account: string;
  readonly endpoint?: string;
  readonly servedHosts?: readonly string[];
}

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

export type SeedTargetInput =
  | KubernetesConnectInput
  | CloudConnectInput
  | VercelConnectInput
  | CloudflareConnectInput;

export async function seedTarget(
  input: SeedTargetInput,
  ctx: CommandContext,
): Promise<{ ok: true; value: { vessel: Vessel; targets: Target[] } }> {
  const location: VesselLocation =
    input.kind === 'cluster'
      ? { kind: 'cluster', apiServer: input.apiServer }
      : input.kind === 'gcp-project'
        ? { kind: 'gcp-project', project: input.project }
        : input.kind === 'vercel-team'
          ? { kind: 'vercel-team', team: input.team }
          : { kind: 'cloudflare-account', account: input.account };

  const servedHosts =
    input.servedHosts === undefined ? undefined : [...input.servedHosts];
  const reachableRegistries =
    'reachableRegistries' in input && input.reachableRegistries !== undefined
      ? [...input.reachableRegistries]
      : undefined;

  const [vessel] = await ctx.db
    .insert(vessels)
    .values({
      name: input.vessel,
      kind: input.kind,
      location,
      ...(servedHosts === undefined ? {} : { servedHosts }),
      ...(reachableRegistries === undefined ? {} : { reachableRegistries }),
    })
    .onConflictDoUpdate({
      target: vessels.name,
      set: {
        kind: input.kind,
        location,
        ...(servedHosts === undefined ? {} : { servedHosts }),
        ...(reachableRegistries === undefined ? {} : { reachableRegistries }),
      },
    })
    .returning();

  const existingCount =
    (await ctx.db.select({ value: count() }).from(targets))[0]?.value ?? 0;

  const specs: Array<{
    adapter: TargetAdapter;
    connection: TargetConnection;
    reaches?: ('none' | 'private' | 'public')[];
    authReaches?: ('none' | 'private' | 'public')[];
  }> =
    input.kind === 'cluster'
      ? [
          {
            adapter: 'kubernetes',
            connection: {
              adapter: 'kubernetes',
              namespace: input.namespace,
              delivery: input.delivery,
              ...(input.logHistorySeconds === undefined
                ? {}
                : { logHistorySeconds: input.logHistorySeconds }),
              ...(input.chartValues === undefined
                ? {}
                : { chartValues: input.chartValues }),
            },
            reaches:
              input.reaches === undefined
                ? ['none', 'private']
                : [...input.reaches],
            authReaches:
              input.authReaches === undefined
                ? ['private']
                : [...input.authReaches],
          },
        ]
      : input.kind === 'gcp-project'
        ? [
            {
              adapter: 'cloudrun',
              connection: {
                adapter: 'cloudrun',
                region: input.region,
                ...(input.runEndpoint === undefined
                  ? {}
                  : { endpoint: input.runEndpoint }),
                ...(input.policyEndpoint === undefined
                  ? {}
                  : { policyEndpoint: input.policyEndpoint }),
                ...(input.serviceAccount === undefined
                  ? {}
                  : { serviceAccount: input.serviceAccount }),
                ...(input.logHistorySeconds === undefined
                  ? {}
                  : { logHistorySeconds: input.logHistorySeconds }),
              },
              reaches: ['none', 'private', 'public'],
            },
            {
              adapter: 'static',
              connection: {
                adapter: 'static',
                ...(input.hostingEndpoint === undefined
                  ? {}
                  : { endpoint: input.hostingEndpoint }),
              },
              reaches: ['public'],
            },
          ]
        : input.kind === 'vercel-team'
          ? [
              {
                adapter: 'vercel',
                connection: {
                  adapter: 'vercel',
                  ...(input.endpoint === undefined
                    ? {}
                    : { endpoint: input.endpoint }),
                },
              },
            ]
          : [
              {
                adapter: 'cloudflare-pages',
                connection: {
                  adapter: 'cloudflare-pages',
                  ...(input.endpoint === undefined
                    ? {}
                    : { endpoint: input.endpoint }),
                },
              },
            ];

  const rows: Target[] = [];
  for (const [offset, spec] of specs.entries()) {
    const adapter = ctx.adapters.deploy(spec.adapter);
    let prerequisites = unreachablePrerequisites(
      'no deploy adapter is registered for this target',
      spec.adapter,
    );
    let discovery: Target['discovery'] = null;
    if (adapter) {
      const ref = deployTargetOf(
        { adapter: spec.adapter, connection: spec.connection },
        {
          name: vessel!.name,
          location,
          servedHosts: vessel!.servedHosts ?? null,
          reachableRegistries: vessel!.reachableRegistries ?? null,
        },
      );
      const inspected = await adapter.inspect(ref);
      prerequisites = inspected.prerequisites;
      discovery = inspected.discovery;
    }
    const health = deriveHealth(prerequisites, spec.adapter);
    const [row] = await ctx.db
      .insert(targets)
      .values({
        adapter: spec.adapter,
        rank: Number(existingCount) + offset,
        vesselId: vessel!.id,
        status: 'connected',
        connection: spec.connection,
        ...(spec.reaches === undefined ? {} : { reaches: spec.reaches }),
        ...(spec.authReaches === undefined
          ? {}
          : { authReaches: spec.authReaches }),
        prerequisites,
        discovery,
        health,
        inspectedAt: ctx.clock.now(),
      })
      .onConflictDoUpdate({
        target: [targets.vesselId, targets.adapter],
        set: {
          status: 'connected',
          connection: spec.connection,
          ...(spec.reaches === undefined ? {} : { reaches: spec.reaches }),
          ...(spec.authReaches === undefined
            ? {}
            : { authReaches: spec.authReaches }),
          prerequisites,
          discovery,
          health,
          inspectedAt: ctx.clock.now(),
        },
      })
      .returning();
    rows.push(row!);
  }

  return { ok: true, value: { vessel: vessel!, targets: rows } };
}
