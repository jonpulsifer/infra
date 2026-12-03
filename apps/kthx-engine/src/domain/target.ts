import type { TargetAdapter } from '../config/manifest.schema.ts';
import { isLabel } from './naming.ts';
import {
  DATASTORE_SURFACE_BY_VESSEL_KIND,
  type GcpProjectNetwork,
  type VesselKind,
  type VesselLocation,
} from './vessel.ts';

export type TargetConnection =
  | KubernetesConnection
  | CloudRunConnection
  | StaticConnection
  | VercelConnection
  | CloudflarePagesConnection;

export type TargetWithConnection<
  T extends { connection: TargetConnection | null },
> = T & { readonly connection: TargetConnection };

export function hasTargetConnection<
  T extends { connection: TargetConnection | null },
>(target: T): target is TargetWithConnection<T> {
  return target.connection !== null;
}

export interface CloudRunConnection {
  adapter: 'cloudrun';
  region: string;
  endpoint?: string;
  policyEndpoint?: string;
  serviceAccount?: string;
  logHistorySeconds?: number;
}

export interface StaticConnection {
  adapter: 'static';
  endpoint?: string;
}

export interface VercelConnection {
  adapter: 'vercel';
  endpoint?: string;
}

export interface CloudflarePagesConnection {
  adapter: 'cloudflare-pages';
  endpoint?: string;
}

export interface KubernetesConnection {
  adapter: 'kubernetes';
  namespace: string;
  appNamespace?: string;
  datastoreNamespace?: string;
  delivery: KubernetesDelivery;
  logHistorySeconds?: number;
  chartValues?: Record<string, unknown>;
}

export const KUBERNETES_DELIVERY_FLAVOURS = [
  'flux-helmrelease',
  'argo-application',
] as const;

export type KubernetesDeliveryFlavour =
  (typeof KUBERNETES_DELIVERY_FLAVOURS)[number];

export type KubernetesDelivery =
  | {
      flavour: 'flux-helmrelease';
      namespace: string;
      sourceRef: { name: string; namespace: string };
    }
  | {
      flavour: 'argo-application';
      namespace: string;
      project: string;
      repoUrl: string;
      revision: string;
      server: string;
    };

export interface DeployTargetRef extends TargetIdentity {
  readonly connection: AdapterConnection;
}

export type AdapterConnection =
  | (KubernetesConnection & VesselFacts & { apiServer: string })
  | (CloudRunConnection &
      VesselFacts & { project: string; network?: GcpProjectNetwork })
  | (StaticConnection &
      VesselFacts & { project: string; network?: GcpProjectNetwork })
  | (VercelConnection & VesselFacts & { team: string })
  | (CloudflarePagesConnection & VesselFacts & { account: string });

interface VesselFacts {
  servedHosts?: readonly string[];
  reachableRegistries?: readonly string[];
}

export type KubernetesAdapterConnection = Extract<
  AdapterConnection,
  { adapter: 'kubernetes' }
>;
export type CloudRunAdapterConnection = Extract<
  AdapterConnection,
  { adapter: 'cloudrun' }
>;
export type StaticAdapterConnection = Extract<
  AdapterConnection,
  { adapter: 'static' }
>;
export type VercelAdapterConnection = Extract<
  AdapterConnection,
  { adapter: 'vercel' }
>;
export type CloudflarePagesAdapterConnection = Extract<
  AdapterConnection,
  { adapter: 'cloudflare-pages' }
>;

const DEFAULT_APP_NAMESPACE = 'app-{app}';

const DEFAULT_DATASTORE_NAMESPACE = 'kthx-datastores';

export function appNamespaceFor(
  connection: Pick<KubernetesConnection, 'appNamespace'>,
  app: string,
): string {
  return (connection.appNamespace ?? DEFAULT_APP_NAMESPACE).replaceAll(
    '{app}',
    app,
  );
}

export function datastoreNamespaceFor(
  connection: Pick<KubernetesConnection, 'datastoreNamespace'>,
): string {
  return connection.datastoreNamespace ?? DEFAULT_DATASTORE_NAMESPACE;
}

