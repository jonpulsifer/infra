import type {
  StoreAdapter,
  TargetAdapter,
} from '../../../config/manifest.schema.ts';
import type {
  PolicyEngineState,
  TargetDiscovery,
  TargetInspection,
} from '../../../domain/capabilities.ts';
import {
  type ArtifactType,
  artifactAddress,
  type DesiredState,
} from '../../../domain/desired-state.ts';
import {
  type CloudRunAdapterConnection,
  targetLabel,
} from '../../../domain/target.ts';
import { workloadName } from '../../../domain/workload-name.ts';
import { cloudChecklist, cloudSurfaceProbe } from '../cloud/checklist.ts';
import { CloudHttp, type Fetcher, type TokenProvider } from '../cloud/http.ts';
import { cloudWriteFailure, orderedChecklist } from '../cloud/verdict.ts';
import type {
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
  RuntimeLogPage,
  RuntimeLogSubject,
  RuntimeLogTailOptions,
  StartedRun,
} from '../contract.ts';
import { RESTART_STAMP } from '../contract.ts';
import { type DeployEvents, deployEvents, internalFailure } from '../events.ts';
import { parseScopedRef, scopedRef } from '../ref.ts';
import { cloudRunJob } from './job.ts';
import {
  type CloudLogPage,
  cloudLogCursor,
  cloudLogRecord,
  encodeCloudLogCursor,
} from './logs.ts';
import { cloudSchedulerJob, jobInvokerPolicy, TIME_ZONE } from './scheduler.ts';
import {
  allowsUnauthenticated,
  CLOSED_INVOKER_POLICY,
  cloudRunService,
  type InvokerPolicy,
  workloadId,
} from './service.ts';
import {
  type CloudRunStatus,
  type CloudRunWorkload,
  cloudRunStatus,
  servingDigest,
} from './status.ts';

export interface CloudRunAdapterOptions {
  readonly token: TokenProvider;
  readonly fetch?: Fetcher;
  readonly pollIntervalMs?: number;
  readonly timeoutMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
  readonly logsEndpoint?: string;
  readonly schedulerEndpoint?: string;
}

const DEFAULT_POLL_MS = 1_000;
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1_000;
const DEFAULT_LOGS_ENDPOINT = 'https://logging.googleapis.com';
const DEFAULT_SCHEDULER_ENDPOINT = 'https://cloudscheduler.googleapis.com';
export const DEFAULT_ENDPOINT = 'https://run.googleapis.com';
const SERVICE_ID_LIMIT = 63;

const SERVICES = 'services';
const JOBS = 'jobs';
type Collection = typeof SERVICES | typeof JOBS;

const EXECUTIONS = 'executions';

const JOB_RESOURCE = 'cloud_run_job';
const SERVICE_RESOURCE = 'cloud_run_revision';
const EXECUTION_LABEL = 'run.googleapis.com/execution_name';

const DEFAULT_EXECUTION_PAGE = 20;

const EXECUTION_PAGE_ASKED = 100;

const SERVICE_NAME = 'Cloud Run';

const SERVICE_DISABLED = 'SERVICE_DISABLED';

const RUNTIME_ARCH = ['amd64'] as const;

const RESOURCE_CEILING = { cpu: '8', memory: '32Gi' } as const;

const NATIVE_STORE: readonly StoreAdapter[] = ['gcp-secret-manager'];

interface AdmissionPolicy {
  readonly globalPolicyEvaluationMode?: string;
  readonly defaultAdmissionRule?: {
    readonly evaluationMode?: string;
    readonly enforcementMode?: string;
  };
}

const BLOCKING = 'ENFORCED_BLOCK_AND_AUDIT_LOG';
const VERIFIES_NOTHING = 'ALWAYS_ALLOW';

export class CloudRunDeployAdapter implements DeployAdapter {
  readonly adapter: TargetAdapter = 'cloudrun';
  readonly artifactTypes: readonly ArtifactType[] = ['image'];

  private readonly events: DeployEvents;

  constructor(private readonly options: CloudRunAdapterOptions) {
    this.events = deployEvents(options.now);
  }

