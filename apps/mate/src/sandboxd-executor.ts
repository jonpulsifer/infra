import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { prepareAgentWorkspace } from './agent-workspace.ts';
import { type ThreadRef, threadKey } from './channel.ts';
import { type Clock, type Handle, systemClock } from './clock.ts';
import {
  KUBECONFIG_PATH,
  kubeAccount,
  kubeconfig,
  SSH_DIR,
  sshClientConfig,
  TALOSCONFIG_PATH,
} from './credentials.ts';
import {
  narrowGithubPolicy,
  resolveRepoTokenRequest,
} from './github-policy.ts';
import {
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
  type ExecutorInstruments,
  type KubeExecutorDeps,
  type OnMintStep,
  type SandboxSource,
  type TeardownReason,
  type ThreadExecutor,
  type ThreadExecutorHooks,
  TTL_MS,
  type TurnIdentityContext,
  type TurnLease,
  type TurnLeaseOptions,
  type TurnLeaseSummary,
  WORKSPACE,
} from './lease.ts';
import { type Log, plain } from './log.ts';
import { type Lane, laneOf, PROFILE_LABEL, type Profile } from './profiles.ts';
import {
  DEFAULT_SHAPE,
  EXTENSIONS_API,
  RUNC,
  SANDBOX_API,
  SANDBOXD_GRPC_PORT,
  SANDBOXD_REST_PORT,
  SANDBOXD_TOKEN_FILE,
  SANDBOXD_TOKEN_SECRET,
  type SandboxShape,
  SHAPE_LABEL,
  workerTemplate,
} from './sandbox-shape.ts';
import {
  type PoolExecutor,
  type SandboxInventoryItem,
  SnapshotError,
} from './sandbox-types.ts';
import { SandboxdClient, shellWords } from './sandboxd-client.ts';
import { SandboxdEnv } from './sandboxd-env.ts';
import type {
  SnapshotKind,
  SnapshotRecord,
  SnapshotTrigger,
} from './snapshot-store.ts';

const SANDBOXES_PATH = `/apis/${SANDBOX_API}`;
const EXTENSIONS_PATH = `/apis/${EXTENSIONS_API}`;
const PODS_PATH = '/api/v1';
const MERGE_PATCH = 'application/merge-patch+json';
const READER_NETWORK = 'mate-sandbox-reader';
const MINTED_BY_LABEL = 'lolwtf.ca/minted-by';
const THREAD_LABEL = 'lolwtf.ca/thread';
const CHANNEL_LABEL = 'lolwtf.ca/channel';
const SURFACE_LABEL = 'lolwtf.ca/surface';
const GUILD_LABEL = 'lolwtf.ca/guild';
const LANE_LABEL = 'lolwtf.ca/turn-lane';
const SUBAGENT_LABEL = 'lolwtf.ca/subagent';
const PARENT_THREAD_LABEL = 'lolwtf.ca/parent-thread';
const DEFAULT_READY_TIMEOUT_MS = 180_000;
const DEFAULT_IDLE_SUSPEND_MS = 7 * 60_000;
const PREEMPT_IDLE_MS = 300_000;
const SWEEP_INTERVAL_MS = 5 * 60_000;
const TOKEN_BROKER_PATH = '/internal/token';

export const SANDBOX_TOKEN_BROKER_PATH = TOKEN_BROKER_PATH;

interface Condition {
  type: string;
  status: string;
  reason?: string;
  message?: string;
}

type SandboxObj = KubeObject<
  Record<string, unknown>,
  {
    conditions?: Condition[];
    selector?: string;
    podIPs?: string[];
    nodeName?: string;
  }
>;

type ClaimObj = KubeObject<
  Record<string, unknown>,
  { conditions?: Condition[]; sandbox?: { name?: string } }
>;

type PodObj = KubeObject<
  Record<string, unknown>,
  { phase?: string; podIP?: string; podIPs?: { ip: string }[] }
>;

interface BrokerIdentity {
  readonly sandbox: string;
  readonly profile: Profile;
  readonly turnContext?: TurnIdentityContext;
}

function shortHash(value: string, length = 12): string {
  return createHash('sha256').update(value).digest('hex').slice(0, length);
}

function secretEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function sandboxNameFor(thread: ThreadRef, profile: Profile): string {
  const base =
    thread.channel === 'web'
      ? `crew-web-${thread.thread}`
      : `crew-${thread.channel}-${shortHash(threadKey(thread), 16)}`;
  return profile.sandbox.network === READER_NETWORK ? `${base}-r` : base;
}

export function subagentSandboxName(parentKey: string, subId: string): string {
  return `crew-sub-${shortHash(`${parentKey}:${subId}`, 16)}`;
}

function readyCondition(obj: {
  status?: { conditions?: Condition[] };
}): Condition | undefined {
  return obj.status?.conditions?.find((c) => c.type === 'Ready');
}

function isReady(obj: { status?: { conditions?: Condition[] } }): boolean {
  return readyCondition(obj)?.status === 'True';
}

function workerLabels(
  guildId: string,
  profile: Profile,
): Record<string, string> {
  const reader = profile.sandbox.network === READER_NETWORK;
  return {
    'app.kubernetes.io/name': profile.sandbox.network,
    'app.kubernetes.io/part-of': 'mate',
    [MINTED_BY_LABEL]: reader ? 'mate-reader' : 'mate',
    [GUILD_LABEL]: guildId,
    [PROFILE_LABEL]: profile.id,
  };
}

function threadLabels(ref: ThreadRef): Record<string, string> {
  return {
    [SURFACE_LABEL]: ref.channel,
    [CHANNEL_LABEL]: ref.chat,
    [THREAD_LABEL]: ref.thread,
  };
}

interface SlotHolder {
  readonly lane: Lane;
  busy: number;
  lastUsed: number;
}

