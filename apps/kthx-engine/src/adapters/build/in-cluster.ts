import type { Toleration } from '../../config/build-route-schemas.ts';
import type { RegistryFlavour } from '../../domain/artifact-name.ts';
import {
  KubernetesApi,
  type KubernetesObject,
} from '../deploy/kubernetes/api.ts';
import {
  buildKitProgramFor,
  buildSecretEnvOf,
  dockerConfigFor,
  REGISTRY_AUTH_VAR,
} from './buildkit.ts';
import type {
  BuildAdapter,
  BuildEvent,
  BuildHandle,
  BuildLevel,
  BuildResult,
  BuildSource,
  BuildSpec,
  LogFidelity,
} from './contract.ts';
import type { BuildRouteDescriptor } from './descriptor.ts';
import { parseBuildReport } from './report.ts';
import {
  buildFailed,
  buildSucceeded,
  DEFAULT_BUILD_TIMEOUT_MS,
  deadlineFrom,
  type PollingOptions,
} from './route.ts';

export interface InClusterRouteOptions extends PollingOptions {
  readonly name: string;
  readonly api: KubernetesApi;
  readonly namespace: string;
  readonly image: string;
  readonly zeroConfigFrontend: string;
  readonly serviceAccount: string;
  readonly nodeSelector?: Readonly<Record<string, string>>;
  readonly tolerations?: readonly Toleration[];
  readonly id?: () => string;
}

export const JOB_TTL_SECONDS = 3600;

export const JOB_LABEL = 'kthx.dev/build';

type JobOutcome = 'succeeded' | 'failed' | 'deadline' | 'gone';

function jobNameFor(id: string): string {
  return `kthx-build-${id}`;
}

export class InClusterBuildRoute implements BuildAdapter {
  readonly name: string;
  readonly logFidelity: LogFidelity = 'LIVE_TEXT';
  readonly buildLevel: BuildLevel = 1;
  readonly provenanceBuilderId = 'https://kthx.dev/builders/in-cluster';
  readonly carriesHeldSecret = true;
  readonly selfAuthorizedRegistries: readonly RegistryFlavour[] = [
    'artifactRegistry',
  ];

  constructor(private readonly options: InClusterRouteOptions) {
    this.name = options.name;
  }

  async *build(
    source: BuildSource,
    spec: BuildSpec,
    dispatchId?: string,
  ): AsyncGenerator<BuildEvent, BuildResult, void> {
    const now = this.options.now ?? (() => new Date());
    const logs = { backend: this.name, fidelity: this.logFidelity } as const;
    const { api, namespace } = this.options;

    const id =
      dispatchId ??
      (this.options.id ?? (() => crypto.randomUUID().slice(0, 8)))();
    const name = jobNameFor(id);
    const job = this.job(
      name,
      buildKitProgramFor(source, spec, this.options.zeroConfigFrontend),
      dockerConfigFor(spec.registryAuth),
      buildSecretEnvOf(spec.buildSecrets),
    );

    try {
      await api.apply(job, 'jobs');
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      yield {
        type: 'log',
        at: now(),
        line: `could not create the build Job: ${detail}`,
      };
      return buildFailed(
        logs,
        'TARGET_UNREACHABLE',
        `could not create Job ${name} in ${namespace}: ${detail}`,
        { job: name },
      );
    }

    yield {
      type: 'log',
      at: now(),
      line: `Job ${name} created in ${namespace}`,
    };

    const budget = deadlineFrom(this.options);
    let delivered = 0;
    let log = '';
    let outcome: JobOutcome | null = null;

    for (;;) {
      log = (await this.readLog(name)) ?? log;
      const lines = log.split('\n');
      for (const line of lines.slice(delivered)) {
        if (line.trim() === '') continue;
        yield { type: 'log', at: now(), line, step: name };
      }
      delivered = lines.length;

      outcome = await this.outcome(name);
      if (outcome !== null) break;

      if (budget.expired()) {
        yield {
          type: 'log',
          at: now(),
          line: `Job ${name} did not finish within the build budget; deleting it`,
        };
        await this.kill(name).catch(() => {});
        return buildFailed(
          logs,
          'TIMEOUT',
          `Job ${name} did not finish within the build budget`,
          { job: name },
        );
      }
      await budget.tick();
    }

    log = (await this.readLog(name)) ?? log;
    for (const line of log.split('\n').slice(delivered)) {
      if (line.trim() === '') continue;
      yield { type: 'log', at: now(), line, step: name };
    }

    if (outcome === 'failed') {
      return buildFailed(logs, 'BUILD_FAILED', `Job ${name} failed`, {
        job: name,
      });
    }
    if (outcome !== 'succeeded') {
      const ending =
        outcome === 'deadline'
          ? `Job ${name} was ended by the cluster for exceeding its deadline`
          : `Job ${name} was deleted before it finished`;
      yield { type: 'log', at: now(), line: ending };
      return buildFailed(logs, 'TIMEOUT', ending, { job: name });
    }

    const report = parseBuildReport(log);
    if (report === null) {
      return buildFailed(
        logs,
        'INTERNAL',
        `Job ${name} succeeded but reported no artifact`,
        { job: name },
      );
    }

    return buildSucceeded({
      source,
      spec,
      logs,
      level: this.buildLevel,
      report: { ...report, statement: { job: name, namespace } },
    });
  }

