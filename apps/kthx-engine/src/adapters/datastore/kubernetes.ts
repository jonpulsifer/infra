import type { TargetAdapter } from '../../config/manifest.schema.ts';
import { DATASTORE_NAME_LIMIT, isLabel } from '../../domain/naming.ts';
import {
  datastoreNamespaceFor,
  type KubernetesAdapterConnection,
  targetLabel,
} from '../../domain/target.ts';
import type {
  DeployPhase,
  DeployTarget,
  FailureReason,
} from '../deploy/contract.ts';
import {
  type Fetcher,
  KubernetesApi,
  type KubernetesObject,
  KubernetesRequestError,
  type TokenProvider,
} from '../deploy/kubernetes/api.ts';
import { REJECTION_EVENTS } from '../deploy/kubernetes/diagnose.ts';
import type {
  DatastoreAdapter,
  DatastoreConnection,
  DatastoreEngine,
  DatastoreRef,
  DatastoreRequest,
  DatastoreState,
} from './contract.ts';

export const ENGINE_KINDS = {
  postgres: {
    apiVersion: 'postgresql.cnpg.io/v1',
    kind: 'Cluster',
    plural: 'clusters',
    podLabel: 'cnpg.io/cluster',
  },
  valkey: {
    apiVersion: 'valkey.io/v1alpha1',
    kind: 'ValkeyCluster',
    plural: 'valkeyclusters',
    podLabel: 'valkey.io/cluster',
  },
} as const satisfies Record<
  DatastoreEngine,
  { apiVersion: string; kind: string; plural: string; podLabel: string }
>;

const NETWORK_POLICY = {
  apiVersion: 'networking.k8s.io/v1',
  kind: 'NetworkPolicy',
  plural: 'networkpolicies',
} as const;

const OBJECT_STORE = {
  apiVersion: 'barmancloud.cnpg.io/v1',
  kind: 'ObjectStore',
  plural: 'objectstores',
} as const;

const SCHEDULED_BACKUP = {
  apiVersion: 'postgresql.cnpg.io/v1',
  kind: 'ScheduledBackup',
  plural: 'scheduledbackups',
} as const;

const BARMAN_PLUGIN = 'barman-cloud.cloudnative-pg.io';

const VALKEY_RESOURCE_PREFIX = 'valkey-';

export interface KubernetesDatastoreOptions {
  readonly token: TokenProvider;
  readonly fetch?: Fetcher;
}

export class DatastoreRequestError extends Error {
  override readonly name = 'DatastoreRequestError';
}

export class KubernetesDatastoreAdapter implements DatastoreAdapter {
  readonly adapter: TargetAdapter = 'kubernetes';
  readonly engines: readonly DatastoreEngine[] = ['postgres', 'valkey'];

  constructor(private readonly options: KubernetesDatastoreOptions) {}

  async provision(
    target: DeployTarget,
    request: DatastoreRequest,
  ): Promise<DatastoreRef> {
    const connection = connectionOf(target);
    if (connection === null) {
      throw new DatastoreRequestError(
        `${targetLabel(target)} is not a Kubernetes Target`,
      );
    }
    if (!isLabel(request.name) || request.name.length > DATASTORE_NAME_LIMIT) {
      throw new DatastoreRequestError(
        `"${request.name}" is not a usable datastore name: one DNS label of at most ${DATASTORE_NAME_LIMIT} characters`,
      );
    }

    const namespace = datastoreNamespaceFor(connection);
    const api = this.api(connection);
    const size = `${request.storageGiB}Gi`;
    const object =
      request.engine === 'postgres'
        ? postgresObject(
            namespace,
            request.name,
            size,
            await storeIn(api, namespace),
            request.serverName ?? null,
          )
        : valkeyObject(namespace, request.name, size);
    await api.apply(object, ENGINE_KINDS[request.engine].plural);
    return refOf(request.engine, namespace, request.name);
  }

