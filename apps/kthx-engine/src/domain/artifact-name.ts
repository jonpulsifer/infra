const PATH_COMPONENT = /^[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*$/;

export function isPathComponent(value: string): boolean {
  return value.length > 0 && value.length <= 63 && PATH_COMPONENT.test(value);
}

export interface ArtifactRepositoryParts {
  readonly registries: readonly string[];
  readonly app: string;
  readonly component: string;
}

export function componentRepositories(
  parts: ArtifactRepositoryParts,
): readonly string[] | null {
  if (!isPathComponent(parts.app)) return null;
  if (!isPathComponent(parts.component)) return null;
  return parts.registries.map((registry) =>
    registryFlavour(registryHostOf(registry)) === 'dockerHub'
      ? `${registry}/${parts.app}-${parts.component}`
      : `${registry}/${parts.app}/${parts.component}`,
  );
}

export function registryHostOf(reference: string): string {
  return reference.split('/')[0] ?? '';
}

export function isRegistryNamespace(value: string): boolean {
  const [host, ...path] = value.split('/');
  if (host === undefined || path.length === 0) return false;
  if (!isRegistryHost(host)) return false;
  return path.every((segment) => isPathComponent(segment));
}

function isRegistryHost(host: string): boolean {
  const [name, port, ...rest] = host.split(':');
  if (name === undefined || rest.length > 0) return false;
  if (port !== undefined && !/^[0-9]{1,5}$/.test(port)) return false;
  if (name === 'localhost') return true;
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(
    name,
  );
}

export type RegistryFlavour =
  | 'artifactRegistry'
  | 'dockerHub'
  | 'ghcr'
  | 'other';

const DOCKER_HUB_HOSTS: ReadonlySet<string> = new Set([
  'docker.io',
  'index.docker.io',
  'registry-1.docker.io',
]);

const DOCKER_HUB_API_HOST = 'registry-1.docker.io';

export function registryFlavour(host: string): RegistryFlavour {
  const name = host.split(':')[0] ?? host;
  if (DOCKER_HUB_HOSTS.has(name)) return 'dockerHub';
  if (name === 'ghcr.io') return 'ghcr';
  if (
    name.endsWith('.pkg.dev') ||
    name === 'gcr.io' ||
    name.endsWith('.gcr.io')
  )
    return 'artifactRegistry';
  return 'other';
}

export function publishableRegistries(input: {
  readonly registries: readonly string[];
  readonly selfAuthorized: readonly RegistryFlavour[];
  readonly storedHosts?: ReadonlySet<string>;
}): string[] {
  return input.registries.filter((registry) => {
    const host = registryHostOf(registry);
    return (
      input.selfAuthorized.includes(registryFlavour(host)) ||
      (input.storedHosts?.has(host) ?? false)
    );
  });
}

export function registryApiBase(host: string): string {
  const name = host.split(':')[0] ?? host;
  const authority = DOCKER_HUB_HOSTS.has(name) ? DOCKER_HUB_API_HOST : host;
  return `https://${authority}/v2/`;
}

export function bundleTag(bundleDigest: string): string {
  return bundleDigest.replace(':', '-');
}

export const MOVING_TAG = 'latest';

export function artifactTags(bundleDigest: string): readonly string[] {
  return [bundleTag(bundleDigest), MOVING_TAG];
}

export function artifactSummary(
  build:
    | {
        readonly artifactType: string;
        readonly artifactDigest: string | null;
        readonly commit: string | null;
      }
    | null
    | undefined,
): string {
  if (!build) return 'none';
  if (build.artifactDigest) {
    return `${build.artifactType} · ${build.artifactDigest.slice(0, 12)}`;
  }
  if (build.commit) {
    return `${build.artifactType} from ${build.commit.slice(0, 7)}`;
  }
  return 'none';
}