  async *apply(
    target: DeployTarget,
    desired: DesiredState,
  ): AsyncGenerator<DeployEvent, DeployVerdict, void> {
    const connection = this.connectionOf(target);
    if (connection === null) {
      return internalFailure('this Target is not a Cloud Run Target');
    }
    if (!this.artifactTypes.includes(desired.artifact.type)) {
      yield this.events.status('FAILED', { reason: 'INTERNAL' });
      return internalFailure(
        `cloudrun does not accept a ${desired.artifact.type} artifact`,
      );
    }
    const image = artifactAddress(
      desired.artifact,
      connection.reachableRegistries ?? [],
    );
    if (image === null) {
      yield this.events.status('FAILED', { reason: 'INTERNAL' });
      return internalFailure(
        'the artifact carries no address this Target can pull it by',
      );
    }

    const job = desired.kind === 'job';
    const fires = job ? (desired.schedule ?? null) : null;
    if (fires !== null && connection.serviceAccount === undefined) {
      yield this.events.status('FAILED', { reason: 'REJECTED' });
      return {
        phase: 'FAILED',
        reason: 'REJECTED',
        detail:
          'this Target names no runtime identity for a schedule to fire as',
      };
    }

    const id = workloadId(desired);
    const collection = job ? JOBS : SERVICES;
    const ref = refOf(connection, collection, id);
    const http = this.http(connection);

    yield this.events.status('APPLYING', { resource: id });

    if (job && fires === null) {
      const stopped = await this.unschedule(connection, id);
      if (stopped !== null) {
        yield this.events.log(
          `${stopped.detail ?? `the schedule on job ${id} could not be removed`} — this Component declares none, so the deploy continues and the grant below is what stops it firing`,
          id,
        );
      }
    }

    if (!job && !allowsUnauthenticated(desired.reach, desired.auth)) {
      const tightened = await this.setInvoker(
        http,
        connection,
        SERVICES,
        id,
        CLOSED_INVOKER_POLICY,
        `{reach: ${desired.reach}, auth: ${desired.auth}}`,
      );
      if (tightened !== null) {
        yield this.events.status('FAILED', {
          resource: id,
          reason: tightened.reason,
        });
        return { ...tightened, ref };
      }
    }

    const render = {
      project: connection.project,
      image,
      serviceAccount: connection.serviceAccount ?? null,
      useProjectAdmissionPolicy: connection.policyEndpoint !== undefined,
    };
    const document = job
      ? cloudRunJob(desired, render)
      : cloudRunService(desired, render);
    const applied = await http.json<unknown>({
      method: 'PATCH',
      path: `/v2/${parentOf(connection)}/${collection}/${encodeURIComponent(id)}`,
      query: { allowMissing: 'true' },
      body: document,
    });
    if (!applied.ok) {
      const verdict = cloudWriteFailure(applied, ref);
      yield this.events.status('FAILED', {
        resource: id,
        reason: verdict.reason,
      });
      return verdict;
    }
    yield this.events.log(`applied ${job ? 'job' : 'service'} ${id}`, id);

    const verdict = yield* this.awaitVerdict(
      http,
      connection,
      collection,
      id,
      ref,
    );
    if (verdict.phase !== 'LIVE') return verdict;

    if (job) {
      const bound = await this.setInvoker(
        http,
        connection,
        JOBS,
        id,
        jobInvokerPolicy(
          fires === null ? null : (connection.serviceAccount ?? null),
        ),
        'this job',
      );
      if (bound !== null) {
        yield this.events.status('FAILED', {
          resource: id,
          reason: bound.reason,
        });
        return { ...bound, ref };
      }
      if (fires === null) return verdict;

      const scheduled = await this.schedule(connection, id, fires, ref);
      if (scheduled !== null) {
        await this.setInvoker(
          http,
          connection,
          JOBS,
          id,
          jobInvokerPolicy(null),
          'this job',
        );
        yield this.events.status('FAILED', {
          resource: id,
          reason: scheduled.reason,
        });
        return { ...scheduled, ref };
      }
      yield this.events.log(
        `firing job ${id} on "${fires}" (${TIME_ZONE})`,
        id,
      );
      return verdict;
    }

    const written = await this.setInvoker(
      http,
      connection,
      SERVICES,
      id,
      CLOSED_INVOKER_POLICY,
      `{reach: ${desired.reach}, auth: ${desired.auth}}`,
    );
    if (written !== null) {
      yield this.events.status('FAILED', {
        resource: id,
        reason: written.reason,
      });
      return { ...written, ref };
    }
    return verdict;
  }

