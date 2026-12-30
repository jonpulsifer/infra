import type {
  StoreAdapter,
  TargetAdapter,
} from '../../../config/manifest.schema.ts';
import {
  type PolicyEngineState,
  type Prerequisite,
  type PrerequisiteResult,
  prerequisitesFor,
  type TargetDiscovery,
  type TargetInspection,
} from '../../../domain/capabilities.ts';
import type {
  ArtifactType,
  DesiredState,
} from '../../../domain/desired-state.ts';
import {
  appNamespaceFor,
  type KubernetesAdapterConnection,
  type KubernetesDelivery,
  namespaceRefusal,
  targetLabel,
} from '../../../domain/target.ts';
import { workloadName } from '../../../domain/workload-name.ts';
import { ENGINE_KINDS as DATASTORE_ENGINE_KINDS } from '../../datastore/kubernetes.ts';
import type {
  ClusterProbe,
  DeployAdapter,
  DeployEvent,
  DeployPhase,
  DeployRef,
  DeployTarget,
  DeployVerdict,
  JobExecution,
  JobRuns,
  ObservedState,
  Restarted,
  RunOptions,
  RuntimeLogEntry,
  RuntimeLogPage,
  RuntimeLogSubject,
  RuntimeLogTailOptions,
  StartedRun,
} from '../contract.ts';
import { RESTART_STAMP } from '../contract.ts';
import { type DeployEvents, deployEvents, internalFailure } from '../events.ts';
import {
  type Fetcher,
  KubernetesApi,
  type KubernetesObject,
  KubernetesRequestError,
  type TokenProvider,
} from './api.ts';
import { diagnose, evidence, type Observed } from './diagnose.ts';
import {
  chartSourceKind,
  HELM_RELEASE,
  helmRelease,
  helmReleaseStatus,
  helmReleaseValues,
  OCI_REPOSITORY,
} from './flux-helmrelease.ts';
import { HTTP_ROUTE, unroutable } from './http-route.ts';
import type { DeliveryStatus } from './status.ts';
import {
  chartValues,
  imageReference,
  routed,
  VALUES_CONTRACT,
} from './values.ts';

export interface KubernetesAdapterOptions {
  readonly chart: string;
  readonly token: TokenProvider;
  readonly fetch?: Fetcher;
  readonly pollIntervalMs?: number;
  readonly timeoutMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
}

const DEFAULT_POLL_MS = 1_000;
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1_000;
const LOOK_INTERVAL_MS = 10_000;
const RUNTIME_LOG_LIMIT_BYTES = 256 * 1024;

const STORE_PROVIDERS: Record<string, StoreAdapter> = {
  gcpsm: 'gcp-secret-manager',
};

const ENGINE_KINDS = DATASTORE_ENGINE_KINDS;

const POLICY = {
  apiVersion: 'kyverno.io/v1',
  kind: 'ClusterPolicy',
  plural: 'clusterpolicies',
} as const;

const EGRESS_POLICY = {
  apiVersion: 'cilium.io/v2',
  kind: 'CiliumNetworkPolicy',
} as const;

const EXTERNAL_SECRET = {
  apiVersion: 'external-secrets.io/v1',
  plural: 'externalsecrets',
} as const;

const SECRET_STORE = {
  apiVersion: 'external-secrets.io/v1',
  kind: 'ClusterSecretStore',
  plural: 'clustersecretstores',
} as const;

const CRON_JOB = {
  apiVersion: 'batch/v1',
  kind: 'CronJob',
  plural: 'cronjobs',
} as const;

const JOB = { apiVersion: 'batch/v1', kind: 'Job', plural: 'jobs' } as const;

const JOB_NAME_LABEL = 'batch.kubernetes.io/job-name';

const MANUAL_RUN = 'cronjob.kubernetes.io/instantiate';

const RUN_WITH = 'kthx.dev/run-with';

const DEPLOY_LABEL = 'kthx.dev/deploy';

const VALUES_CONTRACT_KEY = 'kthx.dev/values-contract';

const ENGINE_MANAGERS = ['kthx-engine'];

const RUN_NAME_LIMIT = 57;

const POD_SECURITY_PREFIX = 'pod-security.kubernetes.io/';

const GATEWAY = {
  apiVersion: 'gateway.networking.k8s.io/v1',
  kind: 'Gateway',
  plural: 'gateways',
} as const;

export class KubernetesDeployAdapter implements DeployAdapter {
  readonly adapter: TargetAdapter = 'kubernetes';
  readonly artifactTypes: readonly ArtifactType[] = ['image'];

  private readonly events: DeployEvents;

  constructor(private readonly options: KubernetesAdapterOptions) {
    this.events = deployEvents(options.now);
  }

  async *apply(
    target: DeployTarget,
    desired: DesiredState,
  ): AsyncGenerator<DeployEvent, DeployVerdict, void> {
    const connection = this.connectionOf(target);
    if (connection === null) {
      return internalFailure('this Target is not a Kubernetes Target');
    }
    if (!this.artifactTypes.includes(desired.artifact.type)) {
      yield this.events.status('FAILED', { reason: 'INTERNAL' });
      return internalFailure(
        `kubernetes does not accept a ${desired.artifact.type} artifact`,
      );
    }
    const image = imageReference(desired, connection.reachableRegistries ?? []);
    if (image === null) {
      yield this.events.status('FAILED', { reason: 'INTERNAL' });
      return internalFailure('the artifact carries no address to pull it by');
    }

    const refusal = namespaceRefusal(connection, desired.app);
    if (refusal !== null) {
      yield this.events.status('FAILED', { reason: 'INTERNAL' });
      return internalFailure(refusal);
    }

    const api = this.api(connection);
    const admission = await this.admissionLabels(api, connection);
    const object = this.deliveryObject(connection, desired, image, admission);
    const ref = refOf(connection.delivery.flavour, object);

    yield this.events.status('APPLYING', { resource: resourceLabel(object) });
    try {
      if (connection.delivery.flavour === 'flux-helmrelease') {
        await this.ensureNamespace(
          api,
          appNamespaceFor(connection, desired.app),
          admission,
        );
      }
      await api.apply(object, pluralOf(connection.delivery.flavour));
    } catch (cause) {
      const verdict = writeFailure(cause, ref);
      yield this.events.status('FAILED', { reason: verdict.reason });
      return verdict;
    }
    yield this.events.log(
      `applied ${resourceLabel(object)}`,
      resourceLabel(object),
    );

    return yield* this.awaitVerdict(api, connection, desired, object, ref);
  }

  async observe(
    target: DeployTarget,
    ref: DeployRef,
  ): Promise<ObservedState | null> {
    const connection = this.connectionOf(target);
    if (connection === null) return null;
    const parsed = parseRef(ref);
    if (parsed === null) return null;

    const api = this.api(connection);
    const object = await api.get({
      apiVersion: apiVersionOf(parsed.flavour),
      plural: pluralOf(parsed.flavour),
      namespace: parsed.namespace,
      name: parsed.name,
    });
    if (object === null) return null;

    const status = await this.workloadStatus(
      api,
      parsed.flavour,
      object,
      statusOf(parsed.flavour, object),
    );
    return {
      ref,
      phase: status.phase,
      artifactDigest: appliedDigest(parsed.flavour, object),
      ...(status.reason === undefined ? {} : { reason: status.reason }),
      ...(status.detail === undefined ? {} : { detail: status.detail }),
      ...(status.debug === undefined ? {} : { debug: status.debug }),
    };
  }

