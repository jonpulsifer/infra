import type {
  InstallationManifest,
  TargetAdapter,
} from '../config/manifest.schema.ts';
import {
  capabilitiesOfRow,
  type TargetCapabilities,
  type TargetDiscovery,
} from './capabilities.ts';
import {
  type ArtifactType,
  type Auth,
  type ComponentKind,
  type Platform,
  pullableFrom,
  type Reach,
  type Resources,
} from './desired-state.ts';

export const DEFAULT_PLATFORM: Platform = { os: 'linux', arch: 'amd64' };

export const EXCLUSIONS = [
  'UNHEALTHY',
  'KIND_UNSUPPORTED',
  'REACH_UNSUPPORTED',
  'AUTH_UNSUPPORTED',
  'NO_GATEWAY',
  'NO_SCHEDULER',
  'ARCH_UNSUPPORTED',
  'RESOURCES_EXCEED_CEILING',
  'NO_GPU',
  'NO_PERSISTENCE',
  'DATASTORE_ENGINE_MISSING',
  'DATASTORE_IS_CLUSTER_LOCAL',
  'STORE_UNREACHABLE',
  'REGISTRY_UNREACHABLE',
  'QUOTA_EXHAUSTED',
  'NO_ADAPTER',
] as const;

export type Exclusion = (typeof EXCLUSIONS)[number];

export interface PlacementTarget {
  readonly id: string;
  readonly vessel: string;
  readonly adapter: TargetAdapter;
  readonly rank: number;
  readonly healthy: boolean;
  readonly capabilities: TargetCapabilities;
  readonly routesAttachTo: boolean;
  readonly quotaExhausted?: boolean;
}

export interface DerivedRequirements {
  readonly kind: ComponentKind;
  readonly reach: Reach;
  readonly auth: Auth;
  readonly schedule?: string;
  readonly platform: Platform;
  readonly resources: Resources;
  readonly gpu: boolean;
  readonly persistence: boolean;
  readonly datastores: readonly RequiredDatastore[];
  readonly secretStore: TargetCapabilities['reachableSecretStores'][number];
  readonly registries: readonly string[];
}

export interface RequiredDatastore {
  readonly name: string;
  readonly engine: 'postgres' | 'valkey';
  readonly clusterLocalTargetId: string | null;
}

export interface Candidate {
  readonly target: PlacementTarget;
  readonly artifactType: ArtifactType;
}

export interface NonCandidate {
  readonly target: PlacementTarget;
  readonly reasons: readonly Exclusion[];
  readonly detail: readonly string[];
}

export interface Placement {
  readonly suggested: Candidate | null;
  readonly candidates: readonly Candidate[];
  readonly nonCandidates: readonly NonCandidate[];
}

interface RankedTargetRow {
  id: string;
  vessel: { name: string };
  adapter: TargetAdapter;
  rank: number;
  health: 'healthy' | 'unhealthy';
  discovery: TargetDiscovery | null;
  reaches: readonly Reach[] | null;
  authReaches: readonly Reach[] | null;
  connection: {
    readonly adapter: TargetAdapter;
    readonly chartValues?: Record<string, unknown>;
    readonly serviceAccount?: string;
  } | null;
}

export function placementTargetOf(
  target: RankedTargetRow,
  options: {
    readonly artifactTypes: readonly ArtifactType[] | null;
    readonly manifest: InstallationManifest;
  },
): PlacementTarget {
  return {
    id: target.id,
    vessel: target.vessel.name,
    adapter: target.adapter,
    rank: target.rank,
    healthy: target.health === 'healthy',
    capabilities: capabilitiesOfRow(target, options),
    routesAttachTo: routesAttachTo(target),
  };
}

function routesAttachTo(target: RankedTargetRow): boolean {
  if (target.adapter !== 'kubernetes') return true;
  const platform = target.connection?.chartValues?.platform as
    | { gateway?: { name?: unknown } }
    | undefined;
  return (
    typeof platform?.gateway?.name === 'string' && platform.gateway.name !== ''
  );
}