interface SlotWaiter {
  readonly key: string;
  readonly lane: Lane;
  resolve(): void;
  reject(reason: unknown): void;
  detach(): void;
}

class Slots {
  private readonly holders = new Map<string, SlotHolder>();
  private readonly waiters: SlotWaiter[] = [];

  constructor(
    private readonly capacity: () => number | null,
    private readonly clock: Clock,
    private readonly metrics?: ExecutorInstruments,
    private readonly evict?: (key: string) => Promise<boolean>,
  ) {
    metrics?.sandboxesLive(0);
    metrics?.sandboxWaiters(0, 'interactive');
    metrics?.sandboxWaiters(0, 'automation');
  }

  holds(key: string): boolean {
    return this.holders.has(key);
  }

  register(key: string, lane: Lane = 'interactive'): void {
    if (this.holders.has(key)) return;
    this.holders.set(key, { lane, busy: 0, lastUsed: this.clock.now() });
    this.report();
  }

  take(key: string, lane: Lane, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (this.holders.has(key)) return Promise.resolve();
    const cap = this.capacity();
    if (
      this.waiters.length === 0 &&
      (cap === null || this.holders.size < cap)
    ) {
      this.register(key, lane);
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        const idx = this.waiters.indexOf(waiter);
        if (idx >= 0) this.waiters.splice(idx, 1);
        this.report();
        reject(signal?.reason ?? new Error('aborted'));
      };
      const waiter: SlotWaiter = {
        key,
        lane,
        resolve,
        reject,
        detach: () => signal?.removeEventListener('abort', onAbort),
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      const autoIdx = this.waiters.findIndex((w) => w.lane === 'automation');
      if (lane === 'interactive' && autoIdx >= 0) {
        this.waiters.splice(autoIdx, 0, waiter);
      } else {
        this.waiters.push(waiter);
      }
      this.report();
      void this.pump();
    });
  }

  use(key: string): () => void {
    const holder = this.holders.get(key);
    if (!holder) return () => {};
    holder.busy += 1;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      holder.busy = Math.max(0, holder.busy - 1);
      if (holder.busy === 0) holder.lastUsed = this.clock.now();
      void this.pump();
    };
  }

  release(key: string): void {
    if (!this.holders.delete(key)) return;
    this.report();
    void this.pump();
  }

  recheck(): void {
    void this.pump();
  }

  private async pump(): Promise<void> {
    while (this.waiters.length > 0) {
      const head = this.waiters[0]!;
      const cap = this.capacity();
      if (!this.holders.has(head.key)) {
        if (cap !== null && this.holders.size >= cap) {
          const victim = this.pickVictim(head.lane);
          if (!victim) break;
          await this.evict?.(victim).catch(() => false);
          if (this.holders.has(victim)) break;
        }
        this.holders.set(head.key, {
          lane: head.lane,
          busy: 0,
          lastUsed: this.clock.now(),
        });
      }
      this.waiters.shift();
      head.detach();
      head.resolve();
    }
    this.report();
  }

  private pickVictim(lane: Lane): string | null {
    const now = this.clock.now();
    let best: [string, SlotHolder] | null = null;
    for (const entry of this.holders) {
      const [, holder] = entry;
      if (holder.busy > 0) continue;
      if (lane === 'automation' && holder.lane === 'interactive') continue;
      if (now - holder.lastUsed < PREEMPT_IDLE_MS) continue;
      if (!best || holder.lastUsed < best[1].lastUsed) best = entry;
    }
    return best?.[0] ?? null;
  }

  private report(): void {
    this.metrics?.sandboxesLive(this.holders.size);
    this.metrics?.sandboxWaiters(
      this.waiters.filter((w) => w.lane === 'interactive').length,
      'interactive',
    );
    this.metrics?.sandboxWaiters(
      this.waiters.filter((w) => w.lane === 'automation').length,
      'automation',
    );
  }
}

interface ThreadHandle {
  readonly key: string;
  readonly ref: ThreadRef;
  profile: Profile;
  hooks: ThreadExecutorHooks;
  claimName: string | null;
  sandboxName: string | null;
  client: SandboxdClient | null;
  ensureTurnReady: ((signal?: AbortSignal) => Promise<SandboxdClient>) | null;
  openTurns: number;
  released: boolean;
  readonly env: SandboxdEnv;
  envFor(cwd: string): SandboxdEnv;
  beginTurn(options: TurnLeaseOptions, profile?: Profile): TurnLease;
}

export interface SandboxdExecutorOptions extends KubeExecutorDeps {
  readonly brokerUrl?: string;
  readonly tokenSecretName?: string;
  readonly createClient?: (opts: {
    host: string;
    restPort: number;
    grpcPort: number;
    authToken: string;
  }) => SandboxdClient;
}

export class SandboxdExecutor implements PoolExecutor {
  private readonly threads = new Map<string, ThreadHandle>();
  private readonly claimByKey = new Map<string, string>();
  private readonly sandboxByKey = new Map<string, string>();
  private readonly keyBySandbox = new Map<string, string>();
  private readonly brokerTokens = new Map<string, BrokerIdentity>();
  private readonly clients = new Map<string, SandboxdClient>();
  private readonly idle = new Map<string, Handle>();
  private readonly ephemerals = new Set<string>();
  private readonly clock: Clock;
  private readonly log: Log;
  private readonly slots: Slots;
  private readonly readyTimeoutMs: number;
  private readonly tokenSecretName: string;
  private readonly brokerUrl: string;
  private authToken: string | null = null;
  private sweepTimer: Handle | null = null;
  private stopped = false;

  constructor(private readonly deps: SandboxdExecutorOptions) {
    this.clock = deps.clock ?? systemClock;
    this.log = deps.log;
    this.readyTimeoutMs = deps.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
    this.tokenSecretName = deps.tokenSecretName ?? SANDBOXD_TOKEN_SECRET;
    this.brokerUrl =
      deps.brokerUrl ??
      `http://crew-assistant.${this.namespace}.svc.cluster.local:8080${TOKEN_BROKER_PATH}`;
    this.slots = new Slots(
      () => deps.capacity?.() ?? null,
      this.clock,
      deps.metrics,
      (key) => this.evict(key),
    );
  }

