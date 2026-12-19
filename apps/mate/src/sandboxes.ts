import { createHash, randomUUID } from 'node:crypto';
import { PROTOCOL_VERSION } from '@repo/mate-hands/protocol';
import { prepareAgentWorkspace } from './agent-workspace.ts';
import { type ChannelName, type ThreadRef, threadKey } from './channel.ts';
import { type Clock, systemClock } from './clock.ts';
import type { SnapshotConfig } from './config.ts';
import { Credentials } from './credentials.ts';
import { type ExecutorClient, HARNESS_CONTAINER } from './executor.ts';
import {
  type Epochs,
  ExecutorEnv,
  ExecutorLink,
  type ExecutorTarget,
  LeaseFailure,
  SandboxGone,
} from './executor-env.ts';
import {
  type ExecClose,
  type Kube,
  KubeError,
  type KubeList,
  type KubeObject,
  kubeError,
  ok,
} from './kube.ts';
import {
  AGENT_HOME,
  type EphemeralSandboxHandle,
  type EphemeralSandboxOptions,
  EXECUTOR_LABEL,
  type Executor,
  type ExecutorDropReason,
  type KubeExecutorDeps,
  type OnMintStep,
  type SandboxSource,
  START_BUDGET_MS,
  type TeardownReason,
  type ThreadExecutor,
  type ThreadExecutorHooks,
  TTL_MS,
  WORKSPACE,
} from './lease.ts';
import { plain } from './log.ts';
import {
  authorizationId,
  DEFAULT_PROFILE,
  laneOf,
  type Network,
  PROFILE_LABEL,
  type Profile,
} from './profiles.ts';
import { redact } from './redact.ts';
import {
  type ClaimRef,
  type LeaseDeps,
  type SandboxHandle,
  SandboxSlots,
  ThreadExecutorImpl,
} from './sandbox-lease.ts';
import {
  DEFAULT_SHAPE,
  EXTENSIONS_API,
  RUNC,
  type SandboxShape,
  SHAPE_LABEL,
  shapeKey,
  WORKSPACE_LABEL,
  workerTemplate,
} from './sandbox-shape.ts';
import {
  ArchiveTooLargeError,
  captureWorkspaceArchive,
  inspectGitState,
  restoreWorkspaceArchive,
} from './snapshot-archive.ts';
import type {
  SnapshotKind,
  SnapshotRecord,
  SnapshotTrigger,
} from './snapshot-store.ts';

const SANDBOXES = '/apis/agents.x-k8s.io/v1beta1';
const EXTENSIONS = `/apis/${EXTENSIONS_API}`;
const PODS = '/api/v1';
const LAUNCH_TYPE_LABEL = 'agents.x-k8s.io/launch-type';
const WARM = 'warm';
const REFRESHED_ANNOTATION = 'lolwtf.ca/checkout-refreshed';
const TEAM_BINDING_ANNOTATION = 'lolwtf.ca/team-binding';
const TEAM_SNAPSHOT_MISMATCH =
  'Snapshot does not match the current Team coordinator, workspace or permissions.';
export const SUSPENDED_AT_ANNOTATION = 'lolwtf.ca/suspended-at';
const ARCHIVE_SWEEP_BATCH = 100;
const DAY_MS = 86_400_000;
const DEFAULT_SNAPSHOT_CONFIG: SnapshotConfig = {
  storageClass: null,
  homeSize: '5Gi',
  workspaceSize: '15Gi',
  suspendTimeoutMinutes: 30,
  maxSuspendMinutes: 1440,
  retentionDays: 30,
  maxSnapshotsPerThread: 10,
  maxArchiveBytes: 256 * 1024 * 1024,
  s3: null,
};

export class SnapshotError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 413 | 502 | 503,
    message: string,
  ) {
    super(message);
  }
}

export const MINTED_BY = 'mate';
export const MINTED_BY_READER = 'mate-reader';
export const MINTED_BY_LABEL = 'lolwtf.ca/minted-by';
const READER_NETWORK: Network = 'mate-sandbox-reader';
export const THREAD_LABEL = 'lolwtf.ca/thread';
export const CHANNEL_LABEL = 'lolwtf.ca/channel';
export const SURFACE_LABEL = 'lolwtf.ca/surface';
export const GUILD_LABEL = 'lolwtf.ca/guild';
export const SUBAGENT_LABEL = 'lolwtf.ca/subagent';
export const PARENT_THREAD_LABEL = 'lolwtf.ca/parent-thread';
const DEFAULT_MAX_SUBAGENT_SANDBOXES = 2;
const MAX_SUBAGENT_SANDBOXES_PER_PARENT = 1;
const EXECUTOR = String(PROTOCOL_VERSION);
const LANE_LABEL = 'lolwtf.ca/turn-lane';
export const TURN_ANNOTATION = 'lolwtf.ca/turn-started';

export const SPARE_SWEEP_MS = 5 * 60_000;
const READY_TIMEOUT_MS = 300_000;
const REFRESH_TIMEOUT_MS = 60_000;
const GONE_TIMEOUT_MS = 180_000;
const WATCH_SECONDS = 60;
const WATCH_IDLE_MS = 1_000;
const STDERR_LIMIT = 500;
const MERGE_PATCH = 'application/merge-patch+json';

interface Condition {
  type: string;
  status: string;
  reason?: string;
  message?: string;
}

export interface SandboxStatus {
  conditions?: Condition[];
  selector?: string;
  podIPs?: string[];
  nodeName?: string;
}

export type Sandbox = KubeObject<Record<string, unknown>, SandboxStatus>;

export type Claim = KubeObject<
  Record<string, unknown>,
  { conditions?: Condition[]; sandbox?: { name?: string } }
>;

function unboundTeamClaim(claim: Claim): boolean {
  return (
    claim.metadata.labels?.[PROFILE_LABEL]?.startsWith('team_') === true &&
    !claim.metadata.annotations?.[TEAM_BINDING_ANNOTATION]
  );
}

function claimRef(claim: Claim): ClaimRef {
  const { name, uid } = claim.metadata;
  if (!uid) throw new Error(`claim ${name} has no UID`);
  return { name, uid };
}

function ownsWorker(claim: Claim, worker: Sandbox): boolean {
  const { name, uid } = claimRef(claim);
  return Boolean(
    worker.metadata.ownerReferences?.some(
      (owner) =>
        owner.controller &&
        owner.kind === 'SandboxClaim' &&
        owner.name === name &&
        owner.uid === uid,
    ),
  );
}

function claimReady(claim: Claim): boolean {
  return (
    claim.status?.conditions?.find((c) => c.type === 'Ready')?.status ===
      'True' && Boolean(claim.status?.sandbox?.name)
  );
}

function whyClaimNotReady(claim: Claim): string {
  const ready = claim.status?.conditions?.find((c) => c.type === 'Ready');
  if (!ready) return 'no Ready condition yet';
  return (
    [ready.reason, ready.message].filter(Boolean).join(': ') || 'not ready'
  );
}

function guildTag(guildId: string): string {
  return new Bun.CryptoHasher('sha256')
    .update(guildId)
    .digest('hex')
    .slice(0, 6);
}

export interface SandboxInventoryItem {
  readonly name: string;
  readonly threadId: string | null;
  readonly profile: string;
  readonly runtime: string;
  readonly ready: boolean;
  readonly cluster?: string;
  readonly operatingMode?: 'Running' | 'Suspended';
  readonly storage?: 'pvc' | 'emptyDir';
}

function hasPersistentVolumes(sandbox: Sandbox): boolean {
  const templates = sandbox.spec?.volumeClaimTemplates;
  return Array.isArray(templates) && templates.length > 0;
}

function operatingModeOf(sandbox: Sandbox): 'Running' | 'Suspended' {
  return sandbox.spec?.operatingMode === 'Suspended' ? 'Suspended' : 'Running';
}

type Pod = KubeObject<Record<string, unknown>, { phase?: string }>;

const SNOWFLAKE = /^\d{15,22}$/;
const SLACK_CHANNEL = /^[A-Z][A-Z0-9]{1,20}$/;
const SLACK_TS = /^\d{10}\.\d{6}$/;
const WEB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function sandboxName(thread: ThreadRef): string {
  if (thread.channel === 'discord') {
    if (!SNOWFLAKE.test(thread.thread)) {
      throw new Error(`thread id ${thread.thread} is not a snowflake`);
    }
    return `crew-${thread.thread}`;
  }
  if (thread.channel === 'web') {
    if (thread.chat !== 'web' || !WEB_ID.test(thread.thread)) {
      throw new Error(
        `thread ${thread.chat}/${thread.thread} is not a web thread`,
      );
    }
    return `crew-web-${thread.thread}`;
  }
  if (!SLACK_CHANNEL.test(thread.chat) || !SLACK_TS.test(thread.thread)) {
    throw new Error(
      `thread ${thread.chat}/${thread.thread} is not a Slack thread`,
    );
  }
  return `crew-slack-${thread.chat.toLowerCase()}-${thread.thread.replace('.', '-')}`;
}

export function sandboxNameFor(thread: ThreadRef, profile: Profile): string {
  const name = sandboxName(thread);
  return profile.sandbox.network === READER_NETWORK ? `${name}-r` : name;
}

function shortHash(value: string, length = 12): string {
  return createHash('sha256').update(value).digest('hex').slice(0, length);
}

export function subagentSandboxName(
  parentKey: string,
  subagentId: string,
): string {
  return `crew-sub-${shortHash(`${parentKey}:${subagentId}`, 16)}`;
}

function refreshScript(): string {
  return `set -e; cd ${WORKSPACE}; git fetch --depth 1 origin "$1"; git reset --hard FETCH_HEAD`;
}

function condition(sandbox: Sandbox, type: string): Condition | undefined {
  return sandbox.status?.conditions?.find((c) => c.type === type);
}

export function isReady(sandbox: Sandbox): boolean {
  return condition(sandbox, 'Ready')?.status === 'True';
}

function whyNotReady(sandbox: Sandbox): string {
  const ready = condition(sandbox, 'Ready');
  if (!ready) return 'no Ready condition yet';
  return (
    [ready.reason, ready.message].filter(Boolean).join(': ') || 'not ready'
  );
}

