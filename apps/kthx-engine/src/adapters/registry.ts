import { createHash } from 'node:crypto';
import { canonicalGzip } from '@repo/archive/archive-format';
import { workloadIdentityToken } from '@repo/archive/federation';
import type { AdapterRegistry } from '../commands/types.ts';
import { engineEnvVar, readEnv } from '../config/env.ts';
import {
  type BuildRouteConfig,
  type StoreAdapter,
  sharedServicesOf,
  type TargetAdapter,
} from '../config/manifest.schema.ts';
import type { InstallationManifest } from '../config/manifest.ts';
import { CredentialKeyring } from '../crypto/credential-envelope.ts';
import type { Database } from '../db/client.ts';
import type { BuildRouteProfile } from '../domain/build-route.ts';
import type {
  RepositoryAuthorization,
  RepositoryHost,
} from '../domain/repository.ts';
import {
  type RepositorySourceStager,
  stageSourceBundle,
} from '../domain/source-bundle.ts';
import { functionEnvSealer } from '../functions/env.ts';
import { functionsFor } from '../functions/index.ts';
import { GitHubApp } from '../integrations/github/app.ts';
import {
  GitHubAppAuth,
  hasGitHubAppEnvIdentity,
} from '../integrations/github/app-auth.ts';
import { type Fetcher, retryTransient } from '../integrations/github/http.ts';
import { sourceDepotFor, stageArchiveBytes } from '../storage/archives.ts';
import { buildOutbox } from '../storage/build-outbox.ts';
import { cachedBundle, rememberBundle } from '../storage/bundle-cache.ts';
import { registryCredentialStore } from '../storage/registry-credentials.ts';
import { CoreSupplyChain, CosignSigner } from '../supply-chain/sign.ts';
import { KthxEngineSignatureVerifier } from '../supply-chain/signature.ts';
import { SlsaVerifier } from '../supply-chain/verify.ts';
import { logWarn } from '../telemetry/index.ts';
import type { BosunOutbox } from './build/bosun.ts';
import type { BuildAdapter } from './build/contract.ts';
import { findBuildRouteDescriptor } from './build/descriptors.ts';
import { GcpDiscovery } from './cloud-discovery.ts';
import { type CloudflareAccounts, cloudflareAccounts } from './cloudflare.ts';
import type { DatastoreAdapter } from './datastore/contract.ts';
import { CloudDatastoreAdapter } from './datastore/gcp.ts';
import { KubernetesDatastoreAdapter } from './datastore/kubernetes.ts';
import { CloudRunDeployAdapter } from './deploy/cloudrun/index.ts';
import type { DeployAdapter } from './deploy/contract.ts';
import { KubernetesApi, type TokenProvider } from './deploy/kubernetes/api.ts';
import { KubernetesDeployAdapter } from './deploy/kubernetes/index.ts';
import { clusterUsage } from './deploy/kubernetes/usage.ts';
import { PagesDeployAdapter } from './deploy/pages/index.ts';
import { StaticDeployAdapter } from './deploy/static/index.ts';
import {
  DEFAULT_ENDPOINT as VERCEL_DEFAULT_ENDPOINT,
  VercelDeployAdapter,
} from './deploy/vercel/index.ts';
import { ClusterDnsPublisher } from './dns/cluster.ts';
import type { DnsPublisher } from './dns/contract.ts';
import { type KthxClient, kthxClient } from './kthx.ts';
import type { SecretStore } from './store/contract.ts';
import {
  DEFAULT_ENDPOINT as SECRET_MANAGER_DEFAULT_ENDPOINT,
  SecretManagerStore,
} from './store/gcp-secret-manager.ts';
import { OnePasswordStore } from './store/onepassword.ts';
import { VercelSecretStore } from './store/vercel.ts';

export const SERVICE_ACCOUNT_TOKEN_PATH =
  '/var/run/secrets/kubernetes.io/serviceaccount/token';
export const IDENTITY_TOKEN_PATH_VAR = engineEnvVar(
  'KTHX_ENGINE_IDENTITY_TOKEN_PATH',
);

export class AdapterUnavailableError extends Error {
  override readonly name = 'AdapterUnavailableError';
}