  get namespace(): string {
    return this.deps.config.namespace ?? this.deps.kube.namespace;
  }

  private shape(): SandboxShape {
    return this.deps.shape?.() ?? DEFAULT_SHAPE;
  }

  private makeClient(host: string, token: string): SandboxdClient {
    if (this.deps.createClient) {
      return this.deps.createClient({
        host,
        restPort: SANDBOXD_REST_PORT,
        grpcPort: SANDBOXD_GRPC_PORT,
        authToken: token,
      });
    }
    return new SandboxdClient({
      host,
      restPort: SANDBOXD_REST_PORT,
      grpcPort: SANDBOXD_GRPC_PORT,
      authToken: token,
    });
  }

  private async ensureAuthTokenSecret(): Promise<string> {
    if (this.authToken) return this.authToken;
    const path = `${PODS_PATH}/namespaces/${this.namespace}/secrets/${this.tokenSecretName}`;
    try {
      const existing = await this.deps.kube.json<{
        data?: Record<string, string>;
      }>(path);
      const raw = existing.data?.token;
      if (raw) {
        this.authToken = Buffer.from(raw, 'base64').toString('utf8').trim();
        return this.authToken;
      }
    } catch (error) {
      if (!(error instanceof KubeError && error.status === 404)) {
        this.log.warn('could not read sandboxd token secret; generating', {
          secret: this.tokenSecretName,
          error: plain(error),
        });
      }
    }
    const token = randomBytes(32).toString('hex');
    await this.applySecret(this.tokenSecretName, { token });
    this.authToken = token;
    return token;
  }

  private async applySecret(
    name: string,
    stringData: Record<string, string>,
  ): Promise<void> {
    const path = `${PODS_PATH}/namespaces/${this.namespace}/secrets/${name}`;
    const body = {
      apiVersion: 'v1',
      kind: 'Secret',
      metadata: {
        name,
        namespace: this.namespace,
        labels: { 'app.kubernetes.io/part-of': 'mate' },
      },
      type: 'Opaque',
      stringData,
    };
    const res = await this.deps.kube.request(path, {
      method: 'PUT',
      body,
    });
    if (res.status === 404 || res.status === 405) {
      const post = await this.deps.kube.request(
        `${PODS_PATH}/namespaces/${this.namespace}/secrets`,
        { method: 'POST', body },
      );
      if (!ok(post) && post.status !== 409) throw await kubeError(post);
      return;
    }
    if (!ok(res)) {
      const patch = await this.deps.kube.request(path, {
        method: 'PATCH',
        contentType: MERGE_PATCH,
        body: { stringData },
      });
      if (!ok(patch)) throw await kubeError(patch);
    }
  }

  private async applyResource(
    plural: string,
    name: string,
    body: unknown,
  ): Promise<void> {
    const path = `${EXTENSIONS_PATH}/namespaces/${this.namespace}/${plural}/${name}`;
    const existing = await this.deps.kube.request(path, { method: 'GET' });
    if (existing.status === 404) {
      const created = await this.deps.kube.request(
        `${EXTENSIONS_PATH}/namespaces/${this.namespace}/${plural}`,
        { method: 'POST', body },
      );
      if (!ok(created) && created.status !== 409)
        throw await kubeError(created);
      return;
    }
    if (!ok(existing)) throw await kubeError(existing);
    const patched = await this.deps.kube.request(path, {
      method: 'PATCH',
      contentType: MERGE_PATCH,
      body,
    });
    if (!ok(patched)) throw await kubeError(patched);
  }

  private templateName(profile: Profile): string {
    const shape = this.shape();
    const netTag =
      profile.sandbox.network === READER_NETWORK ? 'reader' : 'writer';
    const hash = shortHash(
      JSON.stringify([
        profile.id,
        profile.mode,
        netTag,
        shape.runtime,
        shape.cpuLimit,
        shape.memoryLimit,
        profile.workspace?.key ?? null,
      ]),
      8,
    );
    return `crew-${netTag}-${hash}`;
  }

  private async ensureTemplateAndPool(
    profile: Profile,
    warmReplicas: number,
  ): Promise<string> {
    await this.ensureAuthTokenSecret();
    const name = this.templateName(profile);
    const image = await this.deps.image();
    const shape = this.shape();
    const labels = workerLabels(this.deps.guildId, profile);
    const template = workerTemplate({
      name,
      namespace: this.namespace,
      labels,
      config: this.deps.config,
      image,
      profile,
      shape,
      brokerUrl: this.brokerUrl,
      tokenSecretName: this.tokenSecretName,
    });
    await this.applyResource('sandboxtemplates', name, template);
    await this.applyResource('sandboxwarmpools', name, {
      apiVersion: EXTENSIONS_API,
      kind: 'SandboxWarmPool',
      metadata: { name, namespace: this.namespace, labels },
      spec: {
        replicas: warmReplicas,
        sandboxTemplateRef: { name },
        updateStrategy: { type: 'Recreate' },
      },
    });
    return name;
  }

  private async getClaim(name: string): Promise<ClaimObj | null> {
    try {
      return await this.deps.kube.json<ClaimObj>(
        `${EXTENSIONS_PATH}/namespaces/${this.namespace}/sandboxclaims/${name}`,
      );
    } catch (error) {
      if (error instanceof KubeError && error.status === 404) return null;
      throw error;
    }
  }

  private async getSandbox(name: string): Promise<SandboxObj | null> {
    try {
      return await this.deps.kube.json<SandboxObj>(
        `${SANDBOXES_PATH}/namespaces/${this.namespace}/sandboxes/${name}`,
      );
    } catch (error) {
      if (error instanceof KubeError && error.status === 404) return null;
      throw error;
    }
  }