export function workerLabels(
  guildId: string,
  profile: Profile,
): Record<string, string> {
  const reader = profile.sandbox.network === READER_NETWORK;
  return {
    'app.kubernetes.io/name': profile.sandbox.network,
    'app.kubernetes.io/part-of': 'mate',
    [MINTED_BY_LABEL]: reader ? MINTED_BY_READER : MINTED_BY,
    [GUILD_LABEL]: guildId,
    [EXECUTOR_LABEL]: EXECUTOR,
    [PROFILE_LABEL]: profile.id,
    ...(profile.workspace ? { [WORKSPACE_LABEL]: profile.workspace.key } : {}),
  };
}

function threadLabels(thread: ThreadRef): Record<string, string> {
  return {
    [SURFACE_LABEL]: thread.channel,
    [THREAD_LABEL]: thread.thread,
    [CHANNEL_LABEL]: thread.chat,
  };
}

export function sandboxLabels(
  thread: ThreadRef,
  guildId: string,
  profile: Profile,
): Record<string, string> {
  return {
    ...workerLabels(guildId, profile),
    ...threadLabels(thread),
    [LANE_LABEL]: laneOf(profile),
  };
}

function claimLane(
  labels: Record<string, string>,
  profiles?: ReadonlyMap<string, Profile>,
) {
  const profile = profiles?.get(labels[PROFILE_LABEL] ?? '');
  const lane = labels[LANE_LABEL];
  return lane === 'interactive' || lane === 'automation'
    ? lane
    : profile
      ? laneOf(profile)
      : 'interactive';
}

function threadOf(labels: Record<string, string>): ThreadRef | null {
  const id = labels[THREAD_LABEL];
  const channelId = labels[CHANNEL_LABEL];
  if (!id || !channelId) return null;
  const channel = (labels[SURFACE_LABEL] ?? 'discord') as ChannelName;
  return { channel, chat: channelId, thread: id };
}

function runtimeOf(sandbox: Sandbox): string {
  const template = sandbox.spec?.podTemplate as
    | { spec?: { runtimeClassName?: string } }
    | undefined;
  return template?.spec?.runtimeClassName ?? RUNC;
}

function shapeOf(sandbox: Sandbox): string | null {
  const template = sandbox.spec?.podTemplate as
    | { metadata?: { labels?: Record<string, string> } }
    | undefined;
  const key = template?.metadata?.labels?.[SHAPE_LABEL];
  return key ? `${runtimeOf(sandbox)}/${key}` : null;
}

function belongsTo(labels: Record<string, string>, thread: ThreadRef): boolean {
  return (
    labels[THREAD_LABEL] === thread.thread &&
    (labels[SURFACE_LABEL] ?? 'discord') === thread.channel &&
    (labels[CHANNEL_LABEL] ?? thread.chat) === thread.chat
  );
}

async function runningPod(
  kube: Kube,
  namespace: string,
  sandbox: Sandbox,
): Promise<Pod | null> {
  const selector = sandbox.status?.selector;
  const uid = sandbox.metadata.uid;
  if (!selector || !uid) return null;
  const pods = await kube.json<KubeList<Pod>>(
    `${PODS}/namespaces/${namespace}/pods`,
    { query: { labelSelector: selector } },
  );
  return (
    pods.items.find(
      (candidate) =>
        !candidate.metadata.deletionTimestamp &&
        candidate.status?.phase === 'Running' &&
        candidate.metadata.ownerReferences?.some(
          (o) => o.controller && o.kind === 'Sandbox' && o.uid === uid,
        ),
    ) ?? null
  );
}

export async function resolvePod(
  kube: Kube,
  namespace: string,
  sandbox: Sandbox,
): Promise<string> {
  const name = sandbox.metadata.name;
  const pod = await runningPod(kube, namespace, sandbox);
  if (!pod) {
    throw new Error(
      `sandbox ${name} has no running pod for ${sandbox.status?.selector ?? 'its selector'}`,
    );
  }
  return pod.metadata.name;
}

async function waitUntilGone(
  kube: Kube,
  path: string,
  name: string,
  timeoutMs: number,
  uid?: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const query = { fieldSelector: `metadata.name=${name}` };
  for (;;) {
    const list = await kube.json<KubeList<KubeObject>>(path, { query });
    if (
      !list.items.length ||
      (uid && !list.items.some((item) => item.metadata.uid === uid))
    )
      return;
    const left = deadline - Date.now();
    if (left <= 0) break;
    const events = kube.watch<unknown>(
      path,
      { ...query, resourceVersion: list.metadata.resourceVersion ?? '' },
      Math.min(WATCH_SECONDS, Math.ceil(left / 1000)),
    );
    let saw = false;
    for await (const event of events) {
      saw = true;
      if (event.type === 'DELETED') return;
    }
    if (!saw) await idle(deadline);
  }
  throw new Error(`${name} was still there after ${timeoutMs / 1000}s`);
}

export function waitForPodGone(
  kube: Kube,
  namespace: string,
  pod: string,
  timeoutMs = GONE_TIMEOUT_MS,
): Promise<void> {
  return waitUntilGone(
    kube,
    `${PODS}/namespaces/${namespace}/pods`,
    pod,
    timeoutMs,
  );
}

export interface ExecutorLayout {
  readonly workspace: string;
  readonly home: string;
  readonly expectHome: string | null;
  readonly epochs?: Epochs;
}

const SANDBOX_LAYOUT: ExecutorLayout = {
  workspace: WORKSPACE,
  home: AGENT_HOME,
  expectHome: AGENT_HOME,
};

export class KubeExecutor implements Executor {
  private readonly threads = new Map<string, ThreadExecutorImpl>();
  private readonly standing = new Map<
    string,
    { ref: ThreadRef; name: string; profile: string }
  >();
  private readonly slots: SandboxSlots;
  private readonly credentials: Credentials;
  private readonly clock: Clock;
  private readonly leaseDeps: LeaseDeps;
  private readonly ephemerals = new Set<{
    parentKey: string;
    close(): Promise<void>;
  }>();
  private readonly liveClaimKeys = new Set<string>();
  private warming: Promise<void> | null = null;
  private again = false;

  constructor(
    private readonly deps: KubeExecutorDeps,
    private readonly layout: ExecutorLayout = SANDBOX_LAYOUT,
  ) {
    this.clock = deps.clock ?? systemClock;
    this.slots = new SandboxSlots({
      capacity: () => deps.capacity?.() ?? null,
      clock: this.clock,
      log: deps.log,
      metrics: deps.metrics,
      evict: (key, wanted) => this.evict(key, wanted),
    });
    this.credentials = new Credentials({
      kube: deps.kube,
      ...(deps.tokenKube ? { tokenKube: deps.tokenKube } : {}),
      namespace: this.namespace,
      ...(deps.tokenNamespace ? { tokenNamespace: deps.tokenNamespace } : {}),
      config: deps.config,
      log: deps.log,
      clock: this.clock,
      metrics: deps.metrics,
      githubApp: deps.githubApp,
      kthxSites: deps.kthxSites,
      kthxApiUrl: deps.kthxApiUrl,
      credentialTtlMs: deps.credentialTtlMs,
      githubAllowedRepos: deps.githubAllowedRepos,
      clusterCa: deps.clusterCa,
      sshKey: deps.sshKey,
      talosconfig: deps.talosconfig,
      home: layout.home,
    });
    this.leaseDeps = {
      skills: deps.skills,
      log: deps.log,
      clock: this.clock,
      metrics: deps.metrics,
      slots: this.slots,
      credentials: this.credentials,
      workspace: layout.workspace,
      home: layout.home,
      acquire: (ref, profile, onStep) => this.acquire(ref, profile, onStep),
      find: (ref, profile) => this.findReady(ref, profile),
      link: (handle) => this.link(handle),
      slide: (name) => this.slide(name),
      lose: (name) => this.lose(name),
      discard: (name) => this.discardOne(name),
    };
  }

  get namespace(): string {
    return this.deps.config.namespace ?? this.deps.kube.namespace;
  }

  thread(
    ref: ThreadRef,
    hooks: ThreadExecutorHooks,
    profile: Profile,
  ): ThreadExecutor {
    const key = threadKey(ref);
    const known = this.threads.get(key);
    if (known) {
      if (known.profile.id !== profile.id) {
        throw new Error(
          `thread ${key} is held under profile ${known.profile.id}, not ${profile.id}`,
        );
      }
      if (profile.team && !known.openLease) known.profile = profile;
      known.hooks = hooks;
      return known;
    }
    const standing = this.standing.get(key);
    const made = new ThreadExecutorImpl(
      ref,
      key,
      hooks,
      this.leaseDeps,
      profile,
      standing?.profile === profile.id ? standing.name : null,
    );
    this.threads.set(key, made);
    return made;
  }

