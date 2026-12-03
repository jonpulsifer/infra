import type { DatastoreEngine } from '../adapters/datastore/contract.ts';
import { registryHostOf } from './artifact-name.ts';

export type ComponentKind = 'service' | 'website' | 'job';

export const ARTIFACT_TYPES = ['image', 'files', 'vercel-output'] as const;

export type ArtifactType = (typeof ARTIFACT_TYPES)[number];

export interface Artifact {
  type: ArtifactType;
  digest: string;
  refs: readonly string[];
}

export function immutableImageRef(artifact: Artifact): string | null {
  if (artifact.type !== 'image') return null;
  return (
    artifact.refs.find((ref) => ref.endsWith(`@${artifact.digest}`)) ?? null
  );
}

export function artifactAddress(
  artifact: Artifact,
  reachable: readonly string[] = [],
): string | null {
  if (reachable.length === 0) return artifact.refs[0] ?? null;
  return artifact.refs.find((ref) => pullableFrom(ref, reachable)) ?? null;
}

export function pullableFrom(
  ref: string,
  reachable: readonly string[],
): boolean {
  return reachable.some(
    (registry) =>
      ref === registry ||
      ref.startsWith(`${registry}/`) ||
      registryHostOf(ref) === registry,
  );
}

export type Reach = 'none' | 'private' | 'public';

export type Auth = 'none' | 'proxy';

export const AUTH_NEEDS_A_ROUTE =
  'a Component with no route has nothing to authenticate in front of';

export function authHasARoute(state: {
  readonly reach: Reach;
  readonly auth: Auth;
}): boolean {
  return !(state.reach === 'none' && state.auth === 'proxy');
}

export interface SecretReference {
  key: string;
  version: string;
}

export interface ConfigEntry {
  name: string;
  secret: SecretReference;
}

export const DATASTORE_VARIABLE = {
  postgres: 'DATABASE_URL',
  valkey: 'REDIS_URL',
} as const satisfies Record<DatastoreEngine, string>;

export interface DatastoreAttachment {
  readonly name: string;
  readonly connection: string;
}

export interface Platform {
  os: string;
  arch: string;
}

export interface Resources {
  cpu?: string;
  memory?: string;
}

export interface Requirements {
  platform: Platform;
  resources: Resources;
}

export interface Hostname {
  canonical: string;
  vanity?: string;
}

export interface DesiredState {
  deploy: string;
  app: string;
  component: string;
  target: string;

  kind: ComponentKind;
  artifact: Artifact;

  expose?: boolean;

  reach: Reach;
  auth: Auth;

  schedule?: string;

  command?: readonly string[];
  args?: readonly string[];

  config: readonly ConfigEntry[];

  datastores?: readonly DatastoreAttachment[];

  requirements: Requirements;
  hostname: Hostname;
}

export type DesiredDocument = Omit<
  DesiredState,
  'deploy' | 'artifact' | 'hostname'
>;