  private async waitSandboxReady(
    claimName: string,
    signal?: AbortSignal,
  ): Promise<{ sandbox: SandboxObj; ip: string }> {
    const deadline = this.clock.now() + this.readyTimeoutMs;
    while (this.clock.now() < deadline) {
      signal?.throwIfAborted();
      const claim = await this.getClaim(claimName);
      const sandboxName = claim?.status?.sandbox?.name;
      if (sandboxName) {
        const sandbox = await this.getSandbox(sandboxName);
        if (sandbox && isReady(sandbox)) {
          const ip = await this.resolveSandboxIp(sandbox);
          if (ip) return { sandbox, ip };
        }
      }
      await this.clock.sleep(1000, signal);
    }
    throw new Error(`sandbox claim ${claimName} did not become ready in time`);
  }

  private async resolveSandboxIp(sandbox: SandboxObj): Promise<string | null> {
    const fromStatus = sandbox.status?.podIPs?.[0];
    if (fromStatus) return fromStatus;
    const selector = sandbox.status?.selector;
    if (!selector) return null;
    const pods = await this.deps.kube.json<KubeList<PodObj>>(
      `${PODS_PATH}/namespaces/${this.namespace}/pods`,
      { query: { labelSelector: selector } },
    );
    const running = pods.items.find(
      (p) => !p.metadata.deletionTimestamp && p.status?.phase === 'Running',
    );
    return running?.status?.podIPs?.[0]?.ip ?? running?.status?.podIP ?? null;
  }

  private async deleteClaim(name: string): Promise<void> {
    const res = await this.deps.kube.request(
      `${EXTENSIONS_PATH}/namespaces/${this.namespace}/sandboxclaims/${name}`,
      { method: 'DELETE' },
    );
    if (!ok(res) && res.status !== 404) {
      this.log.warn('could not delete sandbox claim', {
        claim: name,
        status: res.status,
      });
    }
  }

  private async setOperatingMode(
    sandboxName: string,
    mode: 'Running' | 'Suspended',
  ): Promise<void> {
    const res = await this.deps.kube.request(
      `${SANDBOXES_PATH}/namespaces/${this.namespace}/sandboxes/${sandboxName}`,
      {
        method: 'PATCH',
        contentType: MERGE_PATCH,
        body: { spec: { operatingMode: mode } },
      },
    );
    if (!ok(res)) throw await kubeError(res);
  }

  private async waitForHealth(
    client: SandboxdClient,
    signal?: AbortSignal,
  ): Promise<void> {
    const deadline = this.clock.now() + 30_000;
    while (this.clock.now() < deadline) {
      signal?.throwIfAborted();
      if (await client.health(signal)) return;
      await this.clock.sleep(250, signal);
    }
    throw new Error('sandboxd did not pass /v1/health in time');
  }

  private async mintKubeconfig(profile: Profile): Promise<string | null> {
    const sa = kubeAccount(this.deps.config, profile.grants.kube);
    if (!sa) return null;
    const ttlSeconds = Math.max(
      600,
      Math.floor((this.deps.credentialTtlMs ?? 1_800_000) / 1000),
    );
    const res = await this.deps.kube.request(
      `${PODS_PATH}/namespaces/${this.namespace}/serviceaccounts/${sa}/token`,
      {
        method: 'POST',
        body: {
          apiVersion: 'authentication.k8s.io/v1',
          kind: 'TokenRequest',
          spec: { audiences: ['api'], expirationSeconds: ttlSeconds },
        },
      },
    );
    if (!ok(res)) {
      this.log.warn('could not mint sandbox kube token', {
        sa,
        status: res.status,
      });
      return null;
    }
    const payload = (await res.json()) as { status?: { token?: string } };
    const token = payload.status?.token;
    if (!token) return null;
    return kubeconfig(token, [
      {
        name: this.deps.config.kubeContext,
        server: 'https://kubernetes.default.svc:443',
        ca: this.deps.clusterCa ?? null,
      },
    ]);
  }

  private async stampTurnCredentials(
    client: SandboxdClient,
    sandboxName: string,
    profile: Profile,
    turnContext?: TurnIdentityContext,
    signal?: AbortSignal,
  ): Promise<{ brokerToken: string; stamped: boolean }> {
    const brokerToken = randomBytes(24).toString('hex');
    this.brokerTokens.set(brokerToken, {
      sandbox: sandboxName,
      profile,
      ...(turnContext ? { turnContext } : {}),
    });
    let stamped = false;
    await client
      .writeFile(SANDBOXD_TOKEN_FILE, brokerToken, { mode: '0600' }, signal)
      .catch(() => {});
    const kc = await this.mintKubeconfig(profile);
    if (kc) {
      await client.writeFile(
        `${AGENT_HOME}/${KUBECONFIG_PATH}`,
        kc,
        { mode: '0600' },
        signal,
      );
      stamped = true;
    }
    if (profile.grants.ssh && this.deps.sshKey) {
      await client.writeFile(
        `${AGENT_HOME}/${SSH_DIR}/id_rsa`,
        this.deps.sshKey,
        { mode: '0600' },
        signal,
      );
      await client.writeFile(
        `${AGENT_HOME}/${SSH_DIR}/config`,
        sshClientConfig(AGENT_HOME, this.deps.config.labJump),
        { mode: '0600' },
        signal,
      );
      stamped = true;
    }
    if (profile.grants.talos && this.deps.talosconfig) {
      await client.writeFile(
        `${AGENT_HOME}/${TALOSCONFIG_PATH}`,
        this.deps.talosconfig,
        { mode: '0600' },
        signal,
      );
      stamped = true;
    }
    if (this.deps.githubApp && profile.grants.github) {
      try {
        const minted = await this.deps.githubApp.token();
        await client.writeFile(
          `${AGENT_HOME}/.github-token`,
          minted.token,
          { mode: '0600' },
          signal,
        );
        this.deps.metrics?.githubTokenMinted('ok');
        this.deps.metrics?.githubTokenStamped('ok');
        stamped = true;
      } catch (error) {
        this.deps.metrics?.githubTokenMinted('error');
        this.log.warn('could not stamp github token', { error: plain(error) });
      }
    }
    return { brokerToken, stamped };
  }