  async ephemeralSandbox(
    options: EphemeralSandboxOptions,
  ): Promise<EphemeralSandboxHandle> {
    const parentKey = threadKey(options.parentRef);
    const maxGlobal =
      this.deps.maxSubagentSandboxes ?? DEFAULT_MAX_SUBAGENT_SANDBOXES;
    if (this.ephemerals.size >= maxGlobal) {
      throw new Error(
        `at most ${maxGlobal} ephemeral subagent sandboxes may run at once`,
      );
    }
    const forParent = [...this.ephemerals].filter(
      (item) => item.parentKey === parentKey,
    ).length;
    if (forParent >= MAX_SUBAGENT_SANDBOXES_PER_PARENT) {
      throw new Error(
        `at most ${MAX_SUBAGENT_SANDBOXES_PER_PARENT} ephemeral subagent sandbox may run per thread at once`,
      );
    }
    const ephemeralProfile: Profile = {
      ...options.profile,
      mode: 'job',
      sandbox: { ...options.profile.sandbox, spares: false },
    };
    const templateKey = ephemeralProfile.workspace
      ? `${ephemeralProfile.id}-${ephemeralProfile.workspace.key.slice(0, 8)}`
      : ephemeralProfile.id;
    const templateName = `crew-${guildTag(this.deps.guildId)}-sub-${templateKey}`;
    const claimName = subagentSandboxName(parentKey, options.subagentId);
    const labels = {
      ...workerLabels(this.deps.guildId, ephemeralProfile),
      [SUBAGENT_LABEL]: shortHash(options.subagentId, 16),
      [PARENT_THREAD_LABEL]: shortHash(parentKey, 16),
      [LANE_LABEL]: 'automation',
    };
    const entry = {
      parentKey,
      close: async () => {},
    };
    this.ephemerals.add(entry);
    let claim: ClaimRef | null = null;
    let link: ExecutorLink | null = null;
    let client: ExecutorClient | null = null;
    let closed = false;
    const creds = this.credentials.turn(ephemeralProfile, options.turnContext);
    const cleanup = async () => {
      if (closed) return;
      closed = true;
      this.ephemerals.delete(entry);
      creds.seal();
      link?.seal();
      if (handle && client) {
        await creds.retire(handle, link?.current() ?? null).catch(() => {});
      }
      await creds.revoke().catch(() => {});
      await link?.close().catch(() => {});
      if (claim) await this.unclaim(claim, false).catch(() => {});
    };
    entry.close = cleanup;
    let handle: SandboxHandle | null = null;
    try {
      if (options.signal?.aborted) {
        throw options.signal.reason ?? new Error('aborted');
      }
      options.onEvent?.({ kind: 'step', step: 'creating' });
      const image = await this.deps.image();
      const shape = this.shape();
      await this.apply(
        'sandboxtemplates',
        templateName,
        workerTemplate({
          name: templateName,
          namespace: this.namespace,
          labels: workerLabels(this.deps.guildId, ephemeralProfile),
          config: this.deps.config,
          image,
          profile: ephemeralProfile,
          shape,
        }),
      );
      await this.apply('sandboxwarmpools', templateName, {
        apiVersion: EXTENSIONS_API,
        kind: 'SandboxWarmPool',
        metadata: {
          name: templateName,
          namespace: this.namespace,
          labels: workerLabels(this.deps.guildId, ephemeralProfile),
        },
        spec: {
          replicas: 0,
          sandboxTemplateRef: { name: templateName },
          updateStrategy: { type: 'Recreate' },
        },
      });
      const response = await this.deps.kube.request(
        this.extensionPath('sandboxclaims'),
        {
          method: 'POST',
          body: {
            apiVersion: EXTENSIONS_API,
            kind: 'SandboxClaim',
            metadata: {
              name: claimName,
              namespace: this.namespace,
              labels,
            },
            spec: {
              warmPoolRef: { name: templateName },
              lifecycle: {
                shutdownTime: this.shutdownTime(),
                shutdownPolicy: 'Delete',
              },
            },
          },
        },
      );
      if (!ok(response)) throw await kubeError(response);
      claim = claimRef((await response.json()) as Claim);
      options.onEvent?.({ kind: 'step', step: 'booting' });
      const sandbox = await this.waitBound(claim);
      handle = await this.handle(claim, sandbox, 'fresh');
      options.onEvent?.({ kind: 'connecting' });
      link = this.link(handle);
      client = await link.get(options.signal);
      await creds.stamp(handle, client);
      if (ephemeralProfile.workspace) {
        await prepareAgentWorkspace(
          client,
          creds,
          ephemeralProfile.workspace,
          this.deps.skills?.(ephemeralProfile) ?? [],
          options.signal ?? new AbortController().signal,
        );
      }
      options.onEvent?.({
        kind: 'ready',
        sandbox: handle.sandbox,
        source: 'fresh',
      });
      const envId = `mate-hands:subagent:${randomUUID()}`;
      const lease = {
        client: async (signal?: AbortSignal) => {
          if (closed) return new LeaseFailure('ephemeral sandbox closed');
          try {
            return await link!.get(signal);
          } catch (error) {
            return new LeaseFailure(plain(error));
          }
        },
        current: () => (closed ? null : (link?.current() ?? null)),
        drop: (dropped: ExecutorClient, reason: ExecutorDropReason) => {
          link?.drop(dropped, reason);
        },
      };
      const envFor = (cwd: string) =>
        new ExecutorEnv({
          id: envId,
          cwd,
          home: this.layout.home,
          clock: this.clock,
          metrics: this.deps.metrics,
          lease: () => lease,
        });
      return {
        sandboxName: handle.sandbox,
        env: envFor(this.layout.workspace),
        envFor,
        close: cleanup,
      };
    } catch (error) {
      await cleanup();
      throw error;
    }
  }

  async release(ref: ThreadRef, reason: TeardownReason): Promise<void> {
    const { log, metrics } = this.deps;
    const key = threadKey(ref);
    const thread = this.threads.get(key);
    if (thread) thread.released = true;
    try {
      await thread?.openLease?.abandon();
      const found = await this.claimsOf(ref);
      const canPreserve = reason === 'quiet' || reason === 'suspended';
      if (canPreserve && found.length === 1) {
        const claim = found[0] as Claim;
        const sandbox = await this.boundSandbox(claim);
        const profile = thread?.profile ?? this.claimProfile(claim);
        if (sandbox && profile?.mode === 'interactive') {
          const outcome = await this.preserveClaim(
            key,
            ref,
            claim,
            sandbox,
            reason,
          );
          if (outcome !== 'drop') {
            this.slots.release(key);
            this.standing.delete(key);
            if (thread) thread.holding = null;
            this.threads.delete(key);
            metrics?.teardown(reason);
            return;
          }
        }
      }
      for (const claim of found) await this.unclaim(claimRef(claim));
      const held = found.length > 0 || Boolean(thread?.holding);
      this.slots.release(key);
      this.standing.delete(key);
      this.threads.delete(key);
      if (!held) return;
      thread?.tell((hooks) => hooks.onSandboxGone(reason));
      metrics?.teardown(reason);
    } catch (error) {
      if (thread) thread.released = false;
      log.warn("could not release the thread's worker", {
        thread: key,
        reason,
        error: plain(error),
      });
    }
  }

  private async checkpoint(
    key: string,
    label: string,
    snap?: SnapshotRecord,
    reason?: string,
  ): Promise<void> {
    if (!key.startsWith('web:') || !this.deps.checkpoint) return;
    const details = [
      reason,
      snap &&
        `Snapshot ${snap.id} · ${snap.sizeBytes.toLocaleString('en-US')} bytes`,
    ].filter(Boolean);
    try {
      await this.deps.checkpoint(key, [label, ...details].join('\n'));
    } catch (error) {
      this.deps.log.warn('could not record sandbox checkpoint', {
        key,
        error: plain(error),
      });
    }
  }

  async suspend(ref: ThreadRef): Promise<'suspended' | 'snapshotted' | 'none'> {
    const key = threadKey(ref);
    if (this.isThreadBusy(key)) {
      throw new SnapshotError(409, 'cannot suspend while a turn is running');
    }
    const thread = this.threads.get(key);
    const found = await this.claimsOf(ref);
    if (found.length === 0) {
      this.slots.release(key);
      this.standing.delete(key);
      if (thread) thread.holding = null;
      return 'none';
    }
    const claim = found[0] as Claim;
    const sandbox = await this.boundSandbox(claim);
    if (sandbox && operatingModeOf(sandbox) === 'Suspended') {
      return 'suspended';
    }
    const profile = thread?.profile ?? this.claimProfile(claim);
    let outcome: 'suspended' | 'snapshotted' | 'drop' = 'drop';
    if (sandbox && profile?.mode === 'interactive') {
      outcome = await this.preserveClaim(key, ref, claim, sandbox, 'suspended');
    }
    if (outcome === 'drop') {
      for (const item of found) await this.unclaim(claimRef(item));
      this.slots.release(key);
      this.standing.delete(key);
      if (thread) thread.holding = null;
      thread?.tell((hooks) => hooks.onSandboxGone('suspended'));
      this.deps.metrics?.teardown('suspended');
      await this.checkpoint(key, '💤 Sandbox released');
      return 'none';
    }
    this.slots.release(key);
    this.standing.delete(key);
    if (thread) thread.holding = null;
    this.deps.metrics?.teardown('suspended');
    return outcome;
  }

  async captureSnapshot(
    ref: ThreadRef,
    opts?: {
      readonly label?: string | null;
      readonly trigger?: SnapshotTrigger;
      readonly kind?: SnapshotKind;
    },
  ): Promise<SnapshotRecord> {
    if (!this.deps.snapshots || !this.deps.objects) {
      throw new SnapshotError(503, 'snapshot object storage is not configured');
    }
    const key = threadKey(ref);
    if (this.isThreadBusy(key)) {
      throw new SnapshotError(409, 'cannot snapshot while a turn is running');
    }
    const found = await this.claimsOf(ref);
    const claim = found[0];
    const sandbox = claim ? await this.boundSandbox(claim) : null;
    if (!claim || !sandbox) {
      throw new SnapshotError(
        404,
        'this thread has no active or suspended sandbox to snapshot',
      );
    }
    if (unboundTeamClaim(claim)) {
      throw new SnapshotError(
        409,
        'Cannot snapshot an unbound Team workspace.',
      );
    }
    const wasSuspended = operatingModeOf(sandbox) === 'Suspended';
    const refClaim = claimRef(claim);
    let activeSandbox = sandbox;
    if (wasSuspended) {
      await this.patchSandboxOperatingMode(sandbox.metadata.name, 'Running');
      activeSandbox = await this.waitSandboxReady(
        refClaim,
        sandbox.metadata.name,
      );
    }
    try {
      const pod = await resolvePod(
        this.deps.kube,
        this.namespace,
        activeSandbox,
      );
      const saved = await this.captureAndStoreSnapshot({
        key,
        claim,
        pod,
        kind: opts?.kind ?? 'checkpoint',
        trigger: opts?.trigger ?? 'manual',
        label: opts?.label?.trim() || null,
      });
      await this.checkpoint(key, '💾 Snapshot created', saved);
      return saved;
    } finally {
      if (wasSuspended) {
        await this.patchSandboxOperatingMode(
          sandbox.metadata.name,
          'Suspended',
        ).catch((error: unknown) => {
          this.deps.log.warn('could not re-suspend sandbox after snapshot', {
            thread: key,
            sandbox: sandbox.metadata.name,
            error: plain(error),
          });
        });
      }
    }
  }

