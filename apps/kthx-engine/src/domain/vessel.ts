import type {
  AuthoredManifest,
  TargetAdapter,
} from '../config/manifest.schema.ts';
import type { Remediation } from './remediation.ts';

export const VESSEL_KINDS = [
  'cluster',
  'gcp-project',
  'vercel-team',
  'cloudflare-account',
] as const;

export type VesselKind = (typeof VESSEL_KINDS)[number];

export const PROBED_SURFACES_BY_VESSEL_KIND = {
  cluster: ['kubernetes'],
  'gcp-project': ['cloudrun', 'static'],
  'vercel-team': ['vercel'],
  'cloudflare-account': ['cloudflare-pages'],
} as const satisfies Record<VesselKind, readonly TargetAdapter[]>;

export function surfacesToProbe(kind: VesselKind): readonly TargetAdapter[] {
  return PROBED_SURFACES_BY_VESSEL_KIND[kind];
}

export const DATASTORE_SURFACE_BY_VESSEL_KIND: Partial<
  Record<VesselKind, TargetAdapter>
> = {
  cluster: 'kubernetes',
  'gcp-project': 'cloudrun',
};

export const VESSEL_ROLES = ['home', 'controlPlane', 'app'] as const;

export type VesselRole = (typeof VESSEL_ROLES)[number];

export function vesselRolesOf(
  manifest: Pick<AuthoredManifest, 'installation'>,
  vessel: string,
): readonly VesselRole[] {
  const roles: VesselRole[] = [];
  if (vessel === manifest.installation.homeVessel) roles.push('home');
  if (vessel === manifest.installation.controlPlaneVessel) {
    roles.push('controlPlane');
  }
  return roles.length === 0 ? ['app'] : roles;
}

export const VESSEL_PREREQUISITES = [
  'SOURCE_BUCKET',
  'SECRET_STORE',
  'SIGNER_KEY',
  'ARTIFACTS_PROJECT',
] as const;

export type VesselPrerequisite = (typeof VESSEL_PREREQUISITES)[number];

export const VESSEL_PREREQUISITES_BY_KIND_AND_ROLE = {
  cluster: { home: [], controlPlane: [], app: [] },
  'gcp-project': {
    home: ['SOURCE_BUCKET', 'SECRET_STORE', 'SIGNER_KEY', 'ARTIFACTS_PROJECT'],
    controlPlane: [],
    app: [],
  },
  'vercel-team': { home: [], controlPlane: [], app: [] },
  'cloudflare-account': { home: [], controlPlane: [], app: [] },
} as const satisfies Record<
  VesselKind,
  Record<VesselRole, readonly VesselPrerequisite[]>
>;

export function vesselPrerequisitesFor(
  kind: VesselKind,
  roles: readonly VesselRole[],
): readonly VesselPrerequisite[] {
  const asked = new Set(
    roles.flatMap((role) => [
      ...VESSEL_PREREQUISITES_BY_KIND_AND_ROLE[kind][role],
    ]),
  );
  return VESSEL_PREREQUISITES.filter((name) => asked.has(name));
}

export interface VesselPrerequisiteResult {
  readonly name: VesselPrerequisite;
  readonly met: boolean;
  readonly detail?: string;
  readonly assessed?: boolean;
  readonly remediation?: Remediation;
}

export function unreachableVesselPrerequisites(
  detail: string,
  kind: VesselKind,
  roles: readonly VesselRole[],
): readonly VesselPrerequisiteResult[] {
  return vesselPrerequisitesFor(kind, roles).map((name) => ({
    name,
    met: false,
    assessed: false,
    detail,
  }));
}

export function deriveVesselHealth(
  prerequisites: readonly VesselPrerequisiteResult[],
  kind: VesselKind,
  roles: readonly VesselRole[],
): 'healthy' | 'unhealthy' {
  const met = new Set(
    prerequisites.filter((item) => item.met).map((i) => i.name),
  );
  return vesselPrerequisitesFor(kind, roles).every((name) => met.has(name))
    ? 'healthy'
    : 'unhealthy';
}

export type SurfaceProbe =
  | { readonly kind: 'carried' }
  | { readonly kind: 'absent'; readonly detail: string }
  | { readonly kind: 'undetermined'; readonly detail: string };

export type VesselLocation =
  | ClusterLocation
  | GcpProjectLocation
  | VercelTeamLocation
  | CloudflareAccountLocation;

export interface ClusterLocation {
  kind: 'cluster';
  apiServer: string;
}

export interface GcpProjectLocation {
  kind: 'gcp-project';
  project: string;
  network?: GcpProjectNetwork;
}

export interface GcpProjectNetwork {
  name: string;
  region: string;
}

export interface VercelTeamLocation {
  kind: 'vercel-team';
  team: string;
}

export interface CloudflareAccountLocation {
  kind: 'cloudflare-account';
  account: string;
  endpoint?: string;
}

export type VesselDiscovery = CloudflareAccountDiscovery;

export interface CloudflareZone {
  readonly name: string;
  readonly id: string;
  readonly status: string;
}

export interface CloudflareAccountDiscovery {
  readonly kind: 'cloudflare-account';
  readonly accountName?: string | null;
  readonly zones: readonly CloudflareZone[] | null;
  readonly workersSubdomain: string | null;
  readonly pagesProjects: readonly string[] | null;
  readonly unreadable?: Readonly<Record<string, string>>;
}

export function servableZone(
  declared: readonly string[],
  carried: readonly CloudflareZone[] | null,
): string | null {
  if (carried === null) return declared[0] ?? null;
  const names = new Set(carried.map((zone) => zone.name));
  return declared.find((name) => names.has(name)) ?? null;
}

export interface Vessel {
  readonly id: string;
  readonly name: string;
  readonly kind: VesselKind;
  readonly location: VesselLocation;
  readonly servedHosts: readonly string[];
  readonly reachableRegistries: readonly string[];
}

export function unionOfClaims(
  claims: readonly (readonly string[] | undefined)[],
): string[] {
  return [...new Set(claims.flatMap((claim) => claim ?? []))].sort();
}

export function claimsDisagree(
  claims: readonly (readonly string[] | undefined)[],
): boolean {
  const stated = claims.filter((claim) => claim !== undefined);
  if (stated.length < 2) return false;
  const first = JSON.stringify([...(stated[0] ?? [])].sort());
  return stated.some((claim) => JSON.stringify([...claim].sort()) !== first);
}
