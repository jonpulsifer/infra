import type {
  InstallationManifest,
  StoreAdapter,
  TargetAdapter,
} from '../config/manifest.schema.ts';
import type {
  ArtifactType,
  ComponentKind,
  Reach,
  Resources,
} from './desired-state.ts';
import type { Remediation } from './remediation.ts';
import type { SurfaceProbe } from './vessel.ts';

export const PREREQUISITES = [
  'DELIVERY_OPERATOR',
  'CHART_SOURCE',
  'WRITABLE_STORE',
  'OIDC_FEDERATION',
  'VESSEL',
  'CHART_CONTRACT',
  'PLATFORM_API',
  'API_TOKEN',
] as const;

export type Prerequisite = (typeof PREREQUISITES)[number];

export const PREREQUISITES_BY_ADAPTER = {
  kubernetes: [
    'DELIVERY_OPERATOR',
    'CHART_SOURCE',
    'WRITABLE_STORE',
    'OIDC_FEDERATION',
    'VESSEL',
    'CHART_CONTRACT',
  ],
  cloudrun: ['PLATFORM_API', 'OIDC_FEDERATION', 'VESSEL'],
  static: ['PLATFORM_API', 'OIDC_FEDERATION', 'VESSEL'],
  vercel: ['PLATFORM_API', 'API_TOKEN', 'VESSEL'],
  'cloudflare-pages': ['PLATFORM_API', 'API_TOKEN', 'VESSEL'],
} as const satisfies Record<TargetAdapter, readonly Prerequisite[]>;

export function prerequisitesFor(
  adapter: TargetAdapter,
): readonly Prerequisite[] {
  return PREREQUISITES_BY_ADAPTER[adapter];
}

export interface PrerequisiteResult {
  readonly name: Prerequisite;
  readonly met: boolean;
  readonly detail?: string;
  readonly assessed?: boolean;
  readonly consumer?: string;
  readonly remediation?: Remediation;
}

export type PolicyMode = 'ENFORCE' | 'AUDIT';

export interface PolicyEngineState {
  installed: boolean;
  mode: PolicyMode | null;
}

export interface TargetDiscovery {
  arch: readonly string[];
  gpu: boolean;
  resourceCeiling: Resources;
  persistence: boolean;
  postgres: boolean;
  valkey: boolean;
  egressFiltering: boolean;
  policyEngine: PolicyEngineState;
  logHistorySeconds: number;
  servedHosts: readonly string[];
  reachableRegistries: readonly string[];
  reachableSecretStores: readonly StoreAdapter[];
}

export interface TargetInspection {
  prerequisites: readonly PrerequisiteResult[];
  discovery: TargetDiscovery;
  surface: SurfaceProbe;
}

export interface DeployPathReferences {
  chart: string;
  images: readonly string[];
  verifier: string;
}

export function deployPathReferences(
  manifest: InstallationManifest,
): DeployPathReferences {
  return {
    chart: manifest.charts.app,
    images: manifest.supplyChain.registry,
    verifier: manifest.supplyChain.verifier,
  };
}

export interface TargetCapabilities {
  kinds: readonly ComponentKind[];
  firesSchedules: boolean;
  artifactTypes: readonly ArtifactType[];

  arch: readonly string[];
  gpu: boolean;
  resourceCeiling: Resources;
  persistence: boolean;
  postgres: boolean;
  valkey: boolean;
  egressFiltering: boolean;
  verifiedDeploy: boolean;
  logHistorySeconds: number;

  reaches: readonly Reach[];
  authReaches: readonly Reach[];

  reachableRegistries: readonly string[];
  reachableSecretStores: readonly StoreAdapter[];
  offlineDeploy: boolean;
}

export const KINDS_BY_ADAPTER = {
  kubernetes: ['service', 'website', 'job'],
  cloudrun: ['service', 'website', 'job'],
  static: ['website'],
  vercel: ['website'],
  'cloudflare-pages': ['website'],
} as const satisfies Record<TargetAdapter, readonly ComponentKind[]>;

export const FIRES_SCHEDULES_BY_ADAPTER = {
  kubernetes: true,
  cloudrun: true,
  static: false,
  vercel: false,
  'cloudflare-pages': false,
} as const satisfies Record<TargetAdapter, boolean>;

export const ASSERTED_REACHES_BY_ADAPTER = {
  kubernetes: ['none', 'private'],
  cloudrun: ['none', 'public'],
  static: ['public'],
  vercel: ['public'],
  'cloudflare-pages': ['public'],
} as const satisfies Record<TargetAdapter, readonly Reach[]>;

export const ASSERTED_AUTH_REACHES_BY_ADAPTER = {
  kubernetes: [],
  cloudrun: ['none', 'public'],
  static: [],
  vercel: [],
  'cloudflare-pages': [],
} as const satisfies Record<TargetAdapter, readonly Reach[]>;