export function projectedServiceAccountToken(
  path: string = SERVICE_ACCOUNT_TOKEN_PATH,
): TokenProvider {
  return async () => {
    const file = Bun.file(path);
    if (!(await file.exists())) {
      throw new AdapterUnavailableError(
        `no projected service account token at ${path}: this process cannot reach a Kubernetes Target. ` +
          'A pod needs `automountServiceAccountToken` or an explicit projected token volume.',
      );
    }
    return (await file.text()).trim();
  };
}

export function installationServiceAccountToken(
  env: Record<string, string | undefined> = Bun.env,
): TokenProvider {
  const configured = readEnv(env, IDENTITY_TOKEN_PATH_VAR)?.trim();
  return projectedServiceAccountToken(configured || SERVICE_ACCOUNT_TOKEN_PATH);
}

export interface RegistryOptions {
  readonly manifest: InstallationManifest;
  readonly db?: Database;
  readonly clock?: import('../commands/types.ts').Clock;
  readonly token?: TokenProvider;
  readonly fetch?: Fetcher;
  readonly env?: Record<string, string | undefined>;
  readonly storeToken?: () => string | Promise<string>;
  readonly vercelToken?: TokenProvider;
  readonly cloudflareToken?: TokenProvider;
  readonly kthxToken?: TokenProvider;
  readonly cloudToken?: () => string | Promise<string>;
  readonly source?: RepositorySourceStager;
}

