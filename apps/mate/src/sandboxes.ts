import { PROTOCOL_VERSION } from '@repo/mate-hands/protocol';
import { type ChannelName, type ThreadRef, threadKey } from './channel.ts';
import { type Clock, systemClock } from './clock.ts';
import { Credentials } from './credentials.ts';
import { HARNESS_CONTAINER } from './executor.ts';
import {
  type Epochs,
  ExecutorLink,
  type ExecutorTarget,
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
  EXECUTOR_LABEL,
  type Executor,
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
  DEFAULT_PROFILE,
  laneOf,
  type Network,
  PROFILE_LABEL,
  PROFILES,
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
  WORKSPACE_LABEL,
  workerTemplate,
} from './sandbox-shape.ts';

const SANDBOXES = '/apis/agents.x-k8s.io/v1beta1';
const EXTENSIONS = `/apis/${EXTENSIONS_API}`;
const PODS = '/api/v1';
const LAUNCH_TYPE_LABEL = 'agents.x-k8s.io/launch-type';
const WARM = 'warm';
const REFRESHED_ANNOTATION = 'lolwtf.ca/checkout-refreshed';

export const MINTED_BY = 'mate';
export const MINTED_BY_READER = 'mate-reader';
export const MINTED_BY_LABEL = 'lolwtf.ca/minted-by';
const READER_NETWORK: Network = 'mate-sandbox-reader';
export const THREAD_LABEL = 'lolwtf.ca/thread';
export const CHANNEL_LABEL = 'lolwtf.ca/channel';
export const SURFACE_LABEL = 'lolwtf.ca/surface';
export const GUILD_LABEL = 'lolwtf.ca/guild';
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

function defaultProfile(): Profile {
  return PROFILES.get(DEFAULT_PROFILE) as Profile;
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

function claimLane(labels: Record<string, string>) {
  const lane = labels[LANE_LABEL];
  return lane === 'interactive' || lane === 'automation'
    ? lane
    : laneOf(PROFILES.get(labels[PROFILE_LABEL] ?? '') ?? defaultProfile());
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
      namespace: this.namespace,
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

  async release(ref: ThreadRef, reason: TeardownReason): Promise<void> {
    const { log, metrics } = this.deps;
    const key = threadKey(ref);
    const thread = this.threads.get(key);
    if (thread) thread.released = true;
    try {
      await thread?.openLease?.abandon();
      const found = await this.claimsOf(ref);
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

  async ensureSpares(): Promise<void> {
    if (this.warming) {
      this.again = true;
      return this.warming;
    }
    this.warming = this.passes();
    return this.warming;
  }

  async start(): Promise<readonly ThreadRef[]> {
    const { log } = this.deps;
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
      this.standing.set(key, {
        ref: thread,
        name: claim.metadata.name,
        profile: labels[PROFILE_LABEL] ?? DEFAULT_PROFILE,
      });
      this.slots.register(key, claimLane(labels));
    }
    return interrupted;
  }

  async shutdown(): Promise<void> {
    const leases = [...this.threads.values()].flatMap((thread) =>
      thread.openLease ? [thread.openLease] : [],
    );
    await Promise.all(leases.map((lease) => lease.abandon()));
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
    for (const profile of PROFILES.values()) {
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
        isReady(sandbox) && this.memberProfile(sandbox) === DEFAULT_PROFILE,
    ).length;
    this.deps.metrics?.spares(Math.min(ready, wanted), wanted);
  }

  private async syncTemplate(
    profile: Profile,
    image: string,
    shape: SandboxShape,
  ): Promise<void> {
    const name = this.templateName(profile);
    const desired = workerTemplate({
      name,
      namespace: this.namespace,
      labels: workerLabels(this.deps.guildId, profile),
      config: this.deps.config,
      image,
      profile,
      shape,
    });
    await this.apply('sandboxtemplates', name, desired);
  }

  private async syncPool(profile: Profile): Promise<void> {
    const name = this.poolName(profile);
    const replicas = profile.sandbox.spares ? this.deps.config.spares : 0;
    const desired = {
      apiVersion: EXTENSIONS_API,
      kind: 'SandboxWarmPool',
      metadata: {
        name,
        namespace: this.namespace,
        labels: workerLabels(this.deps.guildId, profile),
      },
      spec: {
        replicas,
        sandboxTemplateRef: { name: this.templateName(profile) },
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
    const name = sandboxNameFor(ref, profile);
    const existing = await this.claimOf(name, ref, profile);
    if (existing) {
      onStep('reusing');
      return this.reuse(existing, onStep);
    }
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
      onStep('reusing');
      return this.reuse(concurrent, onStep);
    }
    if (!ok(response)) throw await kubeError(response);
    const claim = claimRef((await response.json()) as Claim);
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
    if (sandbox.metadata.labels?.[LAUNCH_TYPE_LABEL] !== WARM) {
      return this.handle(claim, sandbox, 'fresh');
    }
    await this.prepareWarm(claim, sandbox, onStep);
    return this.handle(claim, sandbox, 'spare');
  }

  private async reuse(
    claim: Claim,
    onStep: OnMintStep,
  ): Promise<SandboxHandle> {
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
      claimLane(labels) === laneOf(profile) &&
      labels[WORKSPACE_LABEL] === profile.workspace?.key;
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
    const inUse = () => {
      const thread = this.threads.get(key);
      return Boolean(thread?.openLease || thread?.busy);
    };
    const ref = this.threads.get(key)?.ref ?? this.standing.get(key)?.ref;
    if (!ref) return true;
    if (inUse() || !wanted()) return false;
    const found = await this.claimsOf(ref);
    if (inUse() || !wanted()) return false;
    const thread = this.threads.get(key);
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

  private memberProfile(sandbox: Sandbox): string | undefined {
    const pool = sandbox.metadata.ownerReferences?.find(
      (owner) => owner.kind === 'SandboxWarmPool',
    );
    if (!pool) return undefined;
    return [...PROFILES.values()].find(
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
    return `crew-${guildTag(this.deps.guildId)}-${profile.id}`;
  }

  private poolName(profile: Profile): string {
    return this.templateName(profile);
  }

  private shape(): SandboxShape {
    return this.deps.shape?.() ?? DEFAULT_SHAPE;
  }

  private shutdownTime(): string {
    return new Date(Date.now() + (this.deps.ttlMs ?? TTL_MS)).toISOString();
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