  async observe(
    target: DeployTarget,
    ref: DatastoreRef,
  ): Promise<DatastoreState | null> {
    const connection = connectionOf(target);
    const parsed = parseRef(ref);
    if (connection === null || parsed === null) return null;

    const kind = ENGINE_KINDS[parsed.engine];
    const api = this.api(connection);
    const object = await api.get({
      apiVersion: kind.apiVersion,
      plural: kind.plural,
      namespace: parsed.namespace,
      name: parsed.name,
    });
    if (object === null) return null;

    const status =
      parsed.engine === 'postgres'
        ? postgresStatus(object)
        : valkeyStatus(object);
    const connectionRef =
      status.phase === 'LIVE' ? await this.connectionFor(api, parsed) : null;

    const detail =
      status.phase === 'LIVE'
        ? status.detail
        : ((await this.refusal(api, parsed)) ?? status.detail);

    return {
      ref,
      phase: status.phase,
      connection: connectionRef,
      ...(status.reason === undefined ? {} : { reason: status.reason }),
      ...(detail === undefined ? {} : { detail }),
    };
  }

  async describe(
    target: DeployTarget,
    ref: DatastoreRef,
  ): Promise<KubernetesObject | null> {
    const connection = connectionOf(target);
    const parsed = parseRef(ref);
    if (connection === null || parsed === null) return null;

    const kind = ENGINE_KINDS[parsed.engine];
    return await this.api(connection).get({
      apiVersion: kind.apiVersion,
      plural: kind.plural,
      namespace: parsed.namespace,
      name: parsed.name,
    });
  }

  async destroy(target: DeployTarget, ref: DatastoreRef): Promise<void> {
    const connection = connectionOf(target);
    const parsed = parseRef(ref);
    if (connection === null || parsed === null) return;

    const kind = ENGINE_KINDS[parsed.engine];
    await this.api(connection).delete({
      apiVersion: kind.apiVersion,
      plural: kind.plural,
      namespace: parsed.namespace,
      name: parsed.name,
    });
    if (parsed.namespace !== datastoreNamespaceFor(connection)) return;
    await this.api(connection).delete({
      ...NETWORK_POLICY,
      namespace: parsed.namespace,
      name: policyName(parsed.name),
    });
    if (parsed.engine === 'postgres') {
      await this.api(connection).delete({
        ...SCHEDULED_BACKUP,
        namespace: parsed.namespace,
        name: parsed.name,
      });
    }
  }

  async protect(
    target: DeployTarget,
    ref: DatastoreRef,
    serverName: string | null = null,
  ): Promise<boolean> {
    const connection = connectionOf(target);
    const parsed = parseRef(ref);
    if (connection === null || parsed === null) return false;
    if (parsed.engine !== 'postgres') return false;
    if (parsed.namespace !== datastoreNamespaceFor(connection)) return false;

    const api = this.api(connection);
    const store = await storeIn(api, parsed.namespace);
    if (store === null) return false;

    const live = await api.get({
      apiVersion: ENGINE_KINDS.postgres.apiVersion,
      plural: ENGINE_KINDS.postgres.plural,
      namespace: parsed.namespace,
      name: parsed.name,
    });
    const spec = live?.spec as
      | { storage?: { size?: unknown }; plugins?: { name?: string }[] }
      | undefined;
    const size = spec?.storage?.size;
    if (typeof size !== 'string') return false;

    await api.apply(
      postgresObject(parsed.namespace, parsed.name, size, store, serverName),
      ENGINE_KINDS.postgres.plural,
    );
    const archiving = (spec?.plugins ?? []).some(
      (plugin) => plugin.name === BARMAN_PLUGIN,
    );
    if (archiving && postgresStatus(live!).phase === 'LIVE') {
      await api.apply(
        scheduledBackup(parsed.namespace, parsed.name),
        SCHEDULED_BACKUP.plural,
      );
    }
    return true;
  }