  private async workloadStatus(
    api: KubernetesApi,
    flavour: Flavour,
    object: KubernetesObject,
    status: DeliveryStatus,
  ): Promise<DeliveryStatus> {
    if (status.phase !== 'LIVE') return status;
    const placed = placedWorkload(flavour, object);
    if (placed === null || placed.kind === 'job') return status;

    const [deployment] =
      (await api
        .list(
          {
            apiVersion: 'apps/v1',
            plural: 'deployments',
            namespace: placed.namespace,
          },
          { labelSelector: placed.selector },
        )
        .catch(() => null)) ?? [];
    if (deployment === undefined) return status;
    const available = conditionOf(deployment, 'Available');
    if (available?.status !== 'False') return status;

    const observed = await this.readOnRed(api, placed.namespace, placed);
    const diagnosis = diagnose(
      observed,
      available.message ?? 'the workload is no longer available',
    );
    return {
      phase: 'FAILED',
      reason: diagnosis.reason,
      detail: diagnosis.detail,
      debug: {
        delivery: status.debug,
        workload: conditionsOf(deployment),
        diagnosis: diagnosis.debug,
      },
    };
  }

  async destroy(target: DeployTarget, ref: DeployRef): Promise<void> {
    const connection = this.connectionOf(target);
    if (connection === null) return;
    const parsed = parseRef(ref);
    if (parsed === null) return;
    await this.api(connection).delete({
      apiVersion: apiVersionOf(parsed.flavour),
      plural: pluralOf(parsed.flavour),
      namespace: parsed.namespace,
      name: parsed.name,
    });
  }

  async sweepApp(target: DeployTarget, app: string): Promise<void> {
    const connection = this.connectionOf(target);
    if (connection === null) return;
    const name = appNamespaceFor(connection, app);
    const api = this.api(connection);
    const namespace = await api.get({
      apiVersion: 'v1',
      plural: 'namespaces',
      name,
    });
    if (namespace === null) return;
    const labels = (namespace.metadata?.labels ?? {}) as Record<string, string>;
    if (
      !ENGINE_MANAGERS.includes(labels['app.kubernetes.io/managed-by'] ?? '')
    ) {
      throw new Error(
        `namespace ${name} carries no ${ENGINE_MANAGERS.map((m) => `app.kubernetes.io/managed-by=${m}`).join(' or ')}, so it is not the engine's to delete`,
      );
    }
    await api.delete({ apiVersion: 'v1', plural: 'namespaces', name });
  }

  async tail(
    target: DeployTarget,
    subject: RuntimeLogSubject,
    options: RuntimeLogTailOptions = {},
  ): Promise<RuntimeLogPage> {
    const connection = this.connectionOf(target);
    if (connection === null) {
      return { kind: 'stream', entries: [], cursor: null, reach: 0 };
    }
    const api = this.api(connection);
    const selector = [
      `app.kubernetes.io/name=${subject.component}`,
      `app.kubernetes.io/part-of=${subject.app}`,
      ...(subject.execution === undefined
        ? []
        : [`${JOB_NAME_LABEL}=${subject.execution}`]),
    ].join(',');
    const pods =
      (await api.list(
        { apiVersion: 'v1', plural: 'pods' },
        { labelSelector: selector },
      )) ?? [];
    const consumed = runtimeCursor(options.after);
    const identities = new Set(pods.map(runtimePodIdentity));
    const next = Object.fromEntries(
      Object.entries(consumed).filter(([identity]) => identities.has(identity)),
    );
    const entries: RuntimeLogEntry[] = [];
    const limit = Math.max(1, options.limit ?? 200);

    for (const pod of [...pods].sort((a, b) =>
      a.metadata.name.localeCompare(b.metadata.name),
    )) {
      if (entries.length >= limit) break;
      const identity = runtimePodIdentity(pod);
      const prior = consumed[identity];
      const text = await api.logs(
        pod.metadata.namespace ?? '',
        pod.metadata.name,
        {
          container: 'app',
          timestamps: true,
          ...(prior === undefined
            ? { tailLines: limit }
            : { sinceTime: prior.at }),
          limitBytes: RUNTIME_LOG_LIMIT_BYTES,
        },
      );
      if (text === null) continue;
      const lines = text.split('\n').filter((line) => line.length > 0);
      const occurrences = new Map<string, number>();
      for (const raw of lines) {
        if (entries.length >= limit) break;
        const parsed = runtimeLine(raw);
        const occurrence = (occurrences.get(parsed.cursorAt) ?? 0) + 1;
        occurrences.set(parsed.cursorAt, occurrence);
        if (
          prior !== undefined &&
          (parsed.cursorAt < prior.at ||
            (parsed.cursorAt === prior.at && occurrence <= prior.seen))
        ) {
          continue;
        }
        next[identity] = { at: parsed.cursorAt, seen: occurrence };
        entries.push({
          cursor: encodeRuntimeCursor(next),
          at: parsed.at,
          line: parsed.line,
          replica: pod.metadata.name,
          ...deployIdOf(pod),
        });
      }
    }

    return {
      kind: 'stream',
      entries,
      cursor: entries.at(-1)?.cursor ?? encodeRuntimeCursor(next),
      reach: connection.logHistorySeconds ?? 0,
    };
  }