  private async clearTurnCredentials(
    client: SandboxdClient,
    brokerToken: string | null,
  ): Promise<void> {
    if (brokerToken) this.brokerTokens.delete(brokerToken);
    await Promise.allSettled([
      client.deletePath(SANDBOXD_TOKEN_FILE),
      client.deletePath(`${AGENT_HOME}/${KUBECONFIG_PATH}`),
      client.deletePath(`${AGENT_HOME}/${SSH_DIR}/id_rsa`),
      client.deletePath(`${AGENT_HOME}/${TALOSCONFIG_PATH}`),
      client.deletePath(`${AGENT_HOME}/.github-token`),
    ]);
  }

  async handleTokenBrokerRequest(request: Request): Promise<Response> {
    if (request.method !== 'POST') {
      return new Response('method not allowed', { status: 405 });
    }
    const header = request.headers.get('authorization') ?? '';
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    const provided = match?.[1]?.trim() ?? '';
    if (!provided) return new Response('unauthorized', { status: 401 });
    let identity: BrokerIdentity | undefined;
    for (const [token, entry] of this.brokerTokens) {
      if (secretEqual(token, provided)) {
        identity = entry;
        break;
      }
    }
    if (!identity) return new Response('unauthorized', { status: 401 });
    const body = (await request.json().catch(() => ({}))) as {
      kind?: string;
      repo?: string;
    };
    if (body.kind === 'git' || body.kind === 'github') {
      if (!identity.profile.grants.github || !this.deps.githubApp) {
        return Response.json({ error: 'github grant denied' }, { status: 403 });
      }
      const policy = identity.turnContext?.githubPolicy
        ? narrowGithubPolicy(identity.turnContext.githubPolicy, undefined)
        : identity.profile.githubPolicy;
      if (body.repo && policy && this.deps.githubApp.scopedToken) {
        const req = resolveRepoTokenRequest(
          policy,
          body.repo,
          this.deps.githubAllowedRepos ?? [],
        );
        if ('error' in req) {
          return Response.json({ error: req.error }, { status: 403 });
        }
        const minted = await this.deps.githubApp.scopedToken(
          req.repo,
          req.permissions,
        );
        return Response.json({
          token: minted.token,
          expiresAt: minted.expiresAt,
        });
      }
      const minted = await this.deps.githubApp.token();
      return Response.json({ token: minted.token });
    }
    return Response.json({ error: 'unknown token kind' }, { status: 400 });
  }

  private async ensureClientForThread(
    handle: ThreadHandle,
    profile: Profile,
    onStep: OnMintStep,
    signal?: AbortSignal,
  ): Promise<{
    client: SandboxdClient;
    sandboxName: string;
    source: SandboxSource;
  }> {
    const start = this.clock.now();
    this.disarmIdle(handle.key);
    if (handle.claimName && !handle.sandboxName) {
      const recoveredClaim = await this.getClaim(handle.claimName);
      if (recoveredClaim?.status?.sandbox?.name) {
        handle.sandboxName = recoveredClaim.status.sandbox.name;
        this.sandboxByKey.set(handle.key, handle.sandboxName);
        this.keyBySandbox.set(handle.sandboxName, handle.key);
      } else if (!recoveredClaim) {
        this.claimByKey.delete(handle.key);
        handle.claimName = null;
      }
    }
    if (handle.claimName && handle.sandboxName) {
      const existing = await this.getSandbox(handle.sandboxName);
      if (existing) {
        if (existing.spec?.operatingMode === 'Suspended') {
          onStep('resuming');
          await this.setOperatingMode(handle.sandboxName, 'Running');
        } else {
          onStep('reusing');
        }
        const { sandbox, ip } = await this.waitSandboxReady(
          handle.claimName,
          signal,
        );
        const token = await this.ensureAuthTokenSecret();
        let client = this.clients.get(sandbox.metadata.name);
        if (!client) {
          client = this.makeClient(ip, token);
          this.clients.set(sandbox.metadata.name, client);
        }
        await this.waitForHealth(client, signal);
        handle.client = client;
        this.deps.metrics?.minted('ok', {
          source: 'reused',
          mintMs: this.clock.now() - start,
        });
        return { client, sandboxName: sandbox.metadata.name, source: 'reused' };
      }
      this.claimByKey.delete(handle.key);
      this.sandboxByKey.delete(handle.key);
      this.keyBySandbox.delete(handle.sandboxName);
      handle.claimName = null;
      handle.sandboxName = null;
      handle.client = null;
    }

    onStep('creating');
    const warmReplicas =
      profile.mode === 'interactive' && profile.sandbox.spares
        ? this.deps.config.spares
        : 0;
    const poolName = await this.ensureTemplateAndPool(profile, warmReplicas);
    const claimName = `${sandboxNameFor(handle.ref, profile)}-${randomBytes(3).toString('hex')}`;
    const shutdownTime = new Date(this.clock.now() + TTL_MS).toISOString();
    const claimBody = {
      apiVersion: EXTENSIONS_API,
      kind: 'SandboxClaim',
      metadata: {
        name: claimName,
        namespace: this.namespace,
        labels: {
          ...workerLabels(this.deps.guildId, profile),
          ...threadLabels(handle.ref),
          [LANE_LABEL]: laneOf(profile),
        },
      },
      spec: {
        warmPoolRef: { name: poolName },
        lifecycle: { shutdownTime, shutdownPolicy: 'Delete' },
      },
    };
    const res = await this.deps.kube.request(
      `${EXTENSIONS_PATH}/namespaces/${this.namespace}/sandboxclaims`,
      { method: 'POST', body: claimBody },
    );
    if (!ok(res)) throw await kubeError(res);

    onStep('booting');
    const { sandbox, ip } = await this.waitSandboxReady(claimName, signal);
    const token = await this.ensureAuthTokenSecret();
    const client = this.makeClient(ip, token);
    await this.waitForHealth(client, signal);
    const sandboxName = sandbox.metadata.name;
    this.clients.set(sandboxName, client);
    this.claimByKey.set(handle.key, claimName);
    this.sandboxByKey.set(handle.key, sandboxName);
    this.keyBySandbox.set(sandboxName, handle.key);
    handle.claimName = claimName;
    handle.sandboxName = sandboxName;
    handle.client = client;
    await this.deps.threadStore?.patch(handle.key, {
      sandbox: sandboxName,
      sandboxState: 'active',
      activeSnapshotId: null,
      workspaceReset: null,
    });
    handle.hooks.onSandbox(sandboxName);
    const source: SandboxSource = warmReplicas > 0 ? 'spare' : 'fresh';
    this.deps.metrics?.minted('ok', {
      source,
      mintMs: this.clock.now() - start,
    });
    return { client, sandboxName, source };
  }