export function createAdapterRegistry(
  options: RegistryOptions,
): AdapterRegistry {
  const token =
    options.token ?? installationServiceAccountToken(options.env ?? Bun.env);
  const kubernetes = new KubernetesDeployAdapter({
    chart: options.manifest.charts.app,
    token,
  });

  const dns = controlPlaneDnsPublisher(
    options.manifest,
    options.token ?? installationServiceAccountToken(options.env ?? Bun.env),
    options.fetch,
  );

  const env = options.env ?? Bun.env;
  const keyring = CredentialKeyring.fromEnvironment(env);
  const appAuth =
    options.db !== undefined &&
    (keyring !== null || hasGitHubAppEnvIdentity(env))
      ? new GitHubAppAuth({
          db: options.db,
          clock: options.clock ?? { now: () => new Date() },
          keyring,
          env,
          apiBaseUrl: options.manifest.github.apiBaseUrl,
          webBaseUrl: options.manifest.github.webBaseUrl,
          controlPlaneHostname: options.manifest.controlPlane.hostname,
          installationName: options.manifest.installation.name,
          appSlug: options.manifest.github.appSlug ?? null,
          webhookUrl: options.manifest.github.webhookUrl ?? null,
          ...(options.fetch ? { fetch: options.fetch } : {}),
        })
      : null;
  const app =
    appAuth === null
      ? null
      : new GitHubApp({
          baseUrl: options.manifest.github.apiBaseUrl,
          authorization: (ref) => appAuth.authorization(ref),
          appAuthorization: () => appAuth.appAuthorization(),
          ...(options.manifest.github.accounts
            ? { recognizedAccounts: options.manifest.github.accounts }
            : {}),
          onUnauthorized: (ref, authorization) =>
            appAuth.rejectedAuthorization(ref, authorization),
          principalSubject: (ref) => appAuth.principalSubject(ref),
          ...(options.fetch ? { fetch: options.fetch } : {}),
        });
  const repositoryHost: RepositoryHost | null = app;
  const repositoryAuthorization: RepositoryAuthorization | null =
    appAuth === null || app === null
      ? null
      : {
          status: () => appAuth.status(),
          setup: (userId) => appAuth.setup(userId),
          repositories: () => app.availableRepositories(),
          installationFor: (fullName) => app.installationFor(fullName),
        };
  const cloud = cloudTokenFor(options);

  const store = createSecretStore(
    options.manifest,
    options.storeToken ?? storeTokenFor(options.manifest, cloud, options.env),
    options.fetch,
  );

  const team = vercelTeam(options.env ?? Bun.env);
  const vercelStore =
    team === null
      ? null
      : new VercelSecretStore({
          baseUrl: VERCEL_DEFAULT_ENDPOINT,
          token: options.vercelToken ?? vercelToken(options.env ?? Bun.env),
          team,
          ...(options.fetch ? { fetch: options.fetch } : {}),
        });
  const supplyChain = new CoreSupplyChain(
    new SlsaVerifier(),
    new CosignSigner({ key: options.manifest.supplyChain.signer }),
    new KthxEngineSignatureVerifier({
      signerKey: options.manifest.supplyChain.signer,
    }),
  );

  const discovery = new GcpDiscovery({
    token: cloud,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });

  const cloudflare = cloudflareAccounts({
    token: options.cloudflareToken ?? cloudflareToken(options.env ?? Bun.env),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });

  const kthx = kthxFor(options);

  const outbox =
    options.db === undefined
      ? null
      : buildOutbox(options.db, () =>
          (options.clock ?? { now: () => new Date() }).now(),
        );

  const buildRoutes = new Map<string, BuildAdapter>();
  for (const route of options.manifest.build.routes) {
    const built = createBuildRoute(route, options, app, cloud, outbox);
    if (built !== null) buildRoutes.set(route.name, built);
  }

  const deployAdapters: Partial<Record<TargetAdapter, DeployAdapter>> = {
    kubernetes,
    cloudrun: new CloudRunDeployAdapter({
      token: cloud,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    }),
    static: new StaticDeployAdapter({
      token: cloud,
      federation: options.manifest.cloud.federation,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    }),
    vercel: new VercelDeployAdapter({
      token: options.vercelToken ?? vercelToken(options.env ?? Bun.env),
      artifactToken: cloud,
      zones: options.manifest.dns.zones.map((zone) => zone.name),
      federation: options.manifest.cloud.federation,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    }),
    'cloudflare-pages': new PagesDeployAdapter({
      token: options.cloudflareToken ?? cloudflareToken(options.env ?? Bun.env),
      artifactToken: cloud,
      federation: options.manifest.cloud.federation,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    }),
  };

  const datastoreAdapters: Partial<Record<TargetAdapter, DatastoreAdapter>> = {
    kubernetes: new KubernetesDatastoreAdapter({
      token:
        options.token ??
        installationServiceAccountToken(options.env ?? Bun.env),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    }),
    cloudrun: new CloudDatastoreAdapter(),
  };

  return {
    deploy(adapter: TargetAdapter): DeployAdapter | null {
      return deployAdapters[adapter] ?? null;
    },

    clusterUsage(apiServer, now) {
      return clusterUsage({ apiServer, token, fetch: options.fetch }, now);
    },

    datastore(adapter: TargetAdapter): DatastoreAdapter | null {
      return datastoreAdapters[adapter] ?? null;
    },

    build(route: string): BuildAdapter | null {
      return buildRoutes.get(route) ?? null;
    },

    store(adapter: StoreAdapter): SecretStore | null {
      if (adapter === 'vercel') return vercelStore;
      return adapter === options.manifest.secretStore.adapter ? store : null;
    },

    repository(): RepositoryHost | null {
      return repositoryHost;
    },

    registryTransport() {
      return options.fetch ?? fetch;
    },

    registryCredentials() {
      const now = () => (options.clock ?? { now: () => new Date() }).now();
      return keyring === null || options.db === undefined
        ? null
        : registryCredentialStore(options.db, keyring, now);
    },

    source() {
      if (options.source !== undefined) return options.source;
      if (app === null) return null;
      const depot = sourceDepotFor(options.manifest);
      const db = options.db;
      const defaultSourceStager: RepositorySourceStager = {
        async stageRepository(input) {
          const cached =
            db === undefined || depot === null
              ? null
              : await cachedBundle(db, depot, input.repository, input.commit);
          if (cached !== null) return cached;

          const staged = await stageSourceBundle(
            {
              kind: 'git',
              repository: input.repository,
              commit: input.commit,
              credential: input.ref,
            },
            {
              fetcher: {
                async fetchExactCommit(fetchInput) {
                  const fetched = await retryTransient(() =>
                    app.fetchExactCommit(fetchInput),
                  );
                  return { ...fetched, bytes: canonicalGzip(fetched.bytes) };
                },
              },
              depot: {
                async putImmutable(item) {
                  const archived = await stageArchiveBytes(
                    `bundle-${item.digest.replace('sha256:', '')}.tgz`,
                    item.bytes,
                    depot,
                    item.retention,
                  );
                  return { location: archived.location };
                },
              },
              signer: {
                async sign(payload) {
                  const hash = createHash('sha256')
                    .update(payload)
                    .digest('hex');
                  return {
                    keyId: options.manifest.supplyChain.signer,
                    algorithm: 'sha256',
                    value: hash,
                  };
                },
              },
              receipts: {
                async putImmutable(receipt) {
                  const bytes = new TextEncoder().encode(
                    JSON.stringify(receipt),
                  );
                  const archived = await stageArchiveBytes(
                    `receipt-${receipt.statement.subject.digest.replace('sha256:', '')}.json`,
                    bytes,
                    depot,
                  );
                  return { location: archived.location };
                },
              },
            },
            input.stagedAt,
          );
          if (db !== undefined && depot !== null) {
            await rememberBundle(
              db,
              input.repository,
              input.commit,
              staged.bundle,
              input.stagedAt,
            );
          }
          return staged.bundle;
        },
      };
      return defaultSourceStager;
    },

    repositoryAuthorization(): RepositoryAuthorization | null {
      return repositoryAuthorization;
    },

    discovery(): GcpDiscovery {
      return discovery;
    },

    cloudflare(): CloudflareAccounts {
      return cloudflare;
    },

    functions() {
      return functionsFor({
        manifest: options.manifest,
        cloudflareToken:
          options.cloudflareToken ?? cloudflareToken(options.env ?? Bun.env),
        cloudToken: cloud,
        ...(options.fetch ? { fetch: options.fetch } : {}),
      });
    },

    functionEnv() {
      return keyring === null ? null : functionEnvSealer(keyring);
    },

    supplyChain() {
      return supplyChain;
    },

    dns(): DnsPublisher | null {
      return dns;
    },

    kthx(): KthxClient | null {
      return kthx;
    },
  };
}