  async run(
    target: DeployTarget,
    ref: DeployRef,
    options: RunOptions = {},
  ): Promise<StartedRun> {
    const connection = this.connectionOf(target);
    if (connection === null) {
      return refuse(`${targetLabel(target)} is not a Kubernetes Target`);
    }
    const api = this.api(connection);
    const placed = await this.placedJob(api, ref);
    if (placed.kind === 'none') return placed;

    const [owner] =
      (await api.list(
        {
          apiVersion: CRON_JOB.apiVersion,
          plural: CRON_JOB.plural,
          namespace: placed.namespace,
        },
        { labelSelector: placed.selector },
      )) ?? [];
    if (owner === undefined) {
      return refuse(
        `no ${CRON_JOB.kind} for ${placed.app}/${placed.component} is on this Target yet`,
      );
    }
    const template = (owner.spec as { jobTemplate?: JobTemplate } | undefined)
      ?.jobTemplate;
    if (template?.spec === undefined) {
      return refuse(
        `${CRON_JOB.kind} ${owner.metadata.name} carries no job template to run`,
      );
    }

    const name = workloadName(
      {
        app: owner.metadata.name,
        component: String(Math.floor(this.events.now() / 1_000)),
      },
      RUN_NAME_LIMIT,
    );
    const uid = owner.metadata.uid;
    const parameters = Object.entries(options.env ?? {});
    const run: KubernetesObject = {
      apiVersion: JOB.apiVersion,
      kind: JOB.kind,
      metadata: {
        name,
        namespace: placed.namespace,
        ...(template.metadata?.labels === undefined
          ? {}
          : { labels: template.metadata.labels }),
        annotations: {
          ...template.metadata?.annotations,
          [MANUAL_RUN]: 'manual',
          ...(parameters.length === 0
            ? {}
            : { [RUN_WITH]: parameters.map(([key]) => key).join(', ') }),
        },
        ...(typeof uid === 'string'
          ? {
              ownerReferences: [
                {
                  apiVersion: CRON_JOB.apiVersion,
                  kind: CRON_JOB.kind,
                  name: owner.metadata.name,
                  uid,
                  controller: true,
                },
              ],
            }
          : {}),
      },
      spec:
        parameters.length === 0
          ? template.spec
          : withRunEnv(template.spec, parameters),
    };

    let created: KubernetesObject;
    try {
      created = await api.create(
        {
          apiVersion: JOB.apiVersion,
          plural: JOB.plural,
          namespace: placed.namespace,
        },
        run,
      );
    } catch (cause) {
      if (cause instanceof KubernetesRequestError && cause.status === 409) {
        return { kind: 'started', execution: startingRun(name) };
      }
      throw cause;
    }
    return { kind: 'started', execution: startingRun(created.metadata.name) };
  }

  async restart(target: DeployTarget, ref: DeployRef): Promise<Restarted> {
    const connection = this.connectionOf(target);
    if (connection === null) {
      return refuse(`${targetLabel(target)} is not a Kubernetes Target`);
    }
    const parsed = parseRef(ref);
    if (parsed === null) {
      return refuse('this Deploy carries no handle on what it placed');
    }
    const api = this.api(connection);
    const object = await api.get({
      apiVersion: apiVersionOf(parsed.flavour),
      plural: pluralOf(parsed.flavour),
      namespace: parsed.namespace,
      name: parsed.name,
    });
    if (object === null) {
      return refuse(`${parsed.name} is no longer on this Target`);
    }
    const values = valuesOf(parsed.flavour, object);
    if ((values.app as { kind?: unknown } | undefined)?.kind === 'job') {
      return refuse(
        'this Component is a job, which has runs rather than a process to restart',
      );
    }

    const at = new Date(this.events.now()).toISOString();
    const shared = (values.shared ?? {}) as Record<string, unknown>;
    const podAnnotations = (shared.podAnnotations ?? {}) as Record<
      string,
      string
    >;
    await api.apply(
      withValues(parsed.flavour, object, {
        ...values,
        shared: {
          ...shared,
          podAnnotations: { ...podAnnotations, [RESTART_STAMP]: at },
        },
      }),
      pluralOf(parsed.flavour),
    );
    return {
      kind: 'restarted',
      detail: `${resourceLabel(object)} stamped ${RESTART_STAMP}=${at}; the controller is replacing the pods`,
    };
  }

  async executions(
    target: DeployTarget,
    ref: DeployRef,
    limit = 20,
  ): Promise<JobRuns> {
    const connection = this.connectionOf(target);
    if (connection === null) {
      return refuse(`${targetLabel(target)} is not a Kubernetes Target`);
    }
    const api = this.api(connection);
    const placed = await this.placedJob(api, ref);
    if (placed.kind === 'none') return placed;

    const jobs = await api.list(
      {
        apiVersion: JOB.apiVersion,
        plural: JOB.plural,
        namespace: placed.namespace,
      },
      { labelSelector: placed.selector },
    );
    if (jobs === null) {
      throw new Error(
        `the API server answered 404 listing ${JOB.plural} in ${placed.namespace} — that namespace or ${JOB.apiVersion} is not there`,
      );
    }

    return {
      kind: 'executions',
      executions: jobs
        .map(jobExecution)
        .sort((left, right) => startedAtOf(right) - startedAtOf(left))
        .slice(0, Math.max(1, limit)),
    };
  }

  private async placedJob(
    api: KubernetesApi,
    ref: DeployRef,
  ): Promise<
    | {
        readonly kind: 'job';
        readonly app: string;
        readonly component: string;
        readonly selector: string;
        readonly namespace: string;
      }
    | Extract<JobRuns, { kind: 'none' }>
  > {
    const parsed = parseRef(ref);
    if (parsed === null) {
      return refuse('this Deploy carries no handle on what it placed');
    }
    const object = await api.get({
      apiVersion: apiVersionOf(parsed.flavour),
      plural: pluralOf(parsed.flavour),
      namespace: parsed.namespace,
      name: parsed.name,
    });
    if (object === null) {
      return refuse(`${parsed.name} is no longer on this Target`);
    }
    const app = valuesOf(parsed.flavour, object).app as
      | { name?: unknown; component?: unknown; kind?: unknown }
      | undefined;
    if (app?.kind !== 'job') {
      return refuse('this Component is not a job, so it has no runs');
    }
    if (typeof app.name !== 'string' || typeof app.component !== 'string') {
      return refuse(`${parsed.name} does not say which Component it renders`);
    }
    const namespace = workloadNamespace(parsed.flavour, object);
    if (namespace === null) {
      return refuse(
        `${parsed.name} does not say which namespace it renders in`,
      );
    }
    return {
      kind: 'job',
      app: app.name,
      component: app.component,
      selector: `app.kubernetes.io/name=${app.component},app.kubernetes.io/part-of=${app.name}`,
      namespace,
    };
  }

  async inspect(target: DeployTarget): Promise<TargetInspection> {
    const connection = this.connectionOf(target);
    if (connection === null) {
      throw new Error(`${targetLabel(target)} is not a Kubernetes Target`);
    }
    const api = this.api(connection);

    const [prerequisites, discovery] = await Promise.all([
      this.checklist(api, connection),
      this.discover(api, connection),
    ]);
    return { prerequisites, discovery, surface: { kind: 'carried' } };
  }

  async probe(apiServer: string): Promise<ClusterProbe> {
    const api = new KubernetesApi({
      apiServer,
      token: this.options.token,
      ...(this.options.fetch === undefined
        ? {}
        : { fetch: this.options.fetch }),
    });

    let flux: boolean;
    try {
      flux = await api.servesKind(HELM_RELEASE.apiVersion, HELM_RELEASE.kind);
    } catch (cause) {
      return {
        reachable: false,
        because: cause instanceof Error ? cause.message : String(cause),
        deliveryFlavours: [],
        namespaces: [],
        chartSources: [],
        secretStores: [],
        gateways: [],
      };
    }

    const [namespaces, sources, stores, gateways] = await Promise.all([
      api.list({ apiVersion: 'v1', plural: 'namespaces' }).catch(() => null),
      api.list(chartSourceKind(this.options.chart)).catch(() => null),
      api
        .list({
          apiVersion: SECRET_STORE.apiVersion,
          plural: SECRET_STORE.plural,
        })
        .catch(() => null),
      api
        .list({ apiVersion: GATEWAY.apiVersion, plural: GATEWAY.plural })
        .catch(() => null),
    ]);

    return {
      reachable: true,
      deliveryFlavours: [...(flux ? (['flux-helmrelease'] as const) : [])],
      namespaces: (namespaces ?? []).map((item) => item.metadata.name),
      chartSources: (sources ?? []).map((item) => ({
        name: item.metadata.name,
        namespace: item.metadata.namespace ?? '',
      })),
      secretStores: (stores ?? []).map((item) => item.metadata.name),
      gateways: (gateways ?? []).map((item) => ({
        name: item.metadata.name,
        namespace: item.metadata.namespace ?? '',
        address: gatewayAddress(item),
      })),
    };
  }