  async observe(
    target: DeployTarget,
    ref: DeployRef,
  ): Promise<ObservedState | null> {
    const connection = this.connectionOf(target);
    if (connection === null) return null;
    const placed = parseRef(connection, ref);
    if (placed === null) return null;

    const read = await this.read(
      this.http(connection),
      connection,
      placed.collection,
      placed.id,
    );
    if (read === null) return null;

    const status = cloudRunStatus(read);
    const schedule =
      placed.collection === JOBS
        ? await this.observeSchedule(connection, placed.id)
        : undefined;
    return {
      ref,
      phase: status.phase,
      artifactDigest: servingDigest(read),
      ...(schedule === undefined ? {} : { schedule }),
      ...(status.reason === undefined ? {} : { reason: status.reason }),
      ...(status.detail === undefined ? {} : { detail: status.detail }),
    };
  }

  async destroy(target: DeployTarget, ref: DeployRef): Promise<void> {
    const connection = this.connectionOf(target);
    if (connection === null) return;
    const placed = parseRef(connection, ref);
    if (placed === null) return;

    const { collection, id } = placed;
    const noun = collection === JOBS ? 'job' : 'service';
    if (collection === JOBS) {
      const stopped = await this.unschedule(connection, id);
      if (stopped !== null) {
        throw new Error(
          stopped.detail ?? `the schedule on job ${id} could not be removed`,
        );
      }
    }
    const deleted = await this.http(connection).json<unknown>({
      method: 'DELETE',
      path: `/v2/${parentOf(connection)}/${collection}/${encodeURIComponent(id)}`,
    });
    if (deleted.ok) return;
    if (deleted.kind === 'status' && deleted.status === 404) return;
    throw new Error(
      deleted.kind === 'status'
        ? `deleting ${noun} ${id} failed with ${deleted.status}: ${deleted.message}`
        : `deleting ${noun} ${id} failed: ${deleted.message}`,
    );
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
    const after = cloudLogCursor(options.after);
    const id = workloadName(subject, SERVICE_ID_LIMIT);
    const run = subject.execution;
    const response = await new CloudHttp({
      baseUrl: this.options.logsEndpoint ?? DEFAULT_LOGS_ENDPOINT,
      token: this.options.token,
      ...(this.options.fetch ? { fetch: this.options.fetch } : {}),
    }).json<CloudLogPage>({
      method: 'POST',
      path: '/v2/entries:list',
      body: {
        resourceNames: [`projects/${connection.project}`],
        filter: [
          `resource.type="${run === undefined ? SERVICE_RESOURCE : JOB_RESOURCE}"`,
          run === undefined
            ? `resource.labels.service_name="${id}"`
            : `resource.labels.job_name="${id}"`,
          `resource.labels.location="${connection.region}"`,
          ...(run === undefined
            ? []
            : [`labels."${EXECUTION_LABEL}"="${run}"`]),
          ...(after === null ? [] : [`timestamp>="${after.at}"`]),
        ].join(' AND '),
        orderBy: 'timestamp asc',
        pageSize: options.limit ?? 200,
      },
    });
    if (!response.ok) {
      throw new Error(`Cloud Logging read failed: ${response.message}`);
    }
    const records = (response.value.entries ?? [])
      .map(cloudLogRecord)
      .filter((record) => record !== null)
      .sort((left, right) =>
        left.at === right.at
          ? left.insertId.localeCompare(right.insertId)
          : left.at.localeCompare(right.at),
      )
      .filter(
        (record) =>
          after === null ||
          record.at > after.at ||
          (record.at === after.at && record.insertId > after.insertId),
      );
    const entries = records.map((record) => ({
      cursor: encodeCloudLogCursor(record),
      at: new Date(record.at),
      line: record.line,
      replica: record.replica,
    }));
    return {
      kind: 'stream',
      entries,
      cursor: entries.at(-1)?.cursor ?? options.after ?? null,
      reach: connection.logHistorySeconds ?? 0,
    };
  }