  async restoreSnapshot(
    ref: ThreadRef,
    snapshotId: string,
  ): Promise<SnapshotRecord> {
    const { snapshots, objects } = this.deps;
    if (!snapshots || !objects) {
      throw new SnapshotError(503, 'snapshot storage is not configured');
    }
    const key = threadKey(ref);
    if (this.isThreadBusy(key)) {
      throw new SnapshotError(409, 'cannot restore while a turn is running');
    }
    const snap = await snapshots.get(snapshotId);
    if (!snap || snap.threadKey !== key) {
      throw new SnapshotError(404, 'no such snapshot');
    }
    const profileId =
      (await this.deps.threadStore?.get(key))?.profile ??
      this.threads.get(key)?.profile.id;
    if (!profileId) throw new SnapshotError(404, 'no such thread');
    if (!this.matchesCurrentTeam(snap, profileId)) {
      throw new SnapshotError(409, TEAM_SNAPSHOT_MISMATCH);
    }
    if (!(await objects.exists(snap.s3Key))) {
      throw new SnapshotError(
        404,
        'snapshot archive is missing from object storage',
      );
    }
    const found = await this.claimsOf(ref);
    if (!this.matchesCurrentTeam(snap, profileId)) {
      throw new SnapshotError(409, TEAM_SNAPSHOT_MISMATCH);
    }
    for (const claim of found) await this.unclaim(claimRef(claim));
    this.slots.release(key);
    this.standing.delete(key);
    const thread = this.threads.get(key);
    if (thread) thread.holding = null;
    await this.deps.threadStore?.patch(key, {
      sandbox: null,
      sandboxState: 'snapshotted',
      activeSnapshotId: snap.id,
      workspaceReset: null,
    });
    if (thread)
      thread.tell((hooks) => hooks.onSandboxSuspended?.(null, snap.id));
    else if (ref.channel === 'web')
      this.deps.onDetachedSnapshot?.(key, snap.id);
    await this.checkpoint(key, '💾 Snapshot selected', snap);
    return snap;
  }

  async deleteSnapshot(ref: ThreadRef, snapshotId: string): Promise<boolean> {
    const { snapshots, objects, threadStore } = this.deps;
    if (!snapshots || !objects) {
      throw new SnapshotError(503, 'snapshot storage is not configured');
    }
    const key = threadKey(ref);
    const snap = await snapshots.get(snapshotId);
    if (!snap || snap.threadKey !== key) return false;
    await snapshots.delete(snapshotId);
    await objects.delete(snap.s3Key).catch((error: unknown) =>
      this.deps.log.warn('could not delete snapshot archive from S3', {
        id: snapshotId,
        key: snap.s3Key,
        error: plain(error),
      }),
    );
    this.deps.metrics?.snapshotOp?.('delete', 'ok', snap.sizeBytes);
    const row = await threadStore?.get(key).catch(() => undefined);
    if (row && row.activeSnapshotId === snapshotId) {
      const next = await snapshots.latestForThread(key);
      await threadStore?.patch(key, {
        activeSnapshotId: next?.id ?? null,
        ...(row.sandbox ? {} : { sandboxState: next ? 'snapshotted' : 'none' }),
      });
      const thread = this.threads.get(key);
      if (thread)
        thread.tell((hooks) =>
          hooks.onSandboxSuspended?.(row.sandbox, next?.id ?? null),
        );
      else if (!row.sandbox && ref.channel === 'web')
        this.deps.onDetachedSnapshot?.(key, next?.id ?? null);
    }
    await this.checkpoint(key, '💾 Snapshot deleted', snap);
    return true;
  }

  async deleteThreadSnapshots(key: string): Promise<void> {
    const { snapshots, objects, log } = this.deps;
    if (!snapshots || !objects) return;
    const deleted = await snapshots.deleteForThread(key);
    await Promise.allSettled(
      deleted.map(async (item) => {
        try {
          await objects.delete(item.s3Key);
        } catch (error) {
          log.warn('could not delete thread snapshot object from S3', {
            thread: key,
            id: item.id,
            key: item.s3Key,
            error: plain(error),
          });
        }
      }),
    );
  }

  async archiveIdleSuspended(): Promise<void> {
    const { snapshots, objects, log } = this.deps;
    if (!snapshots || !objects) return;
    const cfg = this.snapshotConfig();
    const maxMs = cfg.maxSuspendMinutes * 60_000;
    const now = this.clock.now();
    let listed: Claim[];
    try {
      listed = await this.claims(5_000);
    } catch {
      return;
    }
    for (const claim of listed) {
      const labels = claim.metadata.labels ?? {};
      const ref = threadOf(labels);
      if (
        !ref ||
        labels[EXECUTOR_LABEL] !== EXECUTOR ||
        unboundTeamClaim(claim)
      )
        continue;
      const key = threadKey(ref);
      if (this.isThreadBusy(key)) continue;
      const sandbox = await this.boundSandbox(claim).catch(() => null);
      if (!sandbox || operatingModeOf(sandbox) !== 'Suspended') continue;
      const stamped = Number(
        claim.metadata.annotations?.[SUSPENDED_AT_ANNOTATION] ?? 0,
      );
      if (!Number.isFinite(stamped) || stamped <= 0) continue;
      if (now - stamped < maxMs) continue;
      const refClaim = claimRef(claim);
      try {
        await this.patchSandboxOperatingMode(sandbox.metadata.name, 'Running');
        const ready = await this.waitSandboxReady(
          refClaim,
          sandbox.metadata.name,
        );
        const pod = await resolvePod(this.deps.kube, this.namespace, ready);
        const snap = await this.captureAndStoreSnapshot({
          key,
          claim,
          pod,
          kind: 'cold',
          trigger: 'suspend-expired',
          label: null,
        });
        await this.unclaim(refClaim, false);
        this.slots.release(key);
        this.standing.delete(key);
        const thread = this.threads.get(key);
        if (thread) thread.holding = null;
        await this.deps.threadStore?.patch(key, {
          sandbox: null,
          sandboxState: 'snapshotted',
          activeSnapshotId: snap.id,
          workspaceReset: null,
        });
        if (ref.channel === 'web')
          await this.deps.threadStore?.archiveIdleWeb(now, key);
        if (thread)
          thread.tell((hooks) => hooks.onSandboxSuspended?.(null, snap.id));
        else if (ref.channel === 'web')
          this.deps.onDetachedSnapshot?.(key, snap.id);
        await this.checkpoint(
          key,
          '💾 Sandbox archived',
          snap,
          `Suspended for ${Math.floor((now - stamped) / 60000)} min`,
        );
        log.info('archived deep-idle suspended sandbox to S3', {
          thread: key,
          sandbox: claim.metadata.name,
          snapshotId: snap.id,
        });
      } catch (error) {
        log.warn('could not archive expired suspended sandbox', {
          thread: key,
          sandbox: claim.metadata.name,
          error: plain(error),
        });
      }
    }
  }

  async sweepSnapshots(): Promise<void> {
    const { snapshots, objects, threadStore, log } = this.deps;
    if (!snapshots || !objects) return;
    const cfg = this.snapshotConfig();
    const expired = await snapshots.expiredBefore(
      this.clock.now(),
      ARCHIVE_SWEEP_BATCH,
    );
    const pinned = async (item: SnapshotRecord) =>
      (await threadStore?.get(item.threadKey))?.activeSnapshotId === item.id;
    const affectedThreads = new Set<string>();
    for (const item of expired) {
      if (await pinned(item)) continue;
      await snapshots.delete(item.id);
      await objects.delete(item.s3Key).catch(() => {});
      await this.checkpoint(item.threadKey, '💾 Snapshot expired', item);
      affectedThreads.add(item.threadKey);
      this.deps.metrics?.snapshotOp?.('delete', 'ok', item.sizeBytes);
    }
    const keys = await snapshots.listThreadKeys();
    for (const key of keys) {
      const excess = await snapshots.excessForThread(
        key,
        cfg.maxSnapshotsPerThread,
      );
      for (const item of excess) {
        if (await pinned(item)) continue;
        await snapshots.delete(item.id);
        await objects.delete(item.s3Key).catch(() => {});
        await this.checkpoint(
          item.threadKey,
          '💾 Snapshot deleted',
          item,
          'Retention limit',
        );
        affectedThreads.add(item.threadKey);
        this.deps.metrics?.snapshotOp?.('delete', 'ok', item.sizeBytes);
      }
    }
    if (threadStore) {
      for (const key of affectedThreads) {
        const row = await threadStore.get(key).catch(() => undefined);
        if (!row?.activeSnapshotId) continue;
        const stillThere = await snapshots.get(row.activeSnapshotId);
        if (stillThere) continue;
        const fallback = await snapshots.latestForThread(key);
        await threadStore.patch(key, {
          activeSnapshotId: fallback?.id ?? null,
          ...(row.sandbox
            ? {}
            : { sandboxState: fallback ? 'snapshotted' : 'none' }),
        });
      }
    }
    if (expired.length > 0) {
      log.info('swept expired crew snapshots', { count: expired.length });
    }
  }

  async ensureSpares(): Promise<void> {
    if (this.warming) {
      this.again = true;
      return this.warming;
    }
    this.warming = this.passes();
    return this.warming;
  }

  claimKeys(): ReadonlySet<string> {
    return this.liveClaimKeys;
  }

  hasStanding(key: string): boolean {
    return (
      this.standing.has(key) ||
      this.threads.has(key) ||
      this.liveClaimKeys.has(key)
    );
  }

  async reconcile(extraLiveKeys?: ReadonlySet<string>): Promise<void> {
    if (!this.deps.threadStore) return;
    await this.reconcileThreads(extraLiveKeys);
  }