  async discoverConnection(anchor: {
    readonly apiServer: string;
    readonly namespace: string;
    readonly appNamespace: string;
    readonly datastoreNamespace: string;
    readonly tunnelHostname?: string;
    readonly logHistorySeconds?: number;
    readonly externalAuth?: {
      readonly name: string;
      readonly namespace: string;
      readonly port: number;
    };
  }): Promise<{
    readonly connection: import('../../../domain/target.ts').KubernetesConnection;
    readonly reaches: readonly ('none' | 'private' | 'public')[];
    readonly authReaches: readonly ('none' | 'private' | 'public')[];
  } | null> {
    const probed = await this.probe(anchor.apiServer);
    if (!probed.reachable) return null;

    const chartName = this.options.chart.split('/').pop() ?? 'kthx-app';
    const sourceRef = probed.chartSources.find(
      (s) => s.namespace === anchor.namespace && s.name === chartName,
    ) ??
      probed.chartSources.find((s) => s.name === chartName) ??
      probed.chartSources.find((s) => s.namespace === anchor.namespace) ??
      probed.chartSources[0] ?? {
        name: chartName,
        namespace: anchor.namespace,
      };

    const gateway =
      probed.gateways.find(
        (g) => g.namespace === anchor.namespace && g.name === anchor.namespace,
      ) ??
      probed.gateways.find((g) => g.namespace === anchor.namespace) ??
      (probed.gateways.length === 1 ? probed.gateways[0] : undefined);

    const datastoreStore = probed.secretStores.find(
      (name) => name === anchor.datastoreNamespace,
    );
    const primaryStore =
      probed.secretStores.find((name) => name === 'gcp-secret-manager') ??
      probed.secretStores.find((name) => name !== anchor.datastoreNamespace);

    const privateAddress = gateway?.address ?? '';
    const tunnelHostname = anchor.tunnelHostname ?? '';
    const allowedNamespaces = [
      ...new Set(
        [anchor.externalAuth?.namespace].filter(
          (ns): ns is string => Boolean(ns) && ns !== anchor.namespace,
        ),
      ),
    ];

    const reaches: ('none' | 'private' | 'public')[] = [
      'none',
      ...(privateAddress === '' ? [] : (['private'] as const)),
      ...(tunnelHostname === '' ? [] : (['public'] as const)),
    ];
    const authReaches: ('none' | 'private' | 'public')[] =
      anchor.externalAuth !== undefined && privateAddress !== ''
        ? ['private']
        : [];

    return {
      reaches,
      authReaches,
      connection: {
        adapter: 'kubernetes',
        namespace: anchor.namespace,
        appNamespace: anchor.appNamespace,
        datastoreNamespace: anchor.datastoreNamespace,
        delivery: {
          flavour: 'flux-helmrelease',
          namespace: sourceRef.namespace,
          sourceRef,
        },
        ...(anchor.logHistorySeconds === undefined
          ? {}
          : { logHistorySeconds: anchor.logHistorySeconds }),
        chartValues: {
          platform: {
            ...(gateway === undefined
              ? {}
              : {
                  gateway: {
                    name: gateway.name,
                    namespace: gateway.namespace,
                  },
                }),
            ...(anchor.externalAuth === undefined
              ? {}
              : { externalAuth: anchor.externalAuth }),
            ...(primaryStore === undefined
              ? {}
              : {
                  secretStore: {
                    kind: 'ClusterSecretStore',
                    name: primaryStore,
                  },
                }),
            ...(datastoreStore === undefined
              ? {}
              : {
                  datastoreSecretStore: {
                    kind: 'ClusterSecretStore',
                    name: datastoreStore,
                  },
                }),
            dns: { privateAddress, tunnelHostname },
            networkPolicy: { allowedNamespaces },
          },
        },
      },
    };
  }