export function buildRouteProfiles(
  manifest: InstallationManifest,
): BuildRouteProfile[] {
  return manifest.build.routes.map((route) => {
    const descriptor = findBuildRouteDescriptor(route.adapter);
    return {
      name: route.name,
      level: descriptor?.buildLevel ?? 1,
    };
  });
}

function createBuildRoute(
  route: BuildRouteConfig,
  options: RegistryOptions,
  app: GitHubApp | null,
  cloud: TokenProvider,
  outbox: BosunOutbox | null,
): BuildAdapter | null {
  const descriptor = findBuildRouteDescriptor(route.adapter);
  if (!descriptor) return null;
  const token =
    options.token ?? installationServiceAccountToken(options.env ?? Bun.env);
  return descriptor.create(route, {
    manifest: options.manifest,
    app,
    cloud,
    token,
    outbox,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.env ? { env: options.env } : {}),
  });
}

function controlPlaneDnsPublisher(
  manifest: InstallationManifest,
  token: TokenProvider,
  fetch?: Fetcher,
): DnsPublisher | null {
  const target = manifest.targets.find(
    (candidate) =>
      candidate.vessel === manifest.installation.controlPlaneVessel &&
      candidate.adapter === 'kubernetes',
  );
  if (target === undefined || target.adapter !== 'kubernetes') return null;
  if (target.connection === undefined) return null;

  const vessel = manifest.vessels.find(
    (candidate) => candidate.name === target.vessel,
  );
  if (vessel === undefined || vessel.kind !== 'cluster') return null;
  if (vessel.location === undefined) return null;

  return new ClusterDnsPublisher({
    api: new KubernetesApi({
      apiServer: vessel.location.apiServer,
      token,
      ...(fetch === undefined ? {} : { fetch }),
    }),
    namespace: target.connection.delivery.namespace,
  });
}