  async start(): Promise<readonly ThreadRef[]> {
    const { log } = this.deps;
    this.liveClaimKeys.clear();
    let listed: Claim[];
    try {
      listed = await this.within(START_BUDGET_MS, this.claims());
    } catch (error) {
      log.warn('could not count the standing claims at boot', {
        error: plain(error),
      });
      return [];
    }
    const interrupted: ThreadRef[] = [];
    for (const claim of listed) {
      const labels = claim.metadata.labels ?? {};
      if (labels[SUBAGENT_LABEL]) {
        void this.unclaim(claimRef(claim), false).catch((error: unknown) =>
          log.warn('could not drop an orphaned subagent claim', {
            claim: claim.metadata.name,
            error: plain(error),
          }),
        );
        continue;
      }
      const thread = threadOf(labels);
      if (!thread) continue;
      if (labels[EXECUTOR_LABEL] !== EXECUTOR) {
        if (claim.metadata.annotations?.[TURN_ANNOTATION]) {
          interrupted.push(thread);
        }
        void this.unclaim(claimRef(claim)).catch((error: unknown) =>
          log.warn('could not drop a claim an earlier crew left', {
            claim: claim.metadata.name,
            error: plain(error),
          }),
        );
        this.deps.metrics?.teardown('inherited');
        continue;
      }
      const key = threadKey(thread);
      this.liveClaimKeys.add(key);
      const sandbox = await this.boundSandbox(claim).catch(() => null);
      if (sandbox && operatingModeOf(sandbox) === 'Suspended') {
        continue;
      }
      this.standing.set(key, {
        ref: thread,
        name: claim.metadata.name,
        profile: labels[PROFILE_LABEL] ?? DEFAULT_PROFILE,
      });
      this.slots.register(key, claimLane(labels, this.deps.profiles));
    }
    if (this.deps.reconcileThreads !== false && this.deps.threadStore) {
      await this.reconcileThreads();
    }
    return interrupted;
  }

  async shutdown(): Promise<void> {
    const leases = [...this.threads.values()].flatMap((thread) =>
      thread.openLease ? [thread.openLease] : [],
    );
    await Promise.all([
      ...leases.map((lease) => lease.abandon()),
      ...[...this.ephemerals].map((item) => item.close()),
    ]);
  }

  capacityChanged(): void {
    this.slots.recheck();
  }

  async inventory(): Promise<SandboxInventoryItem[]> {
    const [claims, all] = await Promise.all([
      this.claims(5_000),
      this.sandboxes(5_000),
    ]);
    const sandboxes = new Map<string, Sandbox>();
    for (const sandbox of all) {
      sandboxes.set(sandbox.metadata.name, sandbox);
    }
    const bound = claims.flatMap((claim) => {
      const labels = claim.metadata.labels ?? {};
      const thread = threadOf(labels);
      if (!thread) return [];
      const worker = sandboxes.get(claim.status?.sandbox?.name ?? '');
      const sandbox = worker && ownsWorker(claim, worker) ? worker : null;
      return {
        name: claim.metadata.name,
        threadId: thread.channel === 'web' ? thread.thread : threadKey(thread),
        profile: labels[PROFILE_LABEL] ?? DEFAULT_PROFILE,
        runtime: sandbox ? runtimeOf(sandbox) : RUNC,
        ready: Boolean(sandbox && isReady(sandbox) && claimReady(claim)),
        ...(this.deps.clusterName ? { cluster: this.deps.clusterName } : {}),
        operatingMode: sandbox ? operatingModeOf(sandbox) : 'Running',
        storage:
          sandbox && hasPersistentVolumes(sandbox)
            ? ('pvc' as const)
            : ('emptyDir' as const),
      };
    });
    const warm = all
      .filter((sandbox) => this.memberProfile(sandbox))
      .map((sandbox) => ({
        name: sandbox.metadata.name,
        threadId: null,
        profile: this.memberProfile(sandbox) ?? DEFAULT_PROFILE,
        runtime: runtimeOf(sandbox),
        ready: isReady(sandbox),
        ...(this.deps.clusterName ? { cluster: this.deps.clusterName } : {}),
        operatingMode: operatingModeOf(sandbox),
        storage: hasPersistentVolumes(sandbox)
          ? ('pvc' as const)
          : ('emptyDir' as const),
      }));
    return [...bound, ...warm];
  }

  private async passes(): Promise<void> {
    try {
      do {
        this.again = false;
        await this.sweep();
      } while (this.again);
    } finally {
      this.warming = null;
    }
  }

  private async sweep(): Promise<void> {
    const { log, config } = this.deps;
    const image = await this.deps.image();
    const shape = this.shape();
    for (const profile of this.deps.profiles?.values() ?? []) {
      if (profile.workspace && !profile.sandbox.spares) continue;
      try {
        await this.syncTemplate(profile, image, shape);
        await this.syncPool(profile);
      } catch (error) {
        log.warn('could not sync a worker pool', {
          profile: profile.id,
          error: plain(error),
        });
      }
    }
    const wanted = config.spares;
    const ready = (await this.sandboxes()).filter(
      (sandbox) =>
        isReady(sandbox) &&
        this.memberProfile(sandbox) ===
          (this.deps.defaultProfile?.() ?? DEFAULT_PROFILE),
    ).length;
    this.deps.metrics?.spares(Math.min(ready, wanted), wanted);
  }

  private async syncTemplate(
    profile: Profile,
    image: string,
    shape: SandboxShape,
  ): Promise<void> {
    const canonical =
      this.deps.profiles?.get(authorizationId(profile)) ?? profile;
    const name = this.templateName(canonical);
    const desired = workerTemplate({
      name,
      namespace: this.namespace,
      labels: workerLabels(this.deps.guildId, canonical),
      config: this.deps.config,
      image,
      profile: canonical,
      shape,
    });
    await this.apply('sandboxtemplates', name, desired);
  }

  private async syncPool(profile: Profile): Promise<void> {
    const canonical =
      this.deps.profiles?.get(authorizationId(profile)) ?? profile;
    const name = this.poolName(canonical);
    const replicas = canonical.sandbox.spares ? this.deps.config.spares : 0;
    const desired = {
      apiVersion: EXTENSIONS_API,
      kind: 'SandboxWarmPool',
      metadata: {
        name,
        namespace: this.namespace,
        labels: workerLabels(this.deps.guildId, canonical),
      },
      spec: {
        replicas,
        sandboxTemplateRef: { name: this.templateName(canonical) },
        updateStrategy: { type: 'Recreate' },
      },
    };
    await this.apply('sandboxwarmpools', name, desired);
  }

  private async apply(
    kind: string,
    name: string,
    body: unknown,
  ): Promise<void> {
    const response = await this.deps.kube.request(
      this.extensionPath(kind, name),
      {
        method: 'PATCH',
        contentType: 'application/apply-patch+yaml',
        query: { fieldManager: 'crew-worker-pools' },
        body,
      },
    );
    if (!ok(response)) throw await kubeError(response);
    await drain(response);
  }

  private async acquire(
    ref: ThreadRef,
    profile: Profile,
    onStep: OnMintStep,
  ): Promise<SandboxHandle> {
    const key = threadKey(ref);
    const name = sandboxNameFor(ref, profile);
    const existing = await this.claimOf(name, ref, profile);
    if (existing) {
      const woken = await this.wakeClaimIfSuspended(existing, onStep);
      if (woken) return woken;
      onStep('reusing');
      return this.reuse(existing, onStep);
    }
    const pending = await this.pendingSnapshotFor(key, profile);
    const binding = this.teamBinding(profile);
    onStep('creating');
    await this.syncTemplate(profile, await this.deps.image(), this.shape());
    await this.syncPool(profile);
    const response = await this.deps.kube.request(
      this.extensionPath('sandboxclaims'),
      {
        method: 'POST',
        body: {
          apiVersion: EXTENSIONS_API,
          kind: 'SandboxClaim',
          metadata: {
            name,
            namespace: this.namespace,
            labels: sandboxLabels(ref, this.deps.guildId, profile),
            ...(binding && {
              annotations: { [TEAM_BINDING_ANNOTATION]: binding },
            }),
          },
          spec: {
            warmPoolRef: { name: this.poolName(profile) },
            lifecycle: {
              shutdownTime: this.shutdownTime(),
              shutdownPolicy: 'Delete',
            },
          },
        },
      },
    );
    if (response.status === 409) {
      await drain(response);
      const concurrent = await this.claimOf(name, ref, profile);
      if (!concurrent) {
        throw new Error(`claim ${name} changed while acquiring a worker`);
      }
      const woken = await this.wakeClaimIfSuspended(concurrent, onStep);
      if (woken) return woken;
      onStep('reusing');
      return this.reuse(concurrent, onStep);
    }
    if (!ok(response)) throw await kubeError(response);
    const created = (await response.json()) as Claim;
    const claim = claimRef(created);
    onStep('booting');
    let sandbox: Sandbox;
    try {
      sandbox = await this.waitBound(claim);
    } catch (error) {
      await this.unclaim(claim).catch((failure: unknown) =>
        this.deps.log.warn('could not drop a claim that never came up', {
          claim: name,
          error: plain(failure),
        }),
      );
      throw error;
    }
    const isWarm = sandbox.metadata.labels?.[LAUNCH_TYPE_LABEL] === WARM;
    if (pending) {
      await this.restorePendingSnapshot(key, created, sandbox, pending, onStep);
      return this.handle(claim, sandbox, isWarm ? 'spare' : 'fresh');
    }
    if (!isWarm) {
      return this.handle(claim, sandbox, 'fresh');
    }
    await this.prepareWarm(claim, sandbox, onStep);
    return this.handle(claim, sandbox, 'spare');
  }

  private async reuse(
    claim: Claim,
    onStep: OnMintStep,
  ): Promise<SandboxHandle> {
    const woken = await this.wakeClaimIfSuspended(claim, onStep);
    if (woken) return woken;
    const ref = claimRef(claim);
    const sandbox = await this.waitBound(ref);
    if (this.needsRefresh(claim, sandbox))
      await this.prepareWarm(ref, sandbox, onStep);
    await this.slide(ref);
    return this.handle(ref, sandbox, 'reused');
  }

  private needsRefresh(claim: Claim, sandbox: Sandbox): boolean {
    return (
      sandbox.metadata.labels?.[LAUNCH_TYPE_LABEL] === WARM &&
      claim.metadata.annotations?.[REFRESHED_ANNOTATION] !==
        sandbox.metadata.uid
    );
  }