export function artifactTypeFor(
  kind: ComponentKind,
  target: { readonly capabilities: Pick<TargetCapabilities, 'artifactTypes'> },
): ArtifactType {
  if (kind !== 'website') return 'image';
  if (target.capabilities.artifactTypes.includes('vercel-output')) {
    return 'vercel-output';
  }
  if (target.capabilities.artifactTypes.includes('files')) {
    return 'files';
  }
  return 'image';
}

export function sentence(
  reason: Exclusion,
  requirements: Pick<DerivedRequirements, 'kind' | 'reach' | 'platform'>,
): string {
  switch (reason) {
    case 'UNHEALTHY':
      return 'this Target has unmet prerequisites';
    case 'KIND_UNSUPPORTED':
      return `this Target does not run ${requirements.kind}s`;
    case 'REACH_UNSUPPORTED':
      return requirements.reach === 'public'
        ? 'this Target has no way to serve a public address'
        : requirements.reach === 'private'
          ? 'this Target has no address on your own network to serve'
          : 'this Target serves everything it runs, so it cannot hold a Component with no route';
    case 'AUTH_UNSUPPORTED':
      return requirements.reach === 'public'
        ? "this Target's authenticated edge admits a single user, so it cannot stand in front of a public address"
        : 'this Target has no authenticated edge to put in front of this Component';
    case 'NO_GATEWAY':
      return 'this Target names no gateway for a route to attach to';
    case 'NO_SCHEDULER':
      return 'this Target runs a job but has nothing to fire it on a schedule';
    case 'ARCH_UNSUPPORTED':
      return `this Target does not run ${requirements.platform.arch}`;
    case 'RESOURCES_EXCEED_CEILING':
      return 'this workload asks for more than this Target admits';
    case 'NO_GPU':
      return 'this Target has no GPU';
    case 'NO_PERSISTENCE':
      return 'this Target has no persistent storage';
    case 'DATASTORE_ENGINE_MISSING':
      return 'this Target cannot host an attached datastore';
    case 'DATASTORE_IS_CLUSTER_LOCAL':
      return 'an attached datastore is cluster-local and lives elsewhere';
    case 'STORE_UNREACHABLE':
      return 'this Target cannot reach the secret store this App is configured through';
    case 'REGISTRY_UNREACHABLE':
      return 'this Target cannot pull from any registry this installation publishes to';
    case 'QUOTA_EXHAUSTED':
      return 'this Target has no quota left';
    case 'NO_ADAPTER':
      return 'this installation has no adapter for this Target';
    default:
      return unreachable(reason);
  }
}

function unreachable(value: never): never {
  throw new Error(`unhandled exclusion: ${String(value)}`);
}

function quantity(value: string | undefined): number | null {
  if (value === undefined) return null;
  const match = value.match(/^(\d+(?:\.\d+)?)\s*([a-zA-Z]*)$/);
  if (!match) return null;
  const scale: Record<string, number> = {
    '': 1,
    m: 0.001,
    Ki: 1024,
    Mi: 1024 ** 2,
    Gi: 1024 ** 3,
    Ti: 1024 ** 4,
    K: 1e3,
    M: 1e6,
    G: 1e9,
    T: 1e12,
  };
  const unit = scale[match[2] ?? ''];
  if (unit === undefined) return null;
  return Number(match[1]) * unit;
}

function fits(asked: string | undefined, ceiling: string | undefined): boolean {
  const wanted = quantity(asked);
  const limit = quantity(ceiling);
  if (wanted === null || limit === null) return true;
  return wanted <= limit;
}