export function namespaceRefusal(
  connection: Pick<KubernetesConnection, 'appNamespace'>,
  app: string,
): string | null {
  const namespace = appNamespaceFor(connection, app);
  return isLabel(namespace)
    ? null
    : `App '${app}' under this installation's namespace pattern is '${namespace}', which is not one DNS label of at most 63 characters`;
}

export interface VesselRef {
  readonly name: string;
  readonly location: VesselLocation;
  readonly servedHosts: readonly string[] | null;
  readonly reachableRegistries: readonly string[] | null;
}

export function hasVesselLocation<
  T extends { location: VesselLocation | null },
>(vessel: T): vessel is T & VesselRef {
  return vessel.location !== null;
}

export function deployTargetOf(
  target: {
    adapter: TargetAdapter;
    connection: TargetConnection;
  },
  vessel: VesselRef,
): DeployTargetRef {
  const reach = {
    ...(vessel.servedHosts === null ? {} : { servedHosts: vessel.servedHosts }),
    ...(vessel.reachableRegistries === null
      ? {}
      : { reachableRegistries: vessel.reachableRegistries }),
  };
  const where = addressOf(vessel.location);

  return {
    vessel: vessel.name,
    adapter: target.adapter,
    connection: {
      ...target.connection,
      ...reach,
      ...where,
    } as AdapterConnection,
  };
}

function addressOf(
  location: VesselLocation,
): Record<string, string | GcpProjectNetwork> {
  switch (location.kind) {
    case 'cluster':
      return { apiServer: location.apiServer };
    case 'gcp-project':
      return {
        project: location.project,
        ...(location.network === undefined
          ? {}
          : { network: location.network }),
      };
    case 'vercel-team':
      return { team: location.team };
    case 'cloudflare-account':
      return { account: location.account };
  }
}

const ADDRESS_BY_ADAPTER = {
  kubernetes: 'apiServer',
  cloudrun: 'project',
  static: 'project',
  vercel: 'team',
  'cloudflare-pages': 'account',
} as const satisfies Record<TargetAdapter, string>;

export function unstatedAddress(target: DeployTargetRef): string | null {
  const { connection } = target;
  const address = ADDRESS_BY_ADAPTER[target.adapter];
  const stated =
    address in connection &&
    (connection as unknown as Record<string, unknown>)[address] !== '';
  if (stated) return null;
  return `this vessel's location states no ${address}, so a ${target.adapter} surface on it has no address to be reached at`;
}

export type TargetHealth = 'healthy' | 'unhealthy';

export type DeployState = 'orphaned' | 'live' | 'faulty' | 'pending' | 'failed';

export interface DeployStateInput {
  phase: 'PENDING' | 'APPLYING' | 'WAITING' | 'LIVE' | 'FAILED';
  orphanedAt: Date | null;
  faultyAt: Date | null;
}

export function deployState(deploy: DeployStateInput): DeployState {
  if (deploy.orphanedAt !== null) return 'orphaned';
  switch (deploy.phase) {
    case 'LIVE':
      return deploy.faultyAt === null ? 'live' : 'faulty';
    case 'FAILED':
      return 'failed';
    default:
      return 'pending';
  }
}

export const STRANDABLE_PHASES = ['APPLYING', 'WAITING', 'LIVE'] as const;

export interface TargetIdentity {
  readonly vessel: string;
  readonly adapter: TargetAdapter;
}

export function targetLabel(target: TargetIdentity): string {
  return `${target.vessel}/${target.adapter}`;
}

export function targetRowLabel(
  target:
    | { adapter: TargetAdapter; vessel: { name: string } }
    | null
    | undefined,
): string {
  return target == null
    ? 'none'
    : targetLabel({ vessel: target.vessel.name, adapter: target.adapter });
}

export function datastoreVesselLabel(vessel: {
  readonly name: string;
  readonly kind: VesselKind;
}): string {
  const adapter = DATASTORE_SURFACE_BY_VESSEL_KIND[vessel.kind];
  return adapter === undefined
    ? vessel.name
    : targetLabel({ vessel: vessel.name, adapter });
}