  private async prepareWarm(
    claim: ClaimRef,
    sandbox: Sandbox,
    onStep: OnMintStep,
  ): Promise<void> {
    onStep('refreshing');
    try {
      await this.refresh(sandbox);
      await this.patchClaim(claim, {
        metadata: {
          annotations: { [REFRESHED_ANNOTATION]: sandbox.metadata.uid },
        },
      });
    } catch (error) {
      await this.unclaim(claim).catch(() => {});
      throw new Error(
        `could not bring a warm worker up to date: ${plain(error)}`,
      );
    }
  }

  private async claimOf(
    name: string,
    ref: ThreadRef,
    profile: Profile,
  ): Promise<Claim | null> {
    const claim = await this.getOrNull<Claim>(
      this.extensionPath('sandboxclaims', name),
    );
    if (!claim || claim.metadata.deletionTimestamp) {
      if (claim) await this.waitClaimGone(claimRef(claim));
      return null;
    }
    const labels = claim.metadata.labels ?? {};
    if (labels[GUILD_LABEL] !== this.deps.guildId || !belongsTo(labels, ref)) {
      throw new Error(`claim ${name} belongs to another thread or guild`);
    }
    const fits =
      labels[EXECUTOR_LABEL] === EXECUTOR &&
      (labels[PROFILE_LABEL] ?? DEFAULT_PROFILE) === profile.id &&
      claimLane(labels, this.deps.profiles) === laneOf(profile) &&
      labels[WORKSPACE_LABEL] === profile.workspace?.key &&
      claim.metadata.annotations?.[TEAM_BINDING_ANNOTATION] ===
        this.teamBinding(profile) &&
      (!(profile.personalChat || profile.team) ||
        (labels[MINTED_BY_LABEL] ===
          (profile.sandbox.network === READER_NETWORK
            ? MINTED_BY_READER
            : MINTED_BY) &&
          (claim.spec.warmPoolRef as { name?: string } | undefined)?.name ===
            this.poolName(profile)));
    if (fits) return claim;
    this.deps.log.warn(
      'dropped a claim made for another executor, agent or workspace',
      {
        claim: name,
        profile: profile.id,
        labelled: labels[PROFILE_LABEL],
      },
    );
    await this.unclaim(claimRef(claim));
    return null;
  }

  private async handle(
    claim: ClaimRef,
    sandbox: Sandbox,
    source: SandboxSource,
  ): Promise<SandboxHandle> {
    const pod = await runningPod(this.deps.kube, this.namespace, sandbox);
    if (!pod?.metadata.uid) {
      throw new Error(
        `worker ${sandbox.metadata.name} of claim ${claim.name} has no running pod`,
      );
    }
    return {
      claim,
      sandbox: claim.name,
      pod: pod.metadata.name,
      podUid: pod.metadata.uid,
      source,
      shape: shapeOf(sandbox),
    };
  }

  private async findReady(
    ref: ThreadRef,
    profile: Profile,
  ): Promise<SandboxHandle | null> {
    const name = sandboxNameFor(ref, profile);
    const claim = await this.claimOf(name, ref, profile);
    if (!claim || !claimReady(claim)) return null;
    const sandbox = await this.boundSandbox(claim);
    if (!sandbox || !isReady(sandbox) || this.needsRefresh(claim, sandbox))
      return null;
    return this.handle(claimRef(claim), sandbox, 'reused');
  }

  private link(handle: SandboxHandle): ExecutorLink {
    return new ExecutorLink({
      kube: this.deps.kube,
      namespace: this.namespace,
      log: this.deps.log,
      clock: this.clock,
      metrics: this.deps.metrics,
      cwd: this.layout.workspace,
      expectHome: this.layout.expectHome,
      epochs: this.layout.epochs,
      locate: () => this.locate(handle),
    });
  }

  private async locate(handle: SandboxHandle): Promise<ExecutorTarget> {
    const name = handle.sandbox;
    const claim = await this.getOrNull<Claim>(
      this.extensionPath('sandboxclaims', name),
    );
    if (!claim || claim.metadata.uid !== handle.claim.uid)
      throw new SandboxGone(`claim ${name} was deleted or replaced`);
    if (claim.metadata.deletionTimestamp) {
      throw new SandboxGone(`claim ${name} is being deleted`);
    }
    const sandbox = await this.boundSandbox(claim);
    if (!sandbox) throw new SandboxGone(`claim ${name} lost its worker`);
    if (!isReady(sandbox)) {
      throw new SandboxGone(
        `the worker of claim ${name} stopped being ready: ${whyNotReady(sandbox)}`,
      );
    }
    const pod = await runningPod(this.deps.kube, this.namespace, sandbox);
    if (
      !pod ||
      pod.metadata.name !== handle.pod ||
      pod.metadata.uid !== handle.podUid
    ) {
      throw new SandboxGone(`claim ${name} lost its pod ${handle.pod}`);
    }
    return { sandbox: name, pod: handle.pod };
  }

  private async lose(claim: ClaimRef): Promise<void> {
    try {
      await this.unclaim(claim, false);
    } catch (error) {
      this.deps.log.warn('could not drop a lost claim', {
        claim: claim.name,
        error: plain(error),
      });
    }
  }

  private async discardOne(claim: ClaimRef): Promise<void> {
    await this.unclaim(claim, false).catch((error: unknown) =>
      this.deps.log.warn('could not drop a claim nobody wants', {
        claim: claim.name,
        error: plain(error),
      }),
    );
  }

  private async evict(key: string, wanted: () => boolean): Promise<boolean> {
    const { log, metrics } = this.deps;
    const inUse = () => this.isThreadBusy(key);
    const ref = this.threads.get(key)?.ref ?? this.standing.get(key)?.ref;
    if (!ref) return true;
    if (inUse() || !wanted()) return false;
    const found = await this.claimsOf(ref);
    if (inUse() || !wanted()) return false;
    const thread = this.threads.get(key);
    if (found.length === 1) {
      const claim = found[0] as Claim;
      const sandbox = await this.boundSandbox(claim);
      const profile = thread?.profile ?? this.claimProfile(claim);
      if (sandbox && profile?.mode === 'interactive') {
        const outcome = await this.preserveClaim(
          key,
          ref,
          claim,
          sandbox,
          'preempted',
        );
        if (outcome !== 'drop') {
          this.standing.delete(key);
          if (thread) thread.holding = null;
          log.info('preempted an idle worker while preserving workspace', {
            thread: key,
            sandbox: claim.metadata.name,
            outcome,
          });
          metrics?.teardown('preempted');
          return true;
        }
      }
    }
    for (const claim of found) {
      const name = claim.metadata.name;
      await this.unclaim(claimRef(claim), false);
      thread?.gone(name);
    }
    this.standing.delete(key);
    if (thread) thread.holding = null;
    if (found.length === 0) return true;
    log.info('preempted an idle worker for a waiting thread', {
      thread: key,
      claims: found.map((c) => c.metadata.name),
    });
    thread?.tell((hooks) => hooks.onSandboxGone('preempted'));
    await this.checkpoint(
      key,
      '💤 Sandbox released',
      undefined,
      'Worker needed by another thread',
    );
    metrics?.teardown('preempted');
    return true;
  }

  private async claims(timeoutMs?: number): Promise<Claim[]> {
    const list = await this.deps.kube.json<KubeList<Claim>>(
      this.extensionPath('sandboxclaims'),
      { query: { labelSelector: this.selector() }, timeoutMs },
    );
    return list.items.filter((c) => !c.metadata.deletionTimestamp);
  }

  private async claimsOf(thread: ThreadRef): Promise<Claim[]> {
    const list = await this.deps.kube.json<KubeList<Claim>>(
      this.extensionPath('sandboxclaims'),
      {
        query: {
          labelSelector: `${this.selector()},${THREAD_LABEL}=${thread.thread}`,
        },
      },
    );
    return list.items.filter((claim) =>
      belongsTo(claim.metadata.labels ?? {}, thread),
    );
  }

  private async sandboxes(timeoutMs?: number): Promise<Sandbox[]> {
    const list = await this.deps.kube.json<KubeList<Sandbox>>(
      this.sandboxPath(),
      { timeoutMs },
    );
    return list.items.filter((s) => !s.metadata.deletionTimestamp);
  }

  private claimProfile(claim: Claim): Profile | undefined {
    const labels = claim.metadata.labels ?? {};
    const profile = this.deps.profiles?.get(
      labels[PROFILE_LABEL] ?? this.deps.defaultProfile?.() ?? DEFAULT_PROFILE,
    );
    return profile && labels[LANE_LABEL] === 'automation'
      ? { ...profile, mode: 'job' }
      : profile;
  }

  private memberProfile(sandbox: Sandbox): string | undefined {
    const pool = sandbox.metadata.ownerReferences?.find(
      (owner) => owner.kind === 'SandboxWarmPool',
    );
    if (!pool) return undefined;
    return [...(this.deps.profiles?.values() ?? [])].find(
      (profile) => this.poolName(profile) === pool.name,
    )?.id;
  }

  private async boundSandbox(claim: Claim): Promise<Sandbox | null> {
    const bound = claim.status?.sandbox?.name;
    if (!bound) return null;
    const worker = await this.getOrNull<Sandbox>(this.sandboxPath(bound));
    return worker &&
      ownsWorker(claim, worker) &&
      !worker.metadata.deletionTimestamp
      ? worker
      : null;
  }