export function reachExclusions(
  can: Pick<TargetCapabilities, 'reaches' | 'authReaches'>,
  requirements: Pick<DerivedRequirements, 'reach' | 'auth'>,
): readonly Exclusion[] {
  const reasons: Exclusion[] = [];
  if (!can.reaches.includes(requirements.reach)) {
    reasons.push('REACH_UNSUPPORTED');
  }
  if (
    requirements.auth === 'proxy' &&
    !can.authReaches.includes(requirements.reach)
  ) {
    reasons.push('AUTH_UNSUPPORTED');
  }
  return reasons;
}

export function exclusionsFor(
  target: PlacementTarget,
  requirements: DerivedRequirements,
): readonly Exclusion[] {
  const reasons: Exclusion[] = [];
  const can = target.capabilities;

  if (can.artifactTypes.length === 0) reasons.push('NO_ADAPTER');
  if (!target.healthy) reasons.push('UNHEALTHY');
  if (!can.kinds.includes(requirements.kind)) reasons.push('KIND_UNSUPPORTED');

  reasons.push(...reachExclusions(can, requirements));

  if (
    requirements.schedule !== undefined &&
    can.kinds.includes(requirements.kind) &&
    !can.firesSchedules
  ) {
    reasons.push('NO_SCHEDULER');
  }

  if (requirements.reach !== 'none' && !target.routesAttachTo) {
    reasons.push('NO_GATEWAY');
  }

  if (can.arch.length > 0 && !can.arch.includes(requirements.platform.arch)) {
    reasons.push('ARCH_UNSUPPORTED');
  }
  if (
    !fits(requirements.resources.cpu, can.resourceCeiling.cpu) ||
    !fits(requirements.resources.memory, can.resourceCeiling.memory)
  ) {
    reasons.push('RESOURCES_EXCEED_CEILING');
  }
  if (requirements.gpu && !can.gpu) reasons.push('NO_GPU');
  if (requirements.persistence && !can.persistence) {
    reasons.push('NO_PERSISTENCE');
  }

  for (const datastore of requirements.datastores) {
    if (
      datastore.clusterLocalTargetId !== null &&
      datastore.clusterLocalTargetId !== target.id
    ) {
      reasons.push('DATASTORE_IS_CLUSTER_LOCAL');
      continue;
    }
    const engine = datastore.engine === 'postgres' ? can.postgres : can.valkey;
    if (!engine) reasons.push('DATASTORE_ENGINE_MISSING');
  }

  if (
    requirements.kind !== 'website' &&
    !can.reachableSecretStores.includes(requirements.secretStore)
  ) {
    reasons.push('STORE_UNREACHABLE');
  }

  if (
    artifactTypeFor(requirements.kind, target) === 'image' &&
    can.reachableRegistries.length > 0 &&
    !requirements.registries.some((registry) =>
      pullableFrom(registry, can.reachableRegistries),
    )
  ) {
    reasons.push('REGISTRY_UNREACHABLE');
  }

  if (target.quotaExhausted === true) reasons.push('QUOTA_EXHAUSTED');

  return [...new Set(reasons)];
}

export function resolvePlacement(
  targets: readonly PlacementTarget[],
  requirements: DerivedRequirements,
): Placement {
  const ranked = [...targets].sort((a, b) => a.rank - b.rank);
  const candidates: Candidate[] = [];
  const nonCandidates: NonCandidate[] = [];

  for (const target of ranked) {
    const reasons = exclusionsFor(target, requirements);
    if (reasons.length === 0) {
      candidates.push({
        target,
        artifactType: artifactTypeFor(requirements.kind, target),
      });
    } else {
      nonCandidates.push({
        target,
        reasons,
        detail: reasons.map((reason) => sentence(reason, requirements)),
      });
    }
  }

  return {
    suggested: candidates[0] ?? null,
    candidates,
    nonCandidates,
  };
}

export function takesShape(
  kind: ComponentKind,
  shape: ArtifactType,
  target: { readonly capabilities: Pick<TargetCapabilities, 'artifactTypes'> },
): boolean {
  return (
    shape === artifactTypeFor(kind, target) ||
    target.capabilities.artifactTypes.includes(shape)
  );
}