  async permit(
    target: DeployTarget,
    ref: DatastoreRef,
    namespaces: readonly string[],
  ): Promise<boolean> {
    const connection = connectionOf(target);
    const parsed = parseRef(ref);
    if (connection === null || parsed === null) return false;
    if (parsed.namespace !== datastoreNamespaceFor(connection)) return false;

    const ownPods = {
      matchLabels: { [ENGINE_KINDS[parsed.engine].podLabel]: parsed.name },
    };

    const api = this.api(connection);
    if (namespaces.length === 0) {
      await api.delete({
        ...NETWORK_POLICY,
        namespace: parsed.namespace,
        name: policyName(parsed.name),
      });
      return true;
    }

    await api.apply(
      {
        apiVersion: NETWORK_POLICY.apiVersion,
        kind: NETWORK_POLICY.kind,
        metadata: {
          name: policyName(parsed.name),
          namespace: parsed.namespace,
          labels: {
            'app.kubernetes.io/managed-by': 'kthx-engine',
            'app.kubernetes.io/part-of': 'kthx',
          },
        },
        spec: {
          podSelector: ownPods,
          policyTypes: ['Ingress'],
          ingress: [
            {
              from: [
                { podSelector: ownPods },
                ...namespaces.map((namespace) => ({
                  namespaceSelector: {
                    matchLabels: { 'kubernetes.io/metadata.name': namespace },
                  },
                })),
              ],
            },
          ],
        },
      },
      NETWORK_POLICY.plural,
    );
    return true;
  }

  private async refusal(
    api: KubernetesApi,
    parsed: ParsedRef,
  ): Promise<string | undefined> {
    const events = await api
      .list({ apiVersion: 'v1', plural: 'events', namespace: parsed.namespace })
      .catch(() => null);
    if (events === null) return undefined;

    const stems = [parsed.name, `${VALKEY_RESOURCE_PREFIX}${parsed.name}`];
    const refusals = (events as readonly RefusalEvent[]).filter((event) => {
      const involved = event.involvedObject?.name;
      return (
        event.type === 'Warning' &&
        event.reason !== undefined &&
        REJECTION_EVENTS.has(event.reason) &&
        involved !== undefined &&
        stems.some(
          (stem) => involved === stem || involved.startsWith(`${stem}-`),
        )
      );
    });
    if (refusals.length === 0) return undefined;

    let latest = refusals[0]!;
    for (const event of refusals) {
      if (timeOf(event) > timeOf(latest)) latest = event;
    }
    return latest.message ?? latest.reason;
  }

  private api(connection: KubernetesAdapterConnection): KubernetesApi {
    return new KubernetesApi({
      apiServer: connection.apiServer,
      token: this.options.token,
      ...(this.options.fetch === undefined
        ? {}
        : { fetch: this.options.fetch }),
    });
  }

  private async connectionFor(
    api: KubernetesApi,
    parsed: ParsedRef,
  ): Promise<DatastoreConnection | null> {
    if (parsed.engine === 'postgres') {
      return `secret://${parsed.namespace}/${parsed.name}-app`;
    }
    const service = `${VALKEY_RESOURCE_PREFIX}${parsed.name}`;
    const found = await api.get({
      apiVersion: 'v1',
      plural: 'services',
      namespace: parsed.namespace,
      name: service,
    });
    return found === null
      ? null
      : `redis://${service}.${parsed.namespace}.svc:6379`;
  }
}

function metadataOf(
  namespace: string,
  name: string,
): KubernetesObject['metadata'] {
  return {
    name,
    namespace,
    labels: {
      'app.kubernetes.io/managed-by': 'kthx-engine',
      'app.kubernetes.io/name': name,
    },
  };
}

function postgresObject(
  namespace: string,
  name: string,
  size: string,
  store: string | null,
  serverName: string | null,
): KubernetesObject {
  const kind = ENGINE_KINDS.postgres;
  return {
    apiVersion: kind.apiVersion,
    kind: kind.kind,
    metadata: metadataOf(namespace, name),
    spec: {
      instances: 1,
      ...(store === null
        ? {}
        : {
            plugins: [
              {
                name: BARMAN_PLUGIN,
                isWALArchiver: true,
                parameters: {
                  barmanObjectName: store,
                  ...(serverName === null ? {} : { serverName }),
                },
              },
            ],
          }),
      bootstrap: {
        initdb: {
          database: identifier(name),
          owner: identifier(name),
        },
      },
      storage: { size },
    },
  };
}