  private async waitBound(ref: ClaimRef): Promise<Sandbox> {
    const { name } = ref;
    const deadline =
      Date.now() + (this.deps.readyTimeoutMs ?? READY_TIMEOUT_MS);
    const path = this.extensionPath('sandboxclaims');
    const query = { fieldSelector: `metadata.name=${name}` };
    let why = 'nothing reported';
    for (;;) {
      const list = await this.deps.kube.json<KubeList<Claim>>(path, { query });
      const claim = list.items[0];
      if (
        !claim ||
        claim.metadata.uid !== ref.uid ||
        claim.metadata.deletionTimestamp
      )
        throw new Error(
          `claim ${name} was deleted or replaced before it was ready`,
        );
      if (claimReady(claim)) {
        const sandbox = await this.boundSandbox(claim);
        if (sandbox && isReady(sandbox)) return sandbox;
      }
      why = whyClaimNotReady(claim);
      const left = deadline - Date.now();
      if (left <= 0) break;
      const events = this.deps.kube.watch<Claim>(
        path,
        { ...query, resourceVersion: list.metadata.resourceVersion ?? '' },
        Math.min(WATCH_SECONDS, Math.ceil(left / 1000)),
      );
      let saw = false;
      for await (const event of events) {
        saw = true;
        if (event.type === 'DELETED') {
          throw new Error(`claim ${name} was deleted before it was ready`);
        }
        if (claimReady(event.object)) break;
        why = whyClaimNotReady(event.object);
      }
      if (!saw) await idle(deadline);
    }
    throw new Error(`claim ${name} was not ready in time: ${why}`);
  }

  private async refresh(sandbox: Sandbox): Promise<void> {
    const { kube, config, log } = this.deps;
    const name = sandbox.metadata.name;
    const pod = await resolvePod(kube, this.namespace, sandbox);
    let said = '';
    const stream = await kube.exec({
      namespace: this.namespace,
      pod,
      container: HARNESS_CONTAINER,
      command: ['/bin/sh', '-c', refreshScript(), 'crew', config.checkoutRef],
      onStderr: (text) => {
        said = redactStderr(`${said}${text}`);
      },
      timeoutMs: REFRESH_TIMEOUT_MS,
    });
    void stream.stdout.cancel().catch(() => {});
    const timer = setTimeout(() => stream.close(), REFRESH_TIMEOUT_MS);
    let close: ExecClose;
    try {
      close = await stream.closed;
    } finally {
      clearTimeout(timer);
    }
    if (close.status?.status !== 'Success') {
      throw new Error(
        `git said ${said.trim() || close.status?.message || close.reason}`,
      );
    }
    log.info('refreshed a warm workspace', { sandbox: name, pod });
  }

  private async unclaim(claim: ClaimRef, wait = true): Promise<void> {
    const { kube } = this.deps;
    const response = await kube.request(
      this.extensionPath('sandboxclaims', claim.name),
      {
        method: 'DELETE',
        body: {
          apiVersion: 'v1',
          kind: 'DeleteOptions',
          propagationPolicy: 'Foreground',
          preconditions: { uid: claim.uid },
        },
      },
    );
    if (!ok(response, 404, 409)) throw await kubeError(response);
    await drain(response);
    if (wait) await this.waitClaimGone(claim);
  }

  private waitClaimGone(claim: ClaimRef): Promise<void> {
    return waitUntilGone(
      this.deps.kube,
      this.extensionPath('sandboxclaims'),
      claim.name,
      this.deps.goneTimeoutMs ?? GONE_TIMEOUT_MS,
      claim.uid,
    );
  }

  private async slide(claim: ClaimRef): Promise<void> {
    await this.patchClaim(claim, {
      spec: { lifecycle: { shutdownTime: this.shutdownTime() } },
    });
  }

  private async getOrNull<T>(path: string): Promise<T | null> {
    try {
      return await this.deps.kube.json<T>(path);
    } catch (error) {
      if (error instanceof KubeError && error.status === 404) return null;
      throw error;
    }
  }

  private async patchClaim(
    claim: ClaimRef,
    patch: {
      metadata?: Record<string, unknown>;
      spec?: Record<string, unknown>;
    },
  ): Promise<void> {
    const response = await this.deps.kube.request(
      this.extensionPath('sandboxclaims', claim.name),
      {
        method: 'PATCH',
        body: { ...patch, metadata: { ...patch.metadata, uid: claim.uid } },
        contentType: MERGE_PATCH,
      },
    );
    if (!ok(response)) throw await kubeError(response);
    await drain(response);
  }