  thread(
    ref: ThreadRef,
    hooks: ThreadExecutorHooks,
    profile: Profile,
  ): ThreadExecutor {
    const key = threadKey(ref);
    const existing = this.threads.get(key);
    if (existing) {
      existing.hooks = hooks;
      if (existing.openTurns === 0) existing.profile = profile;
      return existing;
    }
    const getClient = async (signal?: AbortSignal): Promise<SandboxdClient> => {
      if (handle.ensureTurnReady) return handle.ensureTurnReady(signal);
      if (handle.client) return handle.client;
      const ensured = await this.ensureClientForThread(
        handle,
        handle.profile,
        () => {},
        signal,
      );
      return ensured.client;
    };
    const makeEnv = (cwd: string) =>
      new SandboxdEnv({
        id: `sandboxd:${key}`,
        cwd,
        home: AGENT_HOME,
        getClient,
      });
    const handle: ThreadHandle = {
      key,
      ref,
      profile,
      hooks,
      claimName: this.claimByKey.get(key) ?? null,
      sandboxName: this.sandboxByKey.get(key) ?? null,
      client: null,
      ensureTurnReady: null,
      openTurns: 0,
      released: false,
      env: makeEnv(WORKSPACE),
      envFor: makeEnv,
      beginTurn: (options: TurnLeaseOptions, override?: Profile): TurnLease => {
        const activeProfile = override ?? handle.profile;
        handle.profile = activeProfile;
        handle.openTurns += 1;
        this.disarmIdle(key);
        const releaseUse = this.slots.use(key);
        let brokerToken: string | null = null;
        let stamped = false;
        let source: SandboxSource = 'reused';
        let sandboxName: string | null = handle.sandboxName;
        let closed = false;
        let inflight: Promise<SandboxdClient> | null = null;

        const ensureReady = (signal?: AbortSignal): Promise<SandboxdClient> => {
          if (closed) {
            return Promise.reject(new Error('turn lease already closed'));
          }
          if (!inflight) {
            const combined = signal
              ? AbortSignal.any([options.signal, signal])
              : options.signal;
            inflight = (async () => {
              await this.slots.take(key, laneOf(activeProfile), combined);
              const ensured = await this.ensureClientForThread(
                handle,
                activeProfile,
                (step) => options.onEvent({ kind: 'step', step }),
                combined,
              );
              sandboxName = ensured.sandboxName;
              source = ensured.source;
              options.onEvent({ kind: 'connecting' });
              const creds = await this.stampTurnCredentials(
                ensured.client,
                ensured.sandboxName,
                activeProfile,
                options.turnContext,
                combined,
              );
              brokerToken = creds.brokerToken;
              stamped = creds.stamped;
              options.onEvent({
                kind: 'ready',
                sandbox: ensured.sandboxName,
                source: ensured.source,
              });
              return ensured.client;
            })().catch((error) => {
              inflight = null;
              throw error;
            });
          }
          return inflight;
        };

        handle.ensureTurnReady = ensureReady;

        const warm = async () => {
          await ensureReady(options.signal);
        };

        const cleanup = async () => {
          if (closed) return;
          closed = true;
          if (handle.ensureTurnReady === ensureReady) {
            handle.ensureTurnReady = null;
          }
          if (handle.client) {
            await this.clearTurnCredentials(handle.client, brokerToken).catch(
              () => {},
            );
          }
          brokerToken = null;
          handle.openTurns = Math.max(0, handle.openTurns - 1);
          releaseUse();
          if (
            handle.openTurns === 0 &&
            handle.profile.mode === 'interactive' &&
            this.slots.holds(key)
          ) {
            this.armIdle(ref);
          }
        };

        return {
          warm,
          finish: async (): Promise<TurnLeaseSummary> => {
            await cleanup();
            return { source, sandbox: sandboxName, stamped, meter: null };
          },
          abandon: cleanup,
        };
      },
    };
    this.threads.set(key, handle);
    return handle;
  }