  async run(
    target: DeployTarget,
    ref: DeployRef,
    options: RunOptions = {},
  ): Promise<StartedRun> {
    const placed = this.placedJob(target, ref);
    if (placed.kind === 'none') return placed;

    const env = Object.entries(options.env ?? {}).map(([name, value]) => ({
      name,
      value,
    }));
    const started = await this.http(placed.connection).json<CloudOperation>({
      method: 'POST',
      path: `${placed.path}:run`,
      body:
        env.length === 0
          ? {}
          : { overrides: { containerOverrides: [{ env }] } },
    });
    if (!started.ok) {
      throw new Error(`running job ${placed.id} failed: ${started.message}`);
    }
    const name = started.value?.metadata?.name;
    return {
      kind: 'started',
      execution: {
        name: name === undefined ? placed.id : shortName(name),
        outcome: 'running',
        startedAt: null,
      },
    };
  }

  async restart(target: DeployTarget, ref: DeployRef): Promise<Restarted> {
    const connection = this.connectionOf(target);
    if (connection === null) {
      return {
        kind: 'none',
        because: `${targetLabel(target)} is not a Cloud Run Target`,
      };
    }
    const placed = parseRef(connection, ref);
    if (placed === null) {
      return {
        kind: 'none',
        because: 'this Deploy carries no handle on what it placed here',
      };
    }
    if (placed.collection === JOBS) {
      return {
        kind: 'none',
        because:
          'this ref names a job, which has runs rather than a process to restart',
      };
    }
    const http = this.http(connection);
    const path = `/v2/${parentOf(connection)}/${SERVICES}/${encodeURIComponent(placed.id)}`;
    const read = await http.json<CloudRunWorkload>({ method: 'GET', path });
    if (!read.ok) {
      if (read.kind === 'status' && read.status === 404) {
        return {
          kind: 'none',
          because: `${placed.id} is no longer on this Target`,
        };
      }
      throw new Error(`reading service ${placed.id} failed: ${read.message}`);
    }

    const at = new Date(this.events.now()).toISOString();
    const annotations = (
      read.value?.template as
        | { annotations?: Record<string, string> }
        | undefined
    )?.annotations;
    const written = await http.json<unknown>({
      method: 'PATCH',
      path,
      query: { updateMask: 'template.annotations' },
      body: {
        template: {
          annotations: { ...annotations, [RESTART_STAMP]: at },
        },
      },
    });
    if (!written.ok) {
      throw new Error(
        `restarting service ${placed.id} failed: ${written.message}`,
      );
    }
    return {
      kind: 'restarted',
      detail: `service ${placed.id} stamped ${RESTART_STAMP}=${at}; a new revision of the same image is rolling out`,
    };
  }

  async executions(
    target: DeployTarget,
    ref: DeployRef,
    limit = DEFAULT_EXECUTION_PAGE,
  ): Promise<JobRuns> {
    const placed = this.placedJob(target, ref);
    if (placed.kind === 'none') return placed;

    const read = await this.http(placed.connection).json<CloudExecutionPage>({
      method: 'GET',
      path: `${placed.path}/${EXECUTIONS}`,
      query: { pageSize: String(EXECUTION_PAGE_ASKED) },
    });
    if (!read.ok) {
      throw new Error(
        `reading the runs of job ${placed.id} failed: ${read.message}`,
      );
    }
    return {
      kind: 'executions',
      executions: (read.value?.executions ?? [])
        .map(cloudRunExecution)
        .sort((left, right) => startedAtOf(right) - startedAtOf(left))
        .slice(0, Math.max(1, limit)),
    };
  }

  private placedJob(
    target: DeployTarget,
    ref: DeployRef,
  ):
    | {
        readonly kind: 'job';
        readonly connection: CloudRunAdapterConnection;
        readonly id: string;
        readonly path: string;
      }
    | Extract<JobRuns, { kind: 'none' }> {
    const connection = this.connectionOf(target);
    if (connection === null) {
      return {
        kind: 'none',
        because: `${targetLabel(target)} is not a Cloud Run Target`,
      };
    }
    const placed = parseRef(connection, ref);
    if (placed === null) {
      return {
        kind: 'none',
        because: 'this Deploy carries no handle on what it placed here',
      };
    }
    if (placed.collection !== JOBS) {
      return {
        kind: 'none',
        because:
          'this ref names a service, which has a runtime tail rather than runs',
      };
    }
    return {
      kind: 'job',
      connection,
      id: placed.id,
      path: `/v2/${parentOf(connection)}/${JOBS}/${encodeURIComponent(placed.id)}`,
    };
  }