  cancel(handle: BuildHandle): Promise<void> {
    return this.kill(jobNameFor(handle.dispatchId));
  }

  private job(
    name: string,
    program: string,
    dockerConfig: string | null,
    buildSecretEnv: Record<string, string>,
  ): KubernetesObject {
    const env = [
      ...(dockerConfig === null
        ? []
        : [{ name: REGISTRY_AUTH_VAR, value: dockerConfig }]),
      ...Object.entries(buildSecretEnv).map(([name, value]) => ({
        name,
        value,
      })),
    ];
    return {
      apiVersion: 'batch/v1',
      kind: 'Job',
      metadata: {
        name,
        namespace: this.options.namespace,
        labels: { [JOB_LABEL]: name },
      },
      spec: {
        backoffLimit: 0,
        activeDeadlineSeconds: Math.ceil(
          (this.options.timeoutMs ?? DEFAULT_BUILD_TIMEOUT_MS) / 1000,
        ),
        ttlSecondsAfterFinished: JOB_TTL_SECONDS,
        template: {
          metadata: { labels: { [JOB_LABEL]: name } },
          spec: {
            restartPolicy: 'Never',
            serviceAccountName: this.options.serviceAccount,
            ...(this.options.nodeSelector === undefined
              ? {}
              : { nodeSelector: this.options.nodeSelector }),
            ...(this.options.tolerations === undefined
              ? {}
              : { tolerations: this.options.tolerations }),
            securityContext: {
              runAsNonRoot: true,
              runAsUser: 1000,
              runAsGroup: 1000,
              seccompProfile: { type: 'RuntimeDefault' },
            },
            containers: [
              {
                name: 'build',
                image: this.options.image,
                command: ['sh', '-c', program],
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: { drop: ['ALL'] },
                },
                ...(env.length === 0 ? {} : { env }),
              },
            ],
          },
        },
      },
    };
  }

  private async outcome(name: string): Promise<JobOutcome | null> {
    const job = await this.options.api.get({
      apiVersion: 'batch/v1',
      plural: 'jobs',
      namespace: this.options.namespace,
      name,
    });
    if (job === null) return 'gone';

    const status = (job.status ?? {}) as {
      succeeded?: number;
      failed?: number;
      conditions?: readonly { type: string; status: string; reason?: string }[];
    };
    if ((status.succeeded ?? 0) > 0) return 'succeeded';
    if (
      (status.conditions ?? []).some(
        (condition) =>
          condition.type === 'Failed' &&
          condition.status === 'True' &&
          condition.reason === 'DeadlineExceeded',
      )
    ) {
      return 'deadline';
    }
    if ((status.failed ?? 0) > 0) return 'failed';
    return null;
  }

  private kill(name: string): Promise<void> {
    return this.options.api.delete(
      {
        apiVersion: 'batch/v1',
        plural: 'jobs',
        namespace: this.options.namespace,
        name,
      },
      { propagation: 'Background' },
    );
  }

  private async readLog(name: string): Promise<string | null> {
    const podsLabelled = (label: string) =>
      this.options.api.list(
        {
          apiVersion: 'v1',
          plural: 'pods',
          namespace: this.options.namespace,
        },
        { labelSelector: `${label}=${name}` },
      );
    const pods = await podsLabelled(JOB_LABEL);
    const pod = pods?.[0]?.metadata.name;
    if (pod === undefined) return null;
    return this.options.api.logs(this.options.namespace, pod, {
      container: 'build',
    });
  }
}

import { inClusterConfigSchema } from '../../config/build-route-schemas.ts';

export const inClusterDescriptor = {
  kind: 'in-cluster',
  displayName: 'in-cluster',
  logo: 'kubernetes',
  buildLevel: 1,
  configSchema: inClusterConfigSchema,
  create(config, context) {
    if (!context.token) return null;
    return new InClusterBuildRoute({
      name: config.name,
      api: new KubernetesApi({
        apiServer: config.endpoint,
        token: context.token,
        ...(context.fetch ? { fetch: context.fetch } : {}),
      }),
      namespace: config.namespace,
      image: config.image,
      serviceAccount: config.serviceAccount,
      ...(config.nodeSelector === undefined
        ? {}
        : { nodeSelector: config.nodeSelector }),
      ...(config.tolerations === undefined
        ? {}
        : { tolerations: config.tolerations }),
      zeroConfigFrontend: context.manifest.build.zeroConfigFrontend,
    });
  },
} satisfies BuildRouteDescriptor;