  async ephemeralSandbox(
    options: EphemeralSandboxOptions,
  ): Promise<EphemeralSandboxHandle> {
    const parentKey = threadKey(options.parentRef);
    const ephemeralProfile: Profile = {
      ...options.profile,
      mode: 'job',
      sandbox: { ...options.profile.sandbox, spares: false },
    };
    const poolName = await this.ensureTemplateAndPool(ephemeralProfile, 0);
    const claimName = `${subagentSandboxName(parentKey, options.subagentId)}-${randomBytes(2).toString('hex')}`;
    this.ephemerals.add(claimName);
    let client: SandboxdClient | null = null;
    let brokerToken: string | null = null;
    let sandboxName = claimName;
    let closed = false;

    const close = async () => {
      if (closed) return;
      closed = true;
      this.ephemerals.delete(claimName);
      if (client) {
        await this.clearTurnCredentials(client, brokerToken).catch(() => {});
        client.close();
      }
      await this.deleteClaim(claimName).catch(() => {});
    };

    try {
      options.onEvent?.({ kind: 'step', step: 'creating' });
      const res = await this.deps.kube.request(
        `${EXTENSIONS_PATH}/namespaces/${this.namespace}/sandboxclaims`,
        {
          method: 'POST',
          body: {
            apiVersion: EXTENSIONS_API,
            kind: 'SandboxClaim',
            metadata: {
              name: claimName,
              namespace: this.namespace,
              labels: {
                ...workerLabels(this.deps.guildId, ephemeralProfile),
                [SUBAGENT_LABEL]: shortHash(options.subagentId, 12),
                [PARENT_THREAD_LABEL]: shortHash(parentKey, 12),
                [LANE_LABEL]: 'automation',
              },
            },
            spec: {
              warmPoolRef: { name: poolName },
              lifecycle: {
                shutdownTime: new Date(this.clock.now() + TTL_MS).toISOString(),
                shutdownPolicy: 'Delete',
              },
            },
          },
        },
      );
      if (!ok(res)) throw await kubeError(res);
      options.onEvent?.({ kind: 'step', step: 'booting' });
      const { sandbox, ip } = await this.waitSandboxReady(
        claimName,
        options.signal,
      );
      sandboxName = sandbox.metadata.name;
      const token = await this.ensureAuthTokenSecret();
      client = this.makeClient(ip, token);
      await this.waitForHealth(client, options.signal);
      const creds = await this.stampTurnCredentials(
        client,
        sandboxName,
        ephemeralProfile,
        options.turnContext,
        options.signal,
      );
      brokerToken = creds.brokerToken;
      if (ephemeralProfile.workspace) {
        await prepareAgentWorkspace(
          client,
          ephemeralProfile.workspace,
          this.deps.skills?.(ephemeralProfile) ?? [],
          options.signal ?? new AbortController().signal,
        );
      }
      const envFor = (cwd: string) =>
        new SandboxdEnv({
          id: `sandboxd:${claimName}`,
          cwd,
          home: AGENT_HOME,
          getClient: async () => {
            if (!client || closed) throw new Error('ephemeral sandbox closed');
            return client;
          },
        });
      options.onEvent?.({
        kind: 'ready',
        sandbox: sandboxName,
        source: 'fresh',
      });
      return {
        sandboxName,
        env: envFor(WORKSPACE),
        envFor,
        close,
      };
    } catch (error) {
      await close();
      throw error;
    }
  }

  private disarmIdle(key: string): void {
    const timer = this.idle.get(key);
    if (timer) this.clock.cancel(timer);
    this.idle.delete(key);
  }

  private armIdle(ref: ThreadRef): void {
    const key = threadKey(ref);
    this.disarmIdle(key);
    const timer = this.clock.after(DEFAULT_IDLE_SUSPEND_MS, () => {
      void this.evict(key).catch((error) =>
        this.log.warn('idle suspend failed', { key, error: plain(error) }),
      );
    });
    this.idle.set(key, timer);
  }

  private async evict(key: string): Promise<boolean> {
    const handle = this.threads.get(key);
    if (!handle || handle.openTurns > 0 || handle.released) return false;
    return (await this.suspend(handle.ref)) === 'suspended';
  }

  async suspend(ref: ThreadRef): Promise<'suspended' | 'snapshotted' | 'none'> {
    const key = threadKey(ref);
    const handle = this.threads.get(key);
    if (handle && handle.openTurns > 0) {
      throw new SnapshotError(409, 'cannot suspend while a turn is running');
    }
    this.disarmIdle(key);
    const sandboxName = handle?.sandboxName;
    if (!sandboxName) {
      this.slots.release(key);
      return 'none';
    }
    await this.setOperatingMode(sandboxName, 'Suspended');
    handle?.client?.close();
    if (handle) handle.client = null;
    this.clients.delete(sandboxName);
    this.slots.release(key);
    await this.deps.threadStore?.patch(key, {
      sandbox: sandboxName,
      sandboxState: 'suspended',
    });
    handle?.hooks.onSandboxSuspended?.(sandboxName, null);
    this.deps.metrics?.teardown('suspended');
    return 'suspended';
  }

  async release(ref: ThreadRef, reason: TeardownReason): Promise<void> {
    const key = threadKey(ref);
    this.disarmIdle(key);
    const handle = this.threads.get(key);
    if (handle) handle.released = true;
    const claim = handle?.claimName ?? this.claimByKey.get(key) ?? null;
    if (
      handle?.sandboxName &&
      (reason === 'quiet' ||
        reason === 'suspended' ||
        reason === 'preempted') &&
      handle.profile.mode === 'interactive'
    ) {
      await this.suspend(ref).catch(() => {});
      this.threads.delete(key);
      return;
    }
    if (handle?.client) {
      handle.client.close();
      handle.client = null;
    }
    if (handle?.sandboxName) {
      this.clients.delete(handle.sandboxName);
      this.keyBySandbox.delete(handle.sandboxName);
    }
    if (claim) {
      await this.deleteClaim(claim);
      this.claimByKey.delete(key);
      this.sandboxByKey.delete(key);
    }
    this.slots.release(key);
    this.threads.delete(key);
    await this.deps.threadStore?.patch(key, {
      sandbox: null,
      sandboxState: 'none',
      activeSnapshotId: null,
    });
    handle?.hooks.onSandboxGone(reason);
    this.deps.metrics?.teardown(reason);
  }