  private async *awaitVerdict(
    api: KubernetesApi,
    connection: KubernetesAdapterConnection,
    desired: DesiredState,
    object: KubernetesObject,
    ref: DeployRef,
  ): AsyncGenerator<DeployEvent, DeployVerdict, void> {
    const resource = resourceLabel(object);
    const deadline =
      this.events.now() + (this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    let reported: DeployPhase = 'APPLYING';
    let said: string | undefined;
    let status: DeliveryStatus = { phase: 'APPLYING' };
    let unread: string | undefined;
    let looked = this.events.now();
    let seen: Observed | null = null;

    for (;;) {
      try {
        status = await this.currentStatus(api, connection, desired, object);
        unread = undefined;
      } catch (cause) {
        unread = `the last read of ${resource} failed: ${messageOf(cause)}`;
      }

      if (unread === undefined && status.phase !== reported) {
        reported = status.phase;
        yield this.events.status(status.phase, {
          resource,
          ...(status.phase === 'FAILED' && status.reason !== undefined
            ? { reason: status.reason }
            : {}),
          ...(status.detail === undefined ? {} : { detail: status.detail }),
        });
      }

      const line = unread ?? status.detail;
      if (
        line !== undefined &&
        line !== said &&
        status.phase !== 'LIVE' &&
        status.phase !== 'FAILED'
      ) {
        said = line;
        yield this.events.log(line, resource);
      }

      if (unread === undefined && status.phase === 'LIVE') {
        return { phase: 'LIVE', ref };
      }

      if (unread === undefined && status.phase === 'FAILED') {
        return yield* this.failed(api, connection, desired, status, ref, seen);
      }

      if (this.events.now() >= deadline) {
        return yield* this.timedOut(
          api,
          connection,
          desired,
          status,
          ref,
          resource,
          unread,
          seen,
        );
      }

      if (this.events.now() - looked >= LOOK_INTERVAL_MS) {
        looked = this.events.now();
        const look = await this.readOnRed(
          api,
          appNamespaceFor(connection, desired.app),
          desired,
        );
        if (evidence(look) !== null) seen = look;
      }

      await this.wait();
    }
  }

  private async currentStatus(
    api: KubernetesApi,
    connection: KubernetesAdapterConnection,
    desired: DesiredState,
    object: KubernetesObject,
  ): Promise<DeliveryStatus> {
    const current = await api.get({
      apiVersion: object.apiVersion,
      plural: pluralOf(connection.delivery.flavour),
      namespace: object.metadata.namespace,
      name: object.metadata.name,
    });
    if (current === null) return { phase: 'APPLYING' };
    const status = statusOf(connection.delivery.flavour, current);
    if (status.phase !== 'LIVE' || !routed(desired)) return status;

    const routes = await api
      .list(
        {
          apiVersion: HTTP_ROUTE.apiVersion,
          plural: HTTP_ROUTE.plural,
          namespace: appNamespaceFor(connection, desired.app),
        },
        { labelSelector: componentSelector(desired.app, desired.component) },
      )
      .catch((cause: unknown) => {
        if (cause instanceof KubernetesRequestError && cause.status === 403) {
          return null;
        }
        throw cause;
      });
    if (routes === null) return status;
    const stall = unroutable(routes);
    if (stall === null) return status;
    return {
      phase: 'WAITING',
      reason: 'TARGET_UNREACHABLE',
      detail: stall,
      debug: {
        delivery: status.debug,
        routes: routes.map((route) => ({
          name: route.metadata.name,
          generation: route.metadata.generation,
          status: route.status,
        })),
      },
    };
  }

  private async *failed(
    api: KubernetesApi,
    connection: KubernetesAdapterConnection,
    desired: DesiredState,
    status: DeliveryStatus,
    ref: DeployRef,
    seen: Observed | null,
  ): AsyncGenerator<DeployEvent, DeployVerdict, void> {
    if (status.reason !== undefined) {
      return {
        phase: 'FAILED',
        ref,
        reason: status.reason,
        ...(status.detail === undefined ? {} : { detail: status.detail }),
        debug: status.debug,
      };
    }

    const observed = await this.readOnRed(
      api,
      appNamespaceFor(connection, desired.app),
      desired,
    );
    const diagnosis =
      evidence(observed, status.detail) ??
      (seen === null ? null : evidence(seen, status.detail)) ??
      diagnose(observed, status.detail);
    yield this.events.log(diagnosis.detail);
    return {
      phase: 'FAILED',
      ref,
      reason: diagnosis.reason,
      detail: diagnosis.detail,
      debug: { delivery: status.debug, diagnosis: diagnosis.debug },
    };
  }

  private async *timedOut(
    api: KubernetesApi,
    connection: KubernetesAdapterConnection,
    desired: DesiredState,
    status: DeliveryStatus,
    ref: DeployRef,
    resource: string,
    unread: string | undefined,
    seen: Observed | null,
  ): AsyncGenerator<DeployEvent, DeployVerdict, void> {
    if (status.reason !== undefined) {
      yield this.events.status('FAILED', { resource, reason: status.reason });
      return {
        phase: 'FAILED',
        ref,
        reason: status.reason,
        detail: withUnread(status.detail ?? 'the release stalled', unread),
        debug: status.debug,
      };
    }

    const observed = await this.readOnRed(
      api,
      appNamespaceFor(connection, desired.app),
      desired,
    );
    const found =
      evidence(observed, status.detail) ??
      (seen === null ? null : evidence(seen, status.detail));

    yield this.events.status('FAILED', {
      resource,
      reason: found?.reason ?? 'TIMEOUT',
    });

    if (found === null) {
      return {
        phase: 'FAILED',
        ref,
        reason: 'TIMEOUT',
        detail: withUnread(
          status.detail ?? 'the release did not settle in time',
          unread,
        ),
        debug: status.debug,
      };
    }

    yield this.events.log(found.detail);
    return {
      phase: 'FAILED',
      ref,
      reason: found.reason,
      detail: found.detail,
      debug: { delivery: status.debug, diagnosis: found.debug },
    };
  }

  private async readOnRed(
    api: KubernetesApi,
    namespace: string,
    scope: {
      readonly app: string;
      readonly component: string;
      readonly deploy?: string;
    },
  ): Promise<Observed> {
    const component = componentSelector(scope.app, scope.component);
    const selector =
      scope.deploy === undefined
        ? component
        : `${DEPLOY_LABEL}=${scope.deploy}`;
    const read = (
      ref: { apiVersion: string; plural: string },
      labelSelector?: string,
    ) =>
      api
        .list(
          { ...ref, namespace },
          labelSelector === undefined ? undefined : { labelSelector },
        )
        .catch(() => null)
        .then((items) => items ?? []);

    const [pods, replicaSets, events, secrets] = await Promise.all([
      read({ apiVersion: 'v1', plural: 'pods' }, selector),
      read({ apiVersion: 'apps/v1', plural: 'replicasets' }, selector),
      read({ apiVersion: 'v1', plural: 'events' }),
      read(EXTERNAL_SECRET, component),
    ]);
    const involved = new Set([
      ...pods.map((pod) => `Pod/${pod.metadata.name}`),
      ...replicaSets.map((set) => `ReplicaSet/${set.metadata.name}`),
    ]);
    return {
      pods,
      events: events.filter((event) => {
        const about = (
          event as { involvedObject?: { kind?: string; name?: string } }
        ).involvedObject;
        return involved.has(`${about?.kind}/${about?.name}`);
      }),
      secrets,
    };
  }

  private async checklist(
    api: KubernetesApi,
    connection: KubernetesAdapterConnection,
  ): Promise<readonly PrerequisiteResult[]> {
    const delivery = connection.delivery;
    const results = new Map<string, PrerequisiteResult>();
    const set = (name: Prerequisite, met: boolean, detail?: string): void => {
      results.set(name, met ? { name, met } : { name, met: false, detail });
    };

    const kind = deliveryKind(delivery.flavour);
    const operator = await api.servesKind(kind.apiVersion, kind.kind);
    set(
      'DELIVERY_OPERATOR',
      operator,
      `this cluster does not serve ${kind.kind}: a Kubernetes Target must run Flux or Argo (§6)`,
    );

    set('CHART_SOURCE', ...(await this.chartSource(api, delivery)));

    const stores = await this.reachableSecretStores(api);
    set(
      'WRITABLE_STORE',
      stores.length > 0,
      'this cluster has no ClusterSecretStore, so config cannot be delivered',
    );

    const allowed = await this.canWriteDelivery(api, delivery);
    set(
      'OIDC_FEDERATION',
      allowed,
      `the federated identity may not create ${kind.kind}s in ${delivery.namespace}`,
    );

    const admission = await this.admissionLabels(api, connection);
    set(
      'VESSEL',
      Object.keys(admission).length > 0,
      `namespace ${connection.namespace} is absent or carries no ${POD_SECURITY_PREFIX} labels, and it is what every App namespace's admission policy is copied from (§7)`,
    );

    set('CHART_CONTRACT', ...(await this.chartContract(api)));

    return prerequisitesFor(this.adapter).map(
      (name) =>
        results.get(name) ?? {
          name,
          met: false,
          assessed: false,
          detail: 'not assessed',
        },
    );
  }

  private async chartContract(api: KubernetesApi): Promise<[boolean, string?]> {
    const unreadable = (why: string): [boolean, string] => [
      false,
      `kthx could not read this cluster's pods (${why}), so the value contract this Target renders under is unknown`,
    ];

    let pods: KubernetesObject[] | null;
    try {
      pods = await api.list({
        apiVersion: 'v1',
        plural: 'pods',
      });
    } catch (cause) {
      return unreadable(
        cause instanceof KubernetesRequestError
          ? `the API server answered ${cause.status}`
          : String(cause),
      );
    }
    if (pods === null) return unreadable('the API server does not serve them');

    const newest = new Map<string, { contract: string; at: string }>();
    for (const pod of pods) {
      const contract = pod.metadata.annotations?.[VALUES_CONTRACT_KEY];
      if (contract === undefined) continue;
      const phase = (pod.status as { phase?: string } | undefined)?.phase;
      if (phase === 'Succeeded' || phase === 'Failed') continue;
      const labels = pod.metadata.labels ?? {};
      const component = `${labels['app.kubernetes.io/part-of']}/${labels['app.kubernetes.io/name']}`;
      const at = String(pod.metadata.creationTimestamp ?? '');
      const seen = newest.get(component);
      if (seen === undefined || at > seen.at) {
        newest.set(component, { contract, at });
      }
    }

    const found = [...new Set([...newest.values()].map((pod) => pod.contract))];
    if (found.length === 0) return [true];

    return [
      found.every((contract) => contract === VALUES_CONTRACT),
      `this Target is running objects rendered under value contract ${found.join(', ')}; this engine renders ${VALUES_CONTRACT}`,
    ];
  }

  private async chartSource(
    api: KubernetesApi,
    delivery: KubernetesDelivery,
  ): Promise<[boolean, string?]> {
    const kind = chartSourceKind(this.options.chart);
    const source = await api.get({
      apiVersion: kind.apiVersion,
      plural: kind.plural,
      namespace: delivery.sourceRef.namespace,
      name: delivery.sourceRef.name,
    });
    if (source === null) {
      return [
        false,
        `this cluster has no ${kind.kind} ${delivery.sourceRef.namespace}/${delivery.sourceRef.name} to fetch the App chart from`,
      ];
    }
    const url = (source.spec as { url?: string } | undefined)?.url;
    if (kind === OCI_REPOSITORY && url !== this.options.chart) {
      return [
        false,
        `${kind.kind} ${delivery.sourceRef.namespace}/${delivery.sourceRef.name} serves ${url ?? 'no artifact'}, not the ${this.options.chart} this installation declares`,
      ];
    }
    return [true];
  }

  private async canWriteDelivery(
    api: KubernetesApi,
    delivery: KubernetesDelivery,
  ): Promise<boolean> {
    const kind = deliveryKind(delivery.flavour);
    const [group] = kind.apiVersion.split('/');
    try {
      const review = await api.create(
        {
          apiVersion: 'authorization.k8s.io/v1',
          plural: 'selfsubjectaccessreviews',
        },
        {
          apiVersion: 'authorization.k8s.io/v1',
          kind: 'SelfSubjectAccessReview',
          metadata: { name: '' },
          spec: {
            resourceAttributes: {
              namespace: delivery.namespace,
              verb: 'create',
              group,
              resource: pluralOf(delivery.flavour),
            },
          },
        },
      );
      const status = review.status as { allowed?: boolean } | undefined;
      return status?.allowed === true;
    } catch {
      return false;
    }
  }

  private async reachableSecretStores(
    api: KubernetesApi,
  ): Promise<readonly StoreAdapter[]> {
    const stores = await api
      .list({
        apiVersion: SECRET_STORE.apiVersion,
        plural: SECRET_STORE.plural,
      })
      .catch(() => null);
    if (stores === null) return [];

    const found = new Set<StoreAdapter>();
    for (const store of stores) {
      const spec = store.spec as
        | { provider?: Record<string, unknown> }
        | undefined;
      for (const provider of Object.keys(spec?.provider ?? {})) {
        const adapter = STORE_PROVIDERS[provider];
        if (adapter !== undefined) found.add(adapter);
      }
    }
    return [...found];
  }

  private async discover(
    api: KubernetesApi,
    connection: KubernetesAdapterConnection,
  ): Promise<TargetDiscovery> {
    const [nodes, storageClasses, postgres, valkey, egress, policy, stores] =
      await Promise.all([
        api.list({ apiVersion: 'v1', plural: 'nodes' }).catch(() => null),
        api
          .list({ apiVersion: 'storage.k8s.io/v1', plural: 'storageclasses' })
          .catch(() => null),
        api.servesKind(
          ENGINE_KINDS.postgres.apiVersion,
          ENGINE_KINDS.postgres.kind,
        ),
        api.servesKind(
          ENGINE_KINDS.valkey.apiVersion,
          ENGINE_KINDS.valkey.kind,
        ),
        api.servesKind(EGRESS_POLICY.apiVersion, EGRESS_POLICY.kind),
        this.policyEngine(api),
        this.reachableSecretStores(api),
      ]);

    const capacity = nodeCapacity(nodes ?? []);
    return {
      arch: capacity.arch,
      gpu: capacity.gpu,
      resourceCeiling: capacity.ceiling,
      persistence: (storageClasses ?? []).length > 0,
      postgres,
      valkey,
      egressFiltering: egress,
      policyEngine: policy,
      logHistorySeconds: connection.logHistorySeconds ?? 0,
      servedHosts: connection.servedHosts ?? [],
      reachableRegistries: connection.reachableRegistries ?? [],
      reachableSecretStores: stores,
    };
  }

  private async policyEngine(api: KubernetesApi): Promise<PolicyEngineState> {
    const installed = await api.servesKind(POLICY.apiVersion, POLICY.kind);
    if (!installed) return { installed: false, mode: null };

    const policies = await api
      .list({ apiVersion: POLICY.apiVersion, plural: POLICY.plural })
      .catch(() => null);
    const enforcing = (policies ?? []).some((policy) => {
      const spec = policy.spec as
        | {
            validationFailureAction?: string;
            rules?: { validate?: { failureAction?: string } }[];
          }
        | undefined;
      if (spec?.validationFailureAction === 'Enforce') return true;
      return (spec?.rules ?? []).some(
        (rule) => rule.validate?.failureAction === 'Enforce',
      );
    });
    return { installed: true, mode: enforcing ? 'ENFORCE' : 'AUDIT' };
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

  private connectionOf(
    target: DeployTarget,
  ): KubernetesAdapterConnection | null {
    return target.connection.adapter === 'kubernetes'
      ? target.connection
      : null;
  }

  private deliveryObject(
    connection: KubernetesAdapterConnection,
    desired: DesiredState,
    image: string,
    admission: Record<string, string>,
  ): KubernetesObject {
    const name = releaseName(desired);
    const values = chartValues(desired, connection, image);
    const labels = {
      'app.kubernetes.io/managed-by': 'kthx-engine',
      'app.kubernetes.io/part-of': desired.app,
      'app.kubernetes.io/name': desired.component,
    };

    return helmRelease({
      name,
      namespace: connection.delivery.namespace,
      targetNamespace: appNamespaceFor(connection, desired.app),
      chart: this.options.chart,
      sourceRef: connection.delivery.sourceRef,
      labels,
      values,
      timeout: helmTimeout(this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
  }

  private async admissionLabels(
    api: KubernetesApi,
    connection: KubernetesAdapterConnection,
  ): Promise<Record<string, string>> {
    const namespace = await api
      .get({
        apiVersion: 'v1',
        plural: 'namespaces',
        name: connection.namespace,
      })
      .catch(() => null);
    const labels = (namespace?.metadata?.labels ?? {}) as Record<
      string,
      string
    >;
    return Object.fromEntries(
      Object.entries(labels).filter(([key]) =>
        key.startsWith(POD_SECURITY_PREFIX),
      ),
    );
  }

  private async ensureNamespace(
    api: KubernetesApi,
    name: string,
    admission: Record<string, string>,
  ): Promise<void> {
    if (Object.keys(admission).length === 0) {
      throw new Error(
        `no ${POD_SECURITY_PREFIX} labels could be read from the Target's declared namespace, so an App namespace created now would admit pods this vessel refuses`,
      );
    }
    await api.apply(
      {
        apiVersion: 'v1',
        kind: 'Namespace',
        metadata: {
          name,
          labels: {
            ...admission,
            'app.kubernetes.io/managed-by': 'kthx-engine',
            'app.kubernetes.io/part-of': 'kthx',
          },
        },
      },
      'namespaces',
    );
  }
  private async wait(): Promise<void> {
    const interval = this.options.pollIntervalMs ?? DEFAULT_POLL_MS;
    if (this.options.sleep !== undefined) {
      await this.options.sleep(interval);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
}

interface JobTemplate {
  readonly metadata?: {
    readonly labels?: Record<string, string>;
    readonly annotations?: Record<string, string>;
  };
  readonly spec?: Record<string, unknown>;
}

function withRunEnv(
  spec: Record<string, unknown>,
  parameters: readonly (readonly [string, string])[],
): Record<string, unknown> {
  const pod = (spec.template as { spec?: Record<string, unknown> } | undefined)
    ?.spec;
  const containers = pod?.containers;
  if (!Array.isArray(containers)) return spec;
  const env = parameters.map(([name, value]) => ({ name, value }));
  return {
    ...spec,
    template: {
      ...(spec.template as Record<string, unknown>),
      spec: {
        ...pod,
        containers: containers.map((container: Record<string, unknown>) => ({
          ...container,
          env: [...(Array.isArray(container.env) ? container.env : []), ...env],
        })),
      },
    },
  };
}

function refuse(because: string): Extract<JobRuns, { kind: 'none' }> {
  return { kind: 'none', because };
}

function startingRun(name: string): JobExecution {
  return { name, outcome: 'running', startedAt: null };
}

function jobExecution(job: KubernetesObject): JobExecution {
  const status = job.status as
    | {
        startTime?: string;
        conditions?: {
          type?: string;
          status?: string;
          reason?: string;
          message?: string;
        }[];
      }
    | undefined;
  const terminal = (status?.conditions ?? []).find(
    (condition) =>
      condition.status === 'True' &&
      (condition.type === 'Complete' || condition.type === 'Failed'),
  );
  const at = status?.startTime ?? job.metadata.creationTimestamp;
  const ranWith = job.metadata.annotations?.[RUN_WITH];
  const ended = terminal?.message ?? terminal?.reason;
  const detail = [
    ...(ranWith === undefined ? [] : [`ran with ${ranWith}`]),
    ...(ended === undefined ? [] : [ended]),
  ].join(' · ');
  return {
    name: job.metadata.name,
    outcome:
      terminal === undefined
        ? 'running'
        : terminal.type === 'Complete'
          ? 'passed'
          : 'failed',
    startedAt: typeof at === 'string' ? new Date(at) : null,
    ...(detail === '' ? {} : { detail }),
  };
}

function startedAtOf(execution: JobExecution): number {
  return execution.startedAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
}

interface RuntimePosition {
  readonly at: string;
  readonly seen: number;
}

function runtimeCursor(
  cursor: string | undefined,
): Record<string, RuntimePosition> {
  if (cursor === undefined) return {};
  try {
    const parsed = JSON.parse(
      Buffer.from(cursor, 'base64').toString('utf8'),
    ) as unknown;
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return {};
    }
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, RuntimePosition] => {
          const value = entry[1];
          return (
            typeof value === 'object' &&
            value !== null &&
            !Array.isArray(value) &&
            typeof (value as { at?: unknown }).at === 'string' &&
            typeof (value as { seen?: unknown }).seen === 'number' &&
            Number.isInteger((value as { seen: number }).seen) &&
            (value as { seen: number }).seen >= 0
          );
        },
      ),
    );
  } catch {
    return {};
  }
}

function encodeRuntimeCursor(cursor: Record<string, RuntimePosition>): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64');
}

function deployIdOf(pod: KubernetesObject): { deployId?: string } {
  const deployId = pod.metadata.labels?.[DEPLOY_LABEL];
  return deployId ? { deployId } : {};
}

function runtimePodIdentity(pod: KubernetesObject): string {
  const uid =
    typeof pod.metadata.uid === 'string' ? pod.metadata.uid : pod.metadata.name;
  const statuses = (
    pod.status as {
      containerStatuses?: { name?: string; restartCount?: number }[];
    } | null
  )?.containerStatuses;
  const app = statuses?.find((status) => status.name === 'app');
  return `${pod.metadata.name}:${uid}:${app?.restartCount ?? 0}`;
}

function runtimeLine(raw: string): {
  at: Date;
  cursorAt: string;
  line: string;
} {
  const separator = raw.indexOf(' ');
  if (separator > 0) {
    const timestamp = new Date(raw.slice(0, separator));
    if (!Number.isNaN(timestamp.getTime())) {
      return {
        at: timestamp,
        cursorAt: timestamp.toISOString(),
        line: raw.slice(separator + 1),
      };
    }
  }
  return { at: new Date(0), cursorAt: new Date(0).toISOString(), line: raw };
}

type Flavour = KubernetesDelivery['flavour'];

function deliveryKind(_flavour: Flavour): {
  apiVersion: string;
  kind: string;
} {
  return { apiVersion: HELM_RELEASE.apiVersion, kind: HELM_RELEASE.kind };
}

function apiVersionOf(flavour: Flavour): string {
  return deliveryKind(flavour).apiVersion;
}

function pluralOf(_flavour: Flavour): string {
  return HELM_RELEASE.plural;
}

function statusOf(_flavour: Flavour, object: KubernetesObject): DeliveryStatus {
  return helmReleaseStatus(object);
}

function valuesOf(
  _flavour: Flavour,
  object: KubernetesObject,
): Record<string, unknown> {
  return helmReleaseValues(object);
}

function withValues(
  _flavour: Flavour,
  object: KubernetesObject,
  values: Record<string, unknown>,
): KubernetesObject {
  const { name, namespace, labels, resourceVersion } = object.metadata;
  const spec = (object.spec ?? {}) as Record<string, unknown>;
  return {
    apiVersion: object.apiVersion,
    kind: object.kind,
    metadata: {
      name,
      ...(namespace === undefined ? {} : { namespace }),
      ...(labels === undefined ? {} : { labels }),
      ...(typeof resourceVersion === 'string' ? { resourceVersion } : {}),
    },
    spec: { ...spec, values },
  };
}

function workloadNamespace(
  _flavour: Flavour,
  object: KubernetesObject,
): string | null {
  const spec = object.spec as { targetNamespace?: unknown } | undefined;
  const stated = spec?.targetNamespace;
  return typeof stated === 'string' && stated.length > 0 ? stated : null;
}

function componentSelector(app: string, component: string): string {
  return `app.kubernetes.io/name=${component},app.kubernetes.io/part-of=${app}`;
}

function placedWorkload(
  flavour: Flavour,
  object: KubernetesObject,
): {
  readonly kind: string;
  readonly namespace: string;
  readonly selector: string;
  readonly app: string;
  readonly component: string;
  readonly deploy?: string;
} | null {
  const app = valuesOf(flavour, object).app as
    | {
        name?: unknown;
        component?: unknown;
        kind?: unknown;
        deployId?: unknown;
      }
    | undefined;
  const namespace = workloadNamespace(flavour, object);
  if (
    typeof app?.name !== 'string' ||
    typeof app.component !== 'string' ||
    namespace === null
  ) {
    return null;
  }
  return {
    kind: typeof app.kind === 'string' ? app.kind : 'service',
    namespace,
    selector: componentSelector(app.name, app.component),
    app: app.name,
    component: app.component,
    ...(typeof app.deployId === 'string' && app.deployId !== ''
      ? { deploy: app.deployId }
      : {}),
  };
}

interface ObjectCondition {
  type?: string;
  status?: string;
  reason?: string;
  message?: string;
}

function conditionsOf(object: KubernetesObject): ObjectCondition[] {
  const status = object.status as
    | { conditions?: ObjectCondition[] }
    | undefined;
  return status?.conditions ?? [];
}

function conditionOf(
  object: KubernetesObject,
  type: string,
): ObjectCondition | null {
  return conditionsOf(object).find((entry) => entry.type === type) ?? null;
}

function appliedDigest(flavour: Flavour, object: KubernetesObject): string {
  const app = valuesOf(flavour, object).app as
    | { artifactDigest?: string }
    | undefined;
  return app?.artifactDigest ?? '';
}

function helmTimeout(deadlineMs: number): string {
  return `${Math.max(1, Math.floor((deadlineMs * 2) / 5 / 1_000))}s`;
}

const RELEASE_NAME_LIMIT = 63;

function releaseName(desired: DesiredState): string {
  return workloadName(desired, RELEASE_NAME_LIMIT);
}

function resourceLabel(object: KubernetesObject): string {
  return `${object.kind}/${object.metadata.namespace}/${object.metadata.name}`;
}

function refOf(flavour: Flavour, object: KubernetesObject): DeployRef {
  return `${flavour}:${object.metadata.namespace}/${object.metadata.name}`;
}

interface ParsedRef {
  flavour: Flavour;
  namespace: string;
  name: string;
}

function parseRef(ref: DeployRef): ParsedRef | null {
  const [flavour, path] = ref.split(':', 2);
  if (path === undefined) return null;
  if (flavour !== 'flux-helmrelease') {
    return null;
  }
  const [namespace, name] = path.split('/', 2);
  if (namespace === undefined || name === undefined) return null;
  return { flavour, namespace, name };
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function withUnread(detail: string, unread: string | undefined): string {
  return unread === undefined ? detail : `${detail}; ${unread}`;
}

function writeFailure(
  cause: unknown,
  ref: DeployRef,
): Extract<DeployVerdict, { phase: 'FAILED' }> {
  if (cause instanceof KubernetesRequestError) {
    const platformFailure =
      cause.status === 401 || cause.status === 403 || cause.status === 404;
    const rejected = cause.status >= 400 && cause.status < 500;
    return {
      phase: 'FAILED',
      ref,
      reason: rejected && !platformFailure ? 'REJECTED' : 'TARGET_UNREACHABLE',
      detail: cause.body || cause.message,
      debug: { status: cause.status, url: cause.url },
    };
  }
  return {
    phase: 'FAILED',
    ref,
    reason: 'TARGET_UNREACHABLE',
    detail: cause instanceof Error ? cause.message : String(cause),
  };
}

function gatewayAddress(gateway: KubernetesObject): string | null {
  const status = gateway.status as
    | { addresses?: { type?: string; value?: string }[] }
    | undefined;
  const address = (status?.addresses ?? []).find(
    (entry) => entry.type !== 'Hostname' && (entry.value ?? '') !== '',
  );
  return address?.value ?? null;
}

function nodeCapacity(nodes: readonly KubernetesObject[]): {
  arch: readonly string[];
  gpu: boolean;
  ceiling: { cpu?: string; memory?: string };
} {
  const arch = new Set<string>();
  let gpu = false;
  let cpu: number | null = null;
  let memory: number | null = null;

  for (const node of nodes) {
    const labels = node.metadata.labels ?? {};
    const architecture = labels['kubernetes.io/arch'];
    if (architecture !== undefined) arch.add(architecture);

    const status = node.status as
      | { allocatable?: Record<string, string> }
      | undefined;
    const allocatable = status?.allocatable ?? {};
    if (Number(allocatable['nvidia.com/gpu'] ?? '0') > 0) gpu = true;

    const nodeCpu = cores(allocatable.cpu);
    if (nodeCpu !== null) cpu = Math.max(cpu ?? 0, nodeCpu);
    const nodeMemory = bytes(allocatable.memory);
    if (nodeMemory !== null) memory = Math.max(memory ?? 0, nodeMemory);
  }

  return {
    arch: [...arch].sort(),
    gpu,
    ceiling: {
      ...(cpu === null ? {} : { cpu: String(cpu) }),
      ...(memory === null
        ? {}
        : { memory: `${Math.floor(memory / 1024 ** 2)}Mi` }),
    },
  };
}

function cores(quantity: string | undefined): number | null {
  if (quantity === undefined) return null;
  const millis = quantity.endsWith('m');
  const value = Number(millis ? quantity.slice(0, -1) : quantity);
  if (Number.isNaN(value)) return null;
  return millis ? value / 1000 : value;
}

const SUFFIXES: Record<string, number> = {
  Ki: 1024,
  Mi: 1024 ** 2,
  Gi: 1024 ** 3,
  Ti: 1024 ** 4,
  K: 1e3,
  M: 1e6,
  G: 1e9,
  T: 1e12,
};

function bytes(quantity: string | undefined): number | null {
  if (quantity === undefined) return null;
  const match = quantity.match(/^(\d+(?:\.\d+)?)([A-Za-z]*)$/);
  if (!match) return null;
  const scale = match[2] === '' ? 1 : SUFFIXES[match[2] as string];
  if (scale === undefined) return null;
  return Number(match[1]) * scale;
}