export const RUNS_NOTHING_BY_ADAPTER = {
  kubernetes: false,
  cloudrun: false,
  static: true,
  vercel: true,
  'cloudflare-pages': true,
} as const satisfies Record<TargetAdapter, boolean>;

export function runsNothingOn(adapter: TargetAdapter): boolean {
  return RUNS_NOTHING_BY_ADAPTER[adapter];
}

export function deriveVerifiedDeploy(engine: PolicyEngineState): boolean {
  return engine.installed && engine.mode === 'ENFORCE';
}

export function hostOf(reference: string): string {
  const withoutScheme = reference.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  const authority = withoutScheme.split('/')[0] ?? withoutScheme;
  const host = authority.split('@').pop() ?? authority;
  return host.split(':')[0] ?? host;
}

export function deriveOfflineDeploy(
  references: DeployPathReferences,
  servedHosts: readonly string[],
): boolean {
  const served = new Set(servedHosts.map(hostOf));
  return (
    [references.chart, references.verifier].every((reference) =>
      served.has(hostOf(reference)),
    ) && references.images.some((reference) => served.has(hostOf(reference)))
  );
}

export interface CapabilityContext {
  adapter: TargetAdapter;
  artifactTypes: readonly ArtifactType[];
  reaches: readonly Reach[] | null;
  authReaches: readonly Reach[] | null;
  deployPath: DeployPathReferences;
  firesSchedules?: boolean;
}

export function resolveCapabilities(
  discovery: TargetDiscovery,
  context: CapabilityContext,
): TargetCapabilities {
  return {
    kinds: KINDS_BY_ADAPTER[context.adapter],
    firesSchedules:
      FIRES_SCHEDULES_BY_ADAPTER[context.adapter] &&
      (context.firesSchedules ?? true),
    artifactTypes: context.artifactTypes,

    arch: discovery.arch,
    gpu: discovery.gpu,
    resourceCeiling: discovery.resourceCeiling,
    persistence: discovery.persistence,
    postgres: discovery.postgres,
    valkey: discovery.valkey,
    egressFiltering: discovery.egressFiltering,
    verifiedDeploy: deriveVerifiedDeploy(discovery.policyEngine),
    logHistorySeconds: discovery.logHistorySeconds,

    reaches: context.reaches ?? ASSERTED_REACHES_BY_ADAPTER[context.adapter],
    authReaches:
      context.authReaches ?? ASSERTED_AUTH_REACHES_BY_ADAPTER[context.adapter],

    reachableRegistries: discovery.reachableRegistries,
    reachableSecretStores: discovery.reachableSecretStores,
    offlineDeploy: deriveOfflineDeploy(
      context.deployPath,
      discovery.servedHosts,
    ),
  };
}

export function unreachablePrerequisites(
  detail: string,
  adapter: TargetAdapter,
): readonly PrerequisiteResult[] {
  return prerequisitesFor(adapter).map((name) => ({
    name,
    met: false,
    assessed: false,
    detail,
  }));
}

export function noCapabilities(context: CapabilityContext): TargetCapabilities {
  return resolveCapabilities(
    {
      arch: [],
      gpu: false,
      resourceCeiling: {},
      persistence: false,
      postgres: false,
      valkey: false,
      egressFiltering: false,
      policyEngine: { installed: false, mode: null },
      logHistorySeconds: 0,
      servedHosts: [],
      reachableRegistries: [],
      reachableSecretStores: [],
    },
    context,
  );
}

export function capabilitiesOfRow(
  target: Pick<
    TargetRow,
    'adapter' | 'discovery' | 'reaches' | 'authReaches' | 'connection'
  >,
  options: {
    readonly artifactTypes: readonly ArtifactType[] | null;
    readonly manifest: InstallationManifest;
  },
): TargetCapabilities {
  const context: CapabilityContext = {
    adapter: target.adapter,
    artifactTypes: options.artifactTypes ?? [],
    reaches: target.reaches,
    authReaches: target.authReaches,
    deployPath: deployPathReferences(options.manifest),
    firesSchedules: firesSchedulesOn(target.connection),
  };
  return target.discovery === null || options.artifactTypes === null
    ? noCapabilities(context)
    : resolveCapabilities(target.discovery, context);
}

function firesSchedulesOn(connection: TargetRow['connection']): boolean {
  return (
    connection?.adapter !== 'cloudrun' ||
    connection.serviceAccount !== undefined
  );
}

interface TargetRow {
  adapter: TargetAdapter;
  discovery: TargetDiscovery | null;
  reaches: readonly Reach[] | null;
  authReaches: readonly Reach[] | null;
  connection: {
    readonly adapter: TargetAdapter;
    readonly serviceAccount?: string;
  } | null;
}

export function deriveHealth(
  prerequisites: readonly PrerequisiteResult[],
  adapter: TargetAdapter,
): 'healthy' | 'unhealthy' {
  const seen = new Set(prerequisites.filter((p) => p.met).map((p) => p.name));
  return prerequisitesFor(adapter).every((name) => seen.has(name))
    ? 'healthy'
    : 'unhealthy';
}