  async captureSnapshot(
    _ref: ThreadRef,
    _opts?: {
      readonly label?: string | null;
      readonly trigger?: SnapshotTrigger;
      readonly kind?: SnapshotKind;
    },
  ): Promise<SnapshotRecord> {
    throw new SnapshotError(
      400,
      'Persistent volumes retain workspace state across suspend and resume',
    );
  }

  async restoreSnapshot(
    _ref: ThreadRef,
    _snapshotId: string,
  ): Promise<SnapshotRecord> {
    throw new SnapshotError(
      400,
      'Persistent volumes retain workspace state across suspend and resume',
    );
  }

  async deleteSnapshot(_ref: ThreadRef, _snapshotId: string): Promise<boolean> {
    return false;
  }

  async deleteThreadSnapshots(_key: string): Promise<void> {}

  async archiveIdleSuspended(): Promise<void> {}

  async sweepSnapshots(): Promise<void> {}

  async ensureSpares(): Promise<void> {
    const defaultId = this.deps.defaultProfile?.();
    const profile = defaultId ? this.deps.profiles?.get(defaultId) : undefined;
    if (!profile || this.deps.config.spares <= 0) return;
    await this.ensureTemplateAndPool(profile, this.deps.config.spares).catch(
      (error) =>
        this.log.warn('could not ensure warm pool', { error: plain(error) }),
    );
  }

  claimKeys(): ReadonlySet<string> {
    return new Set(this.claimByKey.keys());
  }

  hasStanding(key: string): boolean {
    return this.claimByKey.has(key) || this.threads.has(key);
  }

  async reconcile(extraLiveKeys?: ReadonlySet<string>): Promise<void> {
    const store = this.deps.threadStore;
    if (!store) return;
    const live = new Set(this.claimByKey.keys());
    for (const key of extraLiveKeys ?? []) live.add(key);
    const rows = await store.list({}).catch(() => []);
    for (const row of rows) {
      const state = row.sandboxState ?? (row.sandbox ? 'active' : 'none');
      if ((state === 'active' || state === 'suspended') && !live.has(row.key)) {
        await store
          .patch(row.key, {
            sandbox: null,
            sandboxState: 'none',
            activeSnapshotId: null,
            workspaceReset: row.workspaceReset ?? 'lost',
          })
          .catch(() => {});
      }
    }
  }

  async start(): Promise<readonly ThreadRef[]> {
    this.stopped = false;
    await this.ensureAuthTokenSecret().catch((error) =>
      this.log.warn('could not initialize sandboxd auth secret', {
        error: plain(error),
      }),
    );
    const claims = await this.deps.kube
      .json<KubeList<ClaimObj>>(
        `${EXTENSIONS_PATH}/namespaces/${this.namespace}/sandboxclaims`,
        { query: { labelSelector: 'app.kubernetes.io/part-of=mate' } },
      )
      .catch(() => ({ items: [] as ClaimObj[] }));
    for (const claim of claims.items) {
      const labels = claim.metadata.labels ?? {};
      const threadId = labels[THREAD_LABEL];
      const chat = labels[CHANNEL_LABEL];
      const surface = labels[SURFACE_LABEL] ?? 'web';
      if (threadId && chat) {
        const ref = {
          channel: surface as ThreadRef['channel'],
          chat,
          thread: threadId,
        };
        const key = threadKey(ref);
        this.claimByKey.set(key, claim.metadata.name);
        if (claim.status?.sandbox?.name) {
          this.sandboxByKey.set(key, claim.status.sandbox.name);
          this.keyBySandbox.set(claim.status.sandbox.name, key);
        }
        this.slots.register(key, (labels[LANE_LABEL] as Lane) ?? 'interactive');
      }
    }
    this.scheduleSweep();
    await this.ensureSpares().catch(() => {});
    this.log.info('sandboxd executor ready', {
      namespace: this.namespace,
      claims: claims.items.length,
    });
    return [];
  }

  private scheduleSweep(): void {
    if (this.sweepTimer) this.clock.cancel(this.sweepTimer);
    if (this.stopped) return;
    this.sweepTimer = this.clock.after(SWEEP_INTERVAL_MS, () => {
      this.scheduleSweep();
    });
  }

  async shutdown(): Promise<void> {
    this.stopped = true;
    if (this.sweepTimer) {
      this.clock.cancel(this.sweepTimer);
      this.sweepTimer = null;
    }
    for (const timer of this.idle.values()) this.clock.cancel(timer);
    this.idle.clear();
    for (const client of this.clients.values()) client.close();
    this.clients.clear();
    this.brokerTokens.clear();
  }

  capacityChanged(): void {
    this.slots.recheck();
  }

  async inventory(): Promise<SandboxInventoryItem[]> {
    const list = await this.deps.kube
      .json<KubeList<SandboxObj>>(
        `${SANDBOXES_PATH}/namespaces/${this.namespace}/sandboxes`,
        { query: { labelSelector: 'app.kubernetes.io/part-of=mate' } },
      )
      .catch(() => ({ items: [] as SandboxObj[] }));
    return list.items.map((sandbox) => {
      const labels = sandbox.metadata.labels ?? {};
      const podSpec = sandbox.spec?.podTemplate as
        | { spec?: { runtimeClassName?: string } }
        | undefined;
      const pvcs = sandbox.spec?.volumeClaimTemplates;
      return {
        name: sandbox.metadata.name,
        threadId: labels[THREAD_LABEL] ?? null,
        profile: labels[PROFILE_LABEL] ?? '',
        runtime: podSpec?.spec?.runtimeClassName ?? RUNC,
        ready: isReady(sandbox),
        ...(this.deps.clusterName ? { cluster: this.deps.clusterName } : {}),
        operatingMode:
          sandbox.spec?.operatingMode === 'Suspended' ? 'Suspended' : 'Running',
        storage: Array.isArray(pvcs) && pvcs.length > 0 ? 'pvc' : 'emptyDir',
      };
    });
  }
}

export { shellWords };