  async inspect(target: DeployTarget): Promise<TargetInspection> {
    const connection = this.connectionOf(target);
    if (connection === null) {
      throw new Error(`${targetLabel(target)} is not a Cloud Run Target`);
    }
    const http = this.http(connection);

    const probe = await http.json<unknown>({
      method: 'GET',
      path: `/v2/${parentOf(connection)}/services`,
      query: { pageSize: '1' },
    });

    const subject = {
      project: connection.project,
      service: SERVICE_NAME,
      scope: `${connection.project} in ${connection.region}`,
    };

    return {
      prerequisites: orderedChecklist(
        cloudChecklist(probe, subject),
        this.adapter,
      ),
      discovery: await this.discover(connection),
      surface: cloudSurfaceProbe(probe, subject),
    };
  }

  private async *awaitVerdict(
    http: CloudHttp,
    connection: CloudRunAdapterConnection,
    collection: Collection,
    id: string,
    ref: DeployRef,
  ): AsyncGenerator<DeployEvent, DeployVerdict, void> {
    const deadline =
      this.events.now() + (this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    let reported: DeployPhase = 'APPLYING';
    let said: string | undefined;

    for (;;) {
      const service = await this.read(http, connection, collection, id);
      const status: CloudRunStatus =
        service === null ? { phase: 'APPLYING' } : cloudRunStatus(service);

      if (status.phase !== reported) {
        reported = status.phase;
        yield this.events.status(status.phase, {
          resource: id,
          ...(status.reason === undefined ? {} : { reason: status.reason }),
          ...(status.detail === undefined ? {} : { detail: status.detail }),
        });
      }

      if (
        status.detail !== undefined &&
        status.detail !== said &&
        status.phase !== 'LIVE' &&
        status.phase !== 'FAILED'
      ) {
        said = status.detail;
        yield this.events.log(status.detail, id);
      }

      if (status.phase === 'LIVE') {
        const uri = service?.uri;
        return {
          phase: 'LIVE',
          ref,
          ...(uri === undefined ? {} : { url: uri }),
        };
      }

      if (status.phase === 'FAILED') {
        return {
          phase: 'FAILED',
          ref,
          reason: status.reason ?? 'STARTUP_FAILED',
          ...(status.detail === undefined ? {} : { detail: status.detail }),
          debug: status.debug,
        };
      }

      if (this.events.now() >= deadline) {
        yield this.events.status('FAILED', { resource: id, reason: 'TIMEOUT' });
        return {
          phase: 'FAILED',
          ref,
          reason: 'TIMEOUT',
          detail: status.detail ?? 'the revision did not settle in time',
          debug: status.debug,
        };
      }

      await this.wait();
    }
  }

  private async setInvoker(
    http: CloudHttp,
    connection: CloudRunAdapterConnection,
    collection: Collection,
    id: string,
    policy: InvokerPolicy,
    describes: string,
  ): Promise<Omit<Extract<DeployVerdict, { phase: 'FAILED' }>, 'ref'> | null> {
    const written = await http.json<unknown>({
      method: 'POST',
      path: `/v2/${parentOf(connection)}/${collection}/${encodeURIComponent(id)}:setIamPolicy`,
      body: policy,
    });
    if (written.ok) return null;
    if (
      written.kind === 'status' &&
      written.status === 404 &&
      policy.policy.bindings.length === 0
    ) {
      return null;
    }
    const failure = cloudWriteFailure(written, id);
    return {
      phase: 'FAILED',
      reason: failure.reason,
      detail: `the invoker policy for ${describes} could not be written: ${failure.detail}`,
      debug: failure.debug,
    };
  }

  private async schedule(
    connection: CloudRunAdapterConnection,
    id: string,
    schedule: string,
    name: DeployRef,
  ): Promise<Omit<Extract<DeployVerdict, { phase: 'FAILED' }>, 'ref'> | null> {
    const document = cloudSchedulerJob(schedule, {
      connection: { ...connection, endpoint: this.endpointOf(connection) },
      name,
      serviceAccount: connection.serviceAccount ?? '',
    });
    const path = `/v1/${parentOf(connection)}/${JOBS}`;
    const patched = await this.scheduler().json<unknown>({
      method: 'PATCH',
      path: `${path}/${encodeURIComponent(id)}`,
      query: { updateMask: 'schedule,timeZone,httpTarget' },
      body: document,
    });
    if (patched.ok) return null;
    const written =
      patched.kind === 'status' && patched.status === 404
        ? await this.scheduler().json<unknown>({
            method: 'POST',
            path,
            body: document,
          })
        : patched;
    if (written.ok) return null;
    const failure = cloudWriteFailure(written, id);
    return {
      phase: 'FAILED',
      reason: failure.reason,
      detail: `job ${id} could not be put on the schedule "${schedule}": ${failure.detail}`,
      debug: failure.debug,
    };
  }

  private async observeSchedule(
    connection: CloudRunAdapterConnection,
    id: string,
  ): Promise<string | null | undefined> {
    const read = await this.scheduler().json<{ schedule?: unknown }>({
      method: 'GET',
      path: `/v1/${parentOf(connection)}/${JOBS}/${encodeURIComponent(id)}`,
    });
    if (read.ok) {
      return typeof read.value?.schedule === 'string'
        ? read.value.schedule
        : null;
    }
    if (
      read.kind === 'status' &&
      (read.status === 404 || read.reason === SERVICE_DISABLED)
    ) {
      return null;
    }
    return undefined;
  }

  private async unschedule(
    connection: CloudRunAdapterConnection,
    id: string,
  ): Promise<Omit<Extract<DeployVerdict, { phase: 'FAILED' }>, 'ref'> | null> {
    const removed = await this.scheduler().json<unknown>({
      method: 'DELETE',
      path: `/v1/${parentOf(connection)}/${JOBS}/${encodeURIComponent(id)}`,
    });
    if (removed.ok) return null;
    if (removed.kind !== 'status') {
      return {
        phase: 'FAILED',
        reason: 'TARGET_UNREACHABLE',
        detail: `the schedule on job ${id} could not be removed: ${removed.message}`,
      };
    }
    if (removed.status === 404 || removed.reason === SERVICE_DISABLED) {
      return null;
    }
    const failure = cloudWriteFailure(removed, id);
    return {
      phase: 'FAILED',
      reason: failure.reason,
      detail: `the schedule on job ${id} could not be removed: ${failure.detail}`,
      debug: failure.debug,
    };
  }

  private async discover(
    connection: CloudRunAdapterConnection,
  ): Promise<TargetDiscovery> {
    return {
      arch: [...RUNTIME_ARCH],
      gpu: false,
      resourceCeiling: { ...RESOURCE_CEILING },
      persistence: false,
      postgres: connection.network !== undefined,
      valkey: connection.network !== undefined,
      egressFiltering: false,
      policyEngine: await this.admissionPolicy(connection),
      logHistorySeconds: connection.logHistorySeconds ?? 0,
      servedHosts: connection.servedHosts ?? [],
      reachableRegistries: connection.reachableRegistries ?? [],
      reachableSecretStores: [...NATIVE_STORE],
    };
  }

  private async admissionPolicy(
    connection: CloudRunAdapterConnection,
  ): Promise<PolicyEngineState> {
    if (connection.policyEndpoint === undefined) {
      return { installed: false, mode: null };
    }
    const read = await new CloudHttp({
      baseUrl: connection.policyEndpoint,
      token: this.options.token,
      ...(this.options.fetch === undefined
        ? {}
        : { fetch: this.options.fetch }),
    }).json<AdmissionPolicy>({
      method: 'GET',
      path: `/v1/projects/${encodeURIComponent(connection.project)}/policy`,
    });
    if (!read.ok || read.value === undefined) {
      return { installed: false, mode: null };
    }

    const rule = read.value.defaultAdmissionRule;
    const blocking = rule?.enforcementMode === BLOCKING;
    const verifies =
      rule?.evaluationMode !== undefined &&
      rule.evaluationMode !== VERIFIES_NOTHING;
    return {
      installed: true,
      mode: blocking && verifies ? 'ENFORCE' : 'AUDIT',
    };
  }

  private endpointOf(connection: CloudRunAdapterConnection): string {
    return connection.endpoint ?? DEFAULT_ENDPOINT;
  }

  private http(connection: CloudRunAdapterConnection): CloudHttp {
    return new CloudHttp({
      baseUrl: this.endpointOf(connection),
      token: this.options.token,
      ...(this.options.fetch === undefined
        ? {}
        : { fetch: this.options.fetch }),
    });
  }

  private scheduler(): CloudHttp {
    return new CloudHttp({
      baseUrl: this.options.schedulerEndpoint ?? DEFAULT_SCHEDULER_ENDPOINT,
      token: this.options.token,
      ...(this.options.fetch === undefined
        ? {}
        : { fetch: this.options.fetch }),
    });
  }

  private connectionOf(target: DeployTarget): CloudRunAdapterConnection | null {
    return target.connection.adapter === 'cloudrun' ? target.connection : null;
  }

  private async read(
    http: CloudHttp,
    connection: CloudRunAdapterConnection,
    collection: Collection,
    id: string,
  ): Promise<CloudRunWorkload | null> {
    const read = await http.json<CloudRunWorkload>({
      method: 'GET',
      path: `/v2/${parentOf(connection)}/${collection}/${encodeURIComponent(id)}`,
    });
    return read.ok ? (read.value ?? null) : null;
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

interface CloudOperation {
  readonly metadata?: { readonly name?: string };
}

interface CloudExecutionPage {
  readonly executions?: readonly CloudExecution[];
}

interface CloudExecution {
  readonly name?: string;
  readonly startTime?: string;
  readonly createTime?: string;
  readonly succeededCount?: number;
  readonly failedCount?: number;
  readonly conditions?: readonly {
    readonly type?: string;
    readonly state?: string;
    readonly message?: string;
  }[];
  readonly template?: {
    readonly containers?: readonly {
      readonly env?: readonly {
        readonly name?: string;
        readonly value?: string;
      }[];
    }[];
  };
}

function cloudRunExecution(execution: CloudExecution): JobExecution {
  const completed = (execution.conditions ?? []).find(
    (condition) => condition.type === 'Completed',
  );
  const at = execution.startTime ?? execution.createTime;
  const outcome =
    completed?.state === 'CONDITION_SUCCEEDED' ||
    (completed === undefined && (execution.succeededCount ?? 0) > 0)
      ? 'passed'
      : completed?.state === 'CONDITION_FAILED' ||
          (execution.failedCount ?? 0) > 0
        ? 'failed'
        : 'running';
  const ranWith = (execution.template?.containers ?? [])
    .flatMap((container) => container.env ?? [])
    .filter((entry) => entry.value !== undefined && entry.name !== undefined)
    .map((entry) => entry.name);
  const detail = [
    ...(ranWith.length === 0 ? [] : [`ran with ${ranWith.join(', ')}`]),
    ...(completed?.message === undefined ? [] : [completed.message]),
  ].join(' · ');
  return {
    name: shortName(execution.name ?? ''),
    outcome,
    startedAt: at === undefined ? null : new Date(at),
    ...(detail === '' ? {} : { detail }),
  };
}

function startedAtOf(execution: JobExecution): number {
  return execution.startedAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
}

function shortName(name: string): string {
  return name.slice(name.lastIndexOf('/') + 1);
}

function parentOf(connection: CloudRunAdapterConnection): string {
  return `projects/${connection.project}/locations/${connection.region}`;
}

function refOf(
  connection: CloudRunAdapterConnection,
  collection: Collection,
  id: string,
): DeployRef {
  return scopedRef(parentOf(connection), collection, id);
}

function parseRef(
  connection: CloudRunAdapterConnection,
  ref: DeployRef,
): { collection: Collection; id: string } | null {
  const parent = parentOf(connection);
  for (const collection of [SERVICES, JOBS] as const) {
    const id = parseScopedRef(parent, collection, ref);
    if (id !== null) return { collection, id };
  }
  return null;
}