function valkeyObject(
  namespace: string,
  name: string,
  size: string,
): KubernetesObject {
  const kind = ENGINE_KINDS.valkey;
  return {
    apiVersion: kind.apiVersion,
    kind: kind.kind,
    metadata: metadataOf(namespace, name),
    spec: {
      shards: 1,
      replicas: 0,
      persistence: { size },
      podSecurityContext: {
        runAsNonRoot: true,
        runAsUser: 999,
        runAsGroup: 1000,
        fsGroup: 1000,
        seccompProfile: { type: 'RuntimeDefault' },
      },
      containers: [
        {
          name: 'server',
          securityContext: {
            allowPrivilegeEscalation: false,
            capabilities: { drop: ['ALL'] },
          },
        },
      ],
      exporter: { enabled: false },
    },
  };
}

function scheduledBackup(namespace: string, name: string): KubernetesObject {
  return {
    apiVersion: SCHEDULED_BACKUP.apiVersion,
    kind: SCHEDULED_BACKUP.kind,
    metadata: metadataOf(namespace, name),
    spec: {
      schedule: backupSchedule(name),
      method: 'plugin',
      immediate: true,
      backupOwnerReference: 'self',
      cluster: { name },
      pluginConfiguration: { name: BARMAN_PLUGIN },
    },
  };
}

function backupSchedule(name: string): string {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return `0 ${hash % 60} 6 * * *`;
}

async function storeIn(
  api: KubernetesApi,
  namespace: string,
): Promise<string | null> {
  const stores = await api
    .list({
      apiVersion: OBJECT_STORE.apiVersion,
      plural: OBJECT_STORE.plural,
      namespace,
    })
    .catch((error: unknown) => {
      if (error instanceof KubernetesRequestError && error.status === 403) {
        return null;
      }
      throw error;
    });
  if (stores === null || stores.length !== 1) return null;
  return stores[0]!.metadata.name;
}

interface RefusalEvent {
  type?: string;
  reason?: string;
  message?: string;
  lastTimestamp?: string;
  eventTime?: string;
  involvedObject?: { name?: string };
}

function timeOf(event: RefusalEvent): string {
  return event.lastTimestamp ?? event.eventTime ?? '';
}

interface EngineStatus {
  phase: DeployPhase;
  reason?: FailureReason;
  detail?: string;
}

function postgresStatus(object: KubernetesObject): EngineStatus {
  const status = object.status as
    | {
        phase?: string;
        conditions?: { type?: string; status?: string; message?: string }[];
      }
    | undefined;
  const ready = (status?.conditions ?? []).find(
    (condition) => condition.type === 'Ready',
  );
  if (ready?.status === 'True') return { phase: 'LIVE' };
  if (ready?.status === 'False') {
    return {
      phase: 'WAITING',
      ...(ready.message === undefined ? {} : { detail: ready.message }),
    };
  }
  return { phase: 'WAITING' };
}

function valkeyStatus(object: KubernetesObject): EngineStatus {
  const status = object.status as
    | { state?: string; reason?: string; message?: string }
    | undefined;
  const detail = status?.message ?? status?.reason;
  if (status?.state === 'Ready') return { phase: 'LIVE' };
  if (status?.state === 'Degraded') {
    return {
      phase: 'FAILED',
      reason: 'UNHEALTHY',
      ...(detail === undefined ? {} : { detail }),
    };
  }
  return {
    phase: 'WAITING',
    ...(detail === undefined ? {} : { detail }),
  };
}

interface ParsedRef {
  engine: DatastoreEngine;
  namespace: string;
  name: string;
}

function refOf(
  engine: DatastoreEngine,
  namespace: string,
  name: string,
): DatastoreRef {
  return `${engine}/${namespace}/${name}`;
}

function policyName(name: string): string {
  return `spindrift-${name}`;
}

function parseRef(ref: DatastoreRef): ParsedRef | null {
  const [engine, namespace, name, ...rest] = ref.split('/');
  if (rest.length > 0 || namespace === undefined || name === undefined) {
    return null;
  }
  if (engine !== 'postgres' && engine !== 'valkey') return null;
  return { engine, namespace, name };
}

function connectionOf(
  target: DeployTarget,
): KubernetesAdapterConnection | null {
  return target.connection.adapter === 'kubernetes' ? target.connection : null;
}

function identifier(name: string): string {
  return name.replace(/-/g, '_');
}