function cloudTokenFor(options: RegistryOptions): TokenProvider {
  if (options.cloudToken !== undefined) return options.cloudToken;

  const federation = options.manifest.cloud.federation;
  if (federation === null) {
    return () => {
      throw new AdapterUnavailableError(
        'this installation configured no cloud federation, so it cannot reach a cloud Target',
      );
    };
  }
  return workloadIdentityToken({
    ...federation,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
}

export const KTHX_URL_VARIABLE = engineEnvVar('KTHX_ENGINE_KTHX_URL');
export const KTHX_ZONE_VARIABLE = engineEnvVar('KTHX_ENGINE_KTHX_ZONE');
export const KTHX_TOKEN_PATH_VARIABLE = engineEnvVar(
  'KTHX_ENGINE_KTHX_TOKEN_PATH',
);

const KTHX_VARIABLES = [
  KTHX_URL_VARIABLE,
  KTHX_ZONE_VARIABLE,
  KTHX_TOKEN_PATH_VARIABLE,
] as const;

let kthxGapLogged = false;

function kthxFor(options: RegistryOptions): KthxClient | null {
  const env = options.env ?? Bun.env;
  const [url, zone, tokenPath] = KTHX_VARIABLES.map(
    (variable) => readEnv(env, variable)?.trim() || null,
  );
  if (url && zone && tokenPath) {
    return kthxClient({
      url,
      zone,
      token: options.kthxToken ?? projectedServiceAccountToken(tokenPath),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  }
  const missing = KTHX_VARIABLES.filter(
    (variable) => !readEnv(env, variable)?.trim(),
  );
  if (missing.length < KTHX_VARIABLES.length && !kthxGapLogged) {
    kthxGapLogged = true;
    logWarn('kthx sites are off: a kthx variable is missing', {
      missing: missing.join(', '),
    });
  }
  return null;
}

export const STORE_TOKEN_VARIABLE = engineEnvVar('KTHX_ENGINE_STORE_TOKEN');

export function storeToken(env: Record<string, string | undefined> = Bun.env) {
  return (): string => {
    const token = readEnv(env, STORE_TOKEN_VARIABLE)?.trim();
    if (!token) {
      throw new AdapterUnavailableError(
        `${STORE_TOKEN_VARIABLE} is not set: this installation cannot write to its secret store`,
      );
    }
    return token;
  };
}

export const VERCEL_TOKEN_VARIABLE = engineEnvVar('KTHX_ENGINE_VERCEL_TOKEN');

export const VERCEL_TEAM_VARIABLE = engineEnvVar('KTHX_ENGINE_VERCEL_TEAM');

export function vercelTeam(
  env: Record<string, string | undefined> = Bun.env,
): string | null {
  return readEnv(env, VERCEL_TEAM_VARIABLE)?.trim() || null;
}

export function vercelToken(
  env: Record<string, string | undefined> = Bun.env,
): TokenProvider {
  return (): string => {
    const token = readEnv(env, VERCEL_TOKEN_VARIABLE)?.trim();
    if (!token) {
      throw new AdapterUnavailableError(
        `${VERCEL_TOKEN_VARIABLE} is not set: this installation cannot reach a Vercel Target`,
      );
    }
    return token;
  };
}

export const CLOUDFLARE_TOKEN_VARIABLE = engineEnvVar(
  'KTHX_ENGINE_CLOUDFLARE_TOKEN',
);

export function cloudflareToken(
  env: Record<string, string | undefined> = Bun.env,
): TokenProvider {
  return (): string => {
    const token = readEnv(env, CLOUDFLARE_TOKEN_VARIABLE)?.trim();
    if (!token) {
      throw new AdapterUnavailableError(
        `${CLOUDFLARE_TOKEN_VARIABLE} is not set: this installation cannot reach a Cloudflare Target`,
      );
    }
    return token;
  };
}

export function storeTokenFor(
  manifest: InstallationManifest,
  cloud: TokenProvider,
  env: Record<string, string | undefined> = Bun.env,
): () => string | Promise<string> {
  const adapter = manifest.secretStore.adapter satisfies StoreAdapter;
  switch (adapter) {
    case 'gcp-secret-manager':
      return cloud;
    case 'onepassword':
      return storeToken(env);
  }
}

export function createSecretStore(
  manifest: InstallationManifest,
  token: () => string | Promise<string> = storeToken(),
  fetch?: Fetcher,
): SecretStore {
  const { secretStoreContainer } = sharedServicesOf(manifest);
  const adapter = manifest.secretStore.adapter satisfies StoreAdapter;
  const baseUrl =
    manifest.secretStore.endpoint ??
    (adapter === 'gcp-secret-manager' ? SECRET_MANAGER_DEFAULT_ENDPOINT : null);
  if (baseUrl === null) {
    throw new Error(
      'this installation’s secretStore has no endpoint, and the onepassword ' +
        'adapter has no default for it — a self-hosted Connect server has no ' +
        'universal address to assume',
    );
  }
  const endpoint = { baseUrl, token, ...(fetch ? { fetch } : {}) };
  switch (adapter) {
    case 'onepassword':
      return new OnePasswordStore({ ...endpoint, vault: secretStoreContainer });
    case 'gcp-secret-manager':
      return new SecretManagerStore({
        ...endpoint,
        project: secretStoreContainer,
      });
  }
}