  private within<T>(ms: number, work: Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const timer = this.clock.after(ms, () =>
        reject(new Error(`listing took over ${ms / 1000}s`)),
      );
      work.then(
        (value) => {
          this.clock.cancel(timer);
          resolve(value);
        },
        (error: unknown) => {
          this.clock.cancel(timer);
          reject(error);
        },
      );
    });
  }

  private sandboxPath(name?: string): string {
    const base = `${SANDBOXES}/namespaces/${this.namespace}/sandboxes`;
    return name ? `${base}/${name}` : base;
  }

  private extensionPath(kind: string, name?: string): string {
    const base = `${EXTENSIONS}/namespaces/${this.namespace}/${kind}`;
    return name ? `${base}/${name}` : base;
  }

  private selector(): string {
    return `${MINTED_BY_LABEL} in (${MINTED_BY},${MINTED_BY_READER}),${GUILD_LABEL}=${this.deps.guildId}`;
  }

  private templateName(profile: Profile): string {
    return `crew-${guildTag(this.deps.guildId)}-${authorizationId(profile)}`;
  }

  private poolName(profile: Profile): string {
    return this.templateName(profile);
  }

  private shape(): SandboxShape {
    return this.deps.shape?.() ?? DEFAULT_SHAPE;
  }

  private shutdownTime(): string {
    return new Date(
      this.clock.now() + (this.deps.ttlMs ?? TTL_MS),
    ).toISOString();
  }

  private suspendedShutdownTime(): string {
    const ms = (this.snapshotConfig().maxSuspendMinutes + 60) * 60_000;
    return new Date(
      this.clock.now() + Math.max(this.deps.ttlMs ?? TTL_MS, ms),
    ).toISOString();
  }

  private snapshotConfig(): SnapshotConfig {
    return this.deps.config.snapshots ?? DEFAULT_SNAPSHOT_CONFIG;
  }

  private isThreadBusy(key: string): boolean {
    const thread = this.threads.get(key);
    return Boolean(thread?.openLease || thread?.busy);
  }

  private async patchSandboxOperatingMode(
    sandboxName: string,
    operatingMode: 'Running' | 'Suspended',
  ): Promise<void> {
    const response = await this.deps.kube.request(
      this.sandboxPath(sandboxName),
      {
        method: 'PATCH',
        contentType: MERGE_PATCH,
        body: { spec: { operatingMode } },
      },
    );
    if (!ok(response)) throw await kubeError(response);
    await drain(response);
  }

  private async waitSandboxReady(
    claim: ClaimRef,
    sandboxName: string,
  ): Promise<Sandbox> {
    const deadline =
      Date.now() + (this.deps.readyTimeoutMs ?? READY_TIMEOUT_MS);
    const path = this.sandboxPath();
    const query = { fieldSelector: `metadata.name=${sandboxName}` };
    let why = 'nothing reported';
    for (;;) {
      const list = await this.deps.kube.json<KubeList<Sandbox>>(path, {
        query,
      });
      const sandbox = list.items[0];
      if (!sandbox || sandbox.metadata.deletionTimestamp) {
        throw new Error(
          `sandbox ${sandboxName} of claim ${claim.name} was deleted while resuming`,
        );
      }
      if (isReady(sandbox)) {
        const pod = await runningPod(this.deps.kube, this.namespace, sandbox);
        if (pod) return sandbox;
        why = 'pod is not Running yet';
      } else {
        why = whyNotReady(sandbox);
      }
      const left = deadline - Date.now();
      if (left <= 0) break;
      const events = this.deps.kube.watch<Sandbox>(
        path,
        { ...query, resourceVersion: list.metadata.resourceVersion ?? '' },
        Math.min(WATCH_SECONDS, Math.ceil(left / 1000)),
      );
      let saw = false;
      for await (const event of events) {
        saw = true;
        if (event.type === 'DELETED') {
          throw new Error(`sandbox ${sandboxName} was deleted while resuming`);
        }
        if (isReady(event.object)) break;
        why = whyNotReady(event.object);
      }
      if (!saw) await idle(deadline);
    }
    throw new Error(`sandbox ${sandboxName} did not resume in time: ${why}`);
  }

  private async wakeClaimIfSuspended(
    claim: Claim,
    onStep: OnMintStep,
  ): Promise<SandboxHandle | null> {
    const sandbox = await this.boundSandbox(claim);
    if (!sandbox || operatingModeOf(sandbox) !== 'Suspended') return null;
    onStep('resuming');
    const refClaim = claimRef(claim);
    await this.patchSandboxOperatingMode(sandbox.metadata.name, 'Running');
    await this.patchClaim(refClaim, {
      metadata: {
        annotations: {
          [SUSPENDED_AT_ANNOTATION]: null,
        } as unknown as Record<string, string>,
      },
      spec: { lifecycle: { shutdownTime: this.shutdownTime() } },
    });
    const ready = await this.waitSandboxReady(refClaim, sandbox.metadata.name);
    this.deps.metrics?.snapshotOp?.('resume', 'ok');
    const handle = await this.handle(refClaim, ready, 'reused');
    const ref = threadOf(claim.metadata.labels ?? {});
    if (ref) await this.checkpoint(threadKey(ref), '💤 Sandbox resumed');
    return handle;
  }

  private async preserveClaim(
    key: string,
    ref: ThreadRef,
    claim: Claim,
    sandbox: Sandbox,
    reason: TeardownReason,
  ): Promise<'suspended' | 'snapshotted' | 'drop'> {
    if (unboundTeamClaim(claim)) return 'drop';
    const cfg = this.snapshotConfig();
    const cause =
      reason === 'preempted'
        ? 'Worker needed by another thread'
        : 'Manual suspension';
    const thread = this.threads.get(key);
    const refClaim = claimRef(claim);
    if (hasPersistentVolumes(sandbox) && cfg.storageClass) {
      await this.patchSandboxOperatingMode(sandbox.metadata.name, 'Suspended');
      await this.patchClaim(refClaim, {
        metadata: {
          annotations: {
            [SUSPENDED_AT_ANNOTATION]: String(this.clock.now()),
          },
        },
        spec: { lifecycle: { shutdownTime: this.suspendedShutdownTime() } },
      });
      await this.deps.threadStore?.patch(key, {
        sandbox: claim.metadata.name,
        sandboxState: 'suspended',
        workspaceReset: null,
      });
      thread?.tell((hooks) =>
        hooks.onSandboxSuspended?.(claim.metadata.name, null),
      );
      this.deps.metrics?.snapshotOp?.('suspend', 'ok');
      if (reason !== 'quiet')
        await this.checkpoint(key, '💤 Sandbox suspended', undefined, cause);
      return 'suspended';
    }
    if (this.deps.snapshots && this.deps.objects) {
      const pod = await runningPod(this.deps.kube, this.namespace, sandbox);
      if (!pod) return 'drop';
      const trigger: SnapshotTrigger =
        reason === 'preempted'
          ? 'preempted'
          : reason === 'quiet'
            ? 'quiet'
            : 'no-pvc';
      const snap = await this.captureAndStoreSnapshot({
        key,
        claim,
        pod: pod.metadata.name,
        kind: 'cold',
        trigger,
        label: null,
      });
      await this.unclaim(refClaim, false);
      await this.deps.threadStore?.patch(key, {
        sandbox: null,
        sandboxState: 'snapshotted',
        activeSnapshotId: snap.id,
        workspaceReset: null,
      });
      if (thread)
        thread.tell((hooks) => hooks.onSandboxSuspended?.(null, snap.id));
      else if (ref.channel === 'web')
        this.deps.onDetachedSnapshot?.(key, snap.id);
      if (reason !== 'quiet')
        await this.checkpoint(key, '💾 Sandbox archived', snap, cause);
      return 'snapshotted';
    }
    return 'drop';
  }

  private teamBinding(profile: Profile): string | undefined {
    if (!profile.team) return undefined;
    const { checkoutRepo, checkoutRef } = this.deps.config;
    const boundary = JSON.stringify(
      {
        team: profile.id,
        authorization: authorizationId(profile),
        workspace: profile.workspace ?? { checkoutRepo, checkoutRef },
        network: profile.sandbox.network,
        pool: profile.sandbox.pool,
        mode: profile.mode,
        grants: profile.grants,
        tools: profile.tools,
        skills: profile.skills,
        privateMcp: profile.privateMcp,
        disabledSubagentRoles: profile.disabledSubagentRoles,
        delegationLimits: profile.delegationLimits,
        githubPolicy: profile.githubPolicy,
        githubPolicyIsDefault: profile.githubPolicyIsDefault,
        githubAllowedRepos: this.deps.githubAllowedRepos,
        githubCheckoutActionsWrite: this.deps.config.githubCheckoutActionsWrite,
        siteTools: profile.siteTools,
        siteAccess: profile.siteAccess,
        enginePolicy: profile.enginePolicy,
      },
      (_key, value) =>
        value !== null && typeof value === 'object' && !Array.isArray(value)
          ? Object.fromEntries(
              Object.keys(value)
                .sort()
                .map((key) => [key, value[key]]),
            )
          : value,
    );
    return `v1:${profile.team.coordinator}:${createHash('sha256').update(boundary).digest('hex')}`;
  }

  private matchesCurrentTeam(snap: SnapshotRecord, profileId: string): boolean {
    const live = this.deps.profiles?.get(profileId);
    return live?.team
      ? snap.teamBinding === this.teamBinding(live)
      : !profileId.startsWith('team_') && snap.teamBinding === undefined;
  }

  private async pendingSnapshotFor(
    key: string,
    profile: Profile,
  ): Promise<SnapshotRecord | null> {
    if (profile?.mode !== 'interactive') return null;
    const row = await this.deps.threadStore?.get(key);
    if (row?.sandboxState !== 'snapshotted') return null;
    const pending =
      row.activeSnapshotId &&
      (await this.deps.snapshots?.get(row.activeSnapshotId));
    if (pending && pending.threadKey === key) {
      if (
        !this.matchesCurrentTeam(pending, row.profile) ||
        pending.teamBinding !== this.teamBinding(profile)
      ) {
        this.deps.log.warn(TEAM_SNAPSHOT_MISMATCH, {
          thread: key,
          snapshot: pending.id,
        });
        return null;
      }
      if (this.deps.objects) return pending;
    }
    throw new SnapshotError(
      503,
      'Saved workspace unavailable. Retry before continuing.',
    );
  }

  private async restorePendingSnapshot(
    key: string,
    created: Claim,
    sandbox: Sandbox,
    pending: SnapshotRecord,
    onStep: OnMintStep,
  ): Promise<void> {
    const { kube, objects, threadStore, metrics } = this.deps;
    if (!objects) return;
    const claim = claimRef(created);
    onStep('restoring');
    try {
      const bytes = await objects.get(pending.s3Key);
      if (!bytes) {
        throw new Error(`snapshot archive ${pending.s3Key} is missing`);
      }
      const pod = await resolvePod(kube, this.namespace, sandbox);
      const profileId = created.metadata.labels?.[PROFILE_LABEL];
      if (
        !profileId ||
        !this.matchesCurrentTeam(pending, profileId) ||
        pending.teamBinding !==
          created.metadata.annotations?.[TEAM_BINDING_ANNOTATION]
      ) {
        throw new SnapshotError(409, TEAM_SNAPSHOT_MISMATCH);
      }
      await restoreWorkspaceArchive({
        kube,
        pod,
        namespace: this.namespace,
        bytes,
        expectedSha256: pending.sha256,
        codec: pending.codec,
      });
      if (
        sandbox.metadata.labels?.[LAUNCH_TYPE_LABEL] === WARM &&
        sandbox.metadata.uid
      ) {
        await this.patchClaim(claim, {
          metadata: {
            annotations: { [REFRESHED_ANNOTATION]: sandbox.metadata.uid },
          },
        });
      }
      await threadStore?.patch(key, {
        sandboxState: 'active',
        activeSnapshotId: null,
        workspaceReset: null,
      });
      metrics?.snapshotOp?.('restore', 'ok', bytes.byteLength);
      await this.checkpoint(key, '💾 Snapshot restored', pending);
    } catch (error) {
      metrics?.snapshotOp?.('restore', 'error');
      await this.unclaim(claim).catch(() => {});
      throw error;
    }
  }

  private async captureAndStoreSnapshot(opts: {
    readonly key: string;
    readonly claim: Claim;
    readonly pod: string;
    readonly kind: SnapshotKind;
    readonly trigger: SnapshotTrigger;
    readonly label: string | null;
  }): Promise<SnapshotRecord> {
    const { kube, snapshots, objects, metrics } = this.deps;
    if (!snapshots || !objects) {
      throw new SnapshotError(503, 'snapshot storage is not configured');
    }
    const cfg = this.snapshotConfig();
    const now = this.clock.now();
    try {
      const [archive, git] = await Promise.all([
        captureWorkspaceArchive({
          kube,
          pod: opts.pod,
          namespace: this.namespace,
          maxBytes: cfg.maxArchiveBytes,
        }),
        inspectGitState(kube, opts.pod, this.namespace),
      ]);
      const id = randomUUID();
      const s3Key = `threads/${encodeURIComponent(opts.key)}/${id}.${archive.codec}`;
      await objects.put(s3Key, archive.bytes, 'application/octet-stream');
      const record: SnapshotRecord = {
        id,
        threadKey: opts.key,
        kind: opts.kind,
        trigger: opts.trigger,
        label: opts.label,
        sandboxName: opts.claim.metadata.name,
        teamBinding: opts.claim.metadata.annotations?.[TEAM_BINDING_ANNOTATION],
        s3Key,
        sizeBytes: archive.sizeBytes,
        sha256: archive.sha256,
        codec: archive.codec,
        gitBranch: git.gitBranch,
        gitSha: git.gitSha,
        gitDirty: git.gitDirty,
        shapeKey: shapeKey(this.shape()),
        createdAt: now,
        expiresAt: now + cfg.retentionDays * DAY_MS,
      };
      try {
        await snapshots.insert(record);
      } catch (error) {
        await objects.delete(s3Key).catch(() => {});
        throw error;
      }
      if (opts.kind === 'cold') {
        const excess = await snapshots.excessForThread(
          opts.key,
          cfg.maxSnapshotsPerThread,
        );
        for (const old of excess) {
          await snapshots.delete(old.id);
          await objects.delete(old.s3Key).catch(() => {});
          await this.checkpoint(
            opts.key,
            '💾 Snapshot deleted',
            old,
            'Retention limit',
          );
        }
      }
      metrics?.snapshotOp?.('capture', 'ok', archive.sizeBytes);
      return record;
    } catch (error) {
      metrics?.snapshotOp?.('capture', 'error');
      if (error instanceof SnapshotError) throw error;
      if (error instanceof ArchiveTooLargeError) {
        throw new SnapshotError(413, error.message);
      }
      throw new SnapshotError(502, `snapshot capture failed: ${plain(error)}`);
    }
  }

  private async reconcileThreads(
    extraLiveKeys?: ReadonlySet<string>,
  ): Promise<void> {
    const { threadStore, snapshots } = this.deps;
    if (!threadStore) return;
    const liveKeys = new Set<string>(this.liveClaimKeys);
    for (const key of extraLiveKeys ?? []) liveKeys.add(key);
    const rows = await threadStore.list({}).catch(() => []);
    for (const row of rows) {
      const state = row.sandboxState ?? (row.sandbox ? 'active' : 'none');
      if (
        (state === 'active' || state === 'suspended') &&
        !liveKeys.has(row.key)
      ) {
        const latest = snapshots
          ? await snapshots.latestForThread(row.key).catch(() => undefined)
          : undefined;
        await threadStore
          .patch(row.key, {
            sandbox: null,
            sandboxState: latest ? 'snapshotted' : 'none',
            activeSnapshotId: latest?.id ?? null,
            ...(latest ? {} : { workspaceReset: row.workspaceReset ?? 'lost' }),
          })
          .catch(() => {});
      }
    }
  }
}

function idle(deadline: number): Promise<void> {
  const left = Math.min(WATCH_IDLE_MS, deadline - Date.now());
  if (left <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, left));
}

function redactStderr(text: string): string {
  return redact(text).trim().slice(0, STDERR_LIMIT);
}

async function drain(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => {});
}
