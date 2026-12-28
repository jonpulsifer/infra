import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { prepareAgentWorkspace } from './agent-workspace.ts';
import { type ThreadRef, threadKey } from './channel.ts';
import { type Clock, type Handle, systemClock } from './clock.ts';
import type { SandboxConfig, SubstrateConfig } from './config.ts';
import { Credentials, KUBECONFIG_PATH, kubeAccount } from './credentials.ts';
import { ExecutorClient } from './executor.ts';
import {
  Epochs,
  ExecutorEnv,
  ExecutorLink,
  LeaseFailure,
} from './executor-env.ts';
import type { ExecStream, Kube } from './kube.ts';
import {
  AGENT_HOME,
  type EphemeralSandboxHandle,
  type EphemeralSandboxOptions,
  type ExecutorDropReason,
  type ExecutorInstruments,
  type OnMintStep,
  type TeardownReason,
  type ThreadExecutor,
  type ThreadExecutorHooks,
  type TokenSource,
  WORKSPACE,
} from './lease.ts';
import { type Log, plain } from './log.ts';
import type { Profile } from './profiles.ts';
import type { SandboxImage } from './sandbox-image.ts';
import {
  assertEphemeralCapacity,
  type LeaseDeps,
  type SandboxHandle,
  SandboxSlots,
  ThreadExecutorImpl,
} from './sandbox-lease.ts';
import type { PoolExecutor } from './sandbox-pools.ts';
import {
  AGENT_UID,
  bytesOf,
  cpuMillis,
  DEFAULT_SHAPE,
  gitEnv,
  type SandboxShape,
} from './sandbox-shape.ts';
import {
  type SandboxInventoryItem,
  SnapshotError,
  sandboxNameFor,
  subagentSandboxName,
} from './sandboxes.ts';
import type { KthxSitesClient } from './site-tools.ts';
import type { Skill } from './skills.ts';
import type {
  SnapshotKind,
  SnapshotRecord,
  SnapshotTrigger,
} from './snapshot-store.ts';
import {
  ACTOR_STATE,
  type ActorRecord,
  type ActorTemplateSpec,
  DURABILITY_MODE_ASYNCHRONOUS,
  type EgressRuleSpec,
  GOLDEN_SNAPSHOT_MODE_DISABLED,
  GRPC_STATUS,
  SNAPSHOT_FIDELITY_MEMORY,
  SubstrateApiError,
  type SubstrateClient,
} from './substrate-api.ts';
import {
  openSubstrateTunnel,
  type SubstrateTunnelOptions,
} from './substrate-tunnel.ts';
import type { ThreadStore } from './thread-store.ts';
import { follyWifi } from './unifi-report.ts';

const CHECKOUT_DEPTH = 50;
const CHECKOUT_TIMEOUT_MS = 120_000;
const SWEEP_INTERVAL_MS = 5 * 60_000;
const READER_NETWORK = 'mate-sandbox-reader';
const KUBECONFIG_FILE = `${AGENT_HOME}/${KUBECONFIG_PATH}`;

function shortRand(): string {
  return randomBytes(4).toString('hex');
}

function shortHash(value: string, length = 16): string {
  return createHash('sha256').update(value).digest('hex').slice(0, length);
}

function urlEndpoint(
  raw: string | null | undefined,
): { host: string; port: number; scheme: 'http' | 'https' } | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const scheme = url.protocol === 'https:' ? 'https' : 'http';
    const port = url.port
      ? Number.parseInt(url.port, 10)
      : scheme === 'https'
        ? 443
        : 80;
    if (!url.hostname || !Number.isInteger(port) || port < 1 || port > 65535) {
      return null;
    }
    return { host: url.hostname.toLowerCase(), port, scheme };
  } catch {
    return null;
  }
}

export function buildEgressRules(
  config: SandboxConfig,
  profile: Profile,
): EgressRuleSpec[] {
  const reader = profile.sandbox.network === READER_NETWORK;
  const groups = new Map<
    string,
    {
      kind: 'http' | 'https' | 'tls_passthrough';
      port: number;
      hosts: Set<string>;
    }
  >();
  const claimed = new Set<string>();
  const add = (
    kind: 'http' | 'https' | 'tls_passthrough',
    host: string,
    port: number,
  ) => {
    const normalized = host.trim().toLowerCase();
    if (!normalized) return;
    if (kind === 'http' && port === 80 && !reader && normalized !== '*') return;
    if (
      kind === 'tls_passthrough' &&
      port === 443 &&
      !reader &&
      normalized !== '*'
    ) {
      return;
    }
    const tieKey = `${normalized}:${port}`;
    if (claimed.has(tieKey)) return;
    claimed.add(tieKey);
    const groupKey = `${kind}:${port}`;
    let group = groups.get(groupKey);
    if (!group) {
      group = { kind, port, hosts: new Set() };
      groups.set(groupKey, group);
    }
    group.hosts.add(normalized);
  };

  if (!reader) {
    add('http', '*', 80);
    add('tls_passthrough', '*', 443);
  }

  const mirror = urlEndpoint(config.checkoutMirror);
  if (mirror) {
    add(
      mirror.scheme === 'https' ? 'tls_passthrough' : 'http',
      mirror.host,
      mirror.port,
    );
  }
  const npm = urlEndpoint(config.cache?.npmRegistry);
  if (npm) {
    add(
      npm.scheme === 'https' ? 'tls_passthrough' : 'http',
      npm.host,
      npm.port,
    );
  }
  const turboRo = urlEndpoint(config.cache?.turboReadOnlyApi);
  if (turboRo) {
    add(
      turboRo.scheme === 'https' ? 'tls_passthrough' : 'http',
      turboRo.host,
      turboRo.port,
    );
  }
  if (!reader) {
    const turboRw = urlEndpoint(config.cache?.turboApi);
    if (turboRw) {
      add(
        turboRw.scheme === 'https' ? 'tls_passthrough' : 'http',
        turboRw.host,
        turboRw.port,
      );
    }
    for (const raw of [
      config.kthx.origin,
      config.kthx.apiUrl,
      config.switchboard?.url,
    ]) {
      const ep = urlEndpoint(raw);
      if (ep) {
        add(
          ep.scheme === 'https' ? 'tls_passthrough' : 'http',
          ep.host,
          ep.port,
        );
      }
    }
  }

  add('tls_passthrough', 'github.com', 443);
  add('tls_passthrough', 'kubernetes.default.svc', 443);
  add('tls_passthrough', 'folly.lolwtf.ca', 6443);

  for (const extra of config.substrate?.extraEgressHosts ?? []) {
    const match = /^([a-z0-9.*-]+)(?::(\d{1,5}))?$/i.exec(extra.trim());
    if (!match) continue;
    const host = match[1]!;
    const port = match[2] ? Number.parseInt(match[2], 10) : 443;
    if (port >= 1 && port <= 65535) add('tls_passthrough', host, port);
  }

  return [...groups.values()]
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.port - b.port)
    .map((group) => ({
      kind: group.kind,
      hostnames: [...group.hosts].sort(),
      ports: { numbers: [group.port] },
    }));
}

function actorCacheEnv(
  config: SandboxConfig,
  profile: Profile,
): { name: string; value: string }[] {
  const cache = config.cache;
  const turboApi =
    profile.sandbox.network === 'mate-sandbox'
      ? (cache?.turboApi ?? null)
      : (cache?.turboReadOnlyApi ?? null);
  return [
    { name: 'BUN_INSTALL_CACHE_DIR', value: `${WORKSPACE}/.cache/bun` },
    { name: 'TURBO_TELEMETRY_DISABLED', value: '1' },
    ...(cache?.npmRegistry
      ? [{ name: 'NPM_CONFIG_REGISTRY', value: cache.npmRegistry }]
      : []),
    ...(turboApi
      ? [
          { name: 'TURBO_API', value: turboApi },
          { name: 'TURBO_TEAM', value: cache?.turboTeam ?? 'infra' },
          { name: 'TURBO_TOKEN', value: cache?.turboToken ?? 'crew-local' },
        ]
      : []),
  ];
}

export function buildActorTemplate(opts: {
  readonly substrate: SubstrateConfig;
  readonly config: SandboxConfig;
  readonly image: string;
  readonly profile: Profile;
  readonly shape: SandboxShape;
  readonly workerPool?: string;
}): ActorTemplateSpec {
  const { substrate, config, image, profile, shape } = opts;
  const workerPool = opts.workerPool ?? substrate.workerPool;
  const { grants } = profile;
  const env = [
    ...(config.kthx.origin
      ? [{ name: 'KTHX_ORIGIN', value: config.kthx.origin }]
      : []),
    ...(config.kthx.apiUrl
      ? [{ name: 'KTHX_API_URL', value: config.kthx.apiUrl }]
      : []),
    ...gitEnv(config.github && grants.github, Boolean(profile.workspace)),
    ...(kubeAccount(config, grants.kube)
      ? [{ name: 'KUBECONFIG', value: KUBECONFIG_FILE }]
      : []),
    ...actorCacheEnv(config, profile),
  ].sort((a, b) => a.name.localeCompare(b.name));
  const limits = {
    cpuMillicores: cpuMillis(shape.cpuLimit ?? '2'),
    memoryBytes: bytesOf(shape.memoryLimit),
  };
  const body = {
    workerSelector: { 'ate.dev/worker-pool': workerPool },
    containers: [
      {
        name: 'harness',
        image,
        command: [
          '/usr/bin/tini',
          '--',
          '/usr/local/bin/mate-hands',
          '--serve',
          '--port',
          String(substrate.actorPort),
          '--health-port',
          String(substrate.healthPort),
        ],
        env,
        wakeupProbe: {
          path: '/healthz',
          port: substrate.healthPort,
          timeoutSeconds: 30,
        },
        volumeMounts: [
          { name: 'home', mountPath: AGENT_HOME },
          { name: 'workspace', mountPath: WORKSPACE },
        ],
        securityContext: { runAsUser: AGENT_UID, runAsGroup: AGENT_UID },
        limits,
      },
    ],
    volumes: [
      { name: 'home', durableDir: true as const },
      { name: 'workspace', durableDir: true as const },
    ],
    snapshotConfig: {
      preferredFidelity: SNAPSHOT_FIDELITY_MEMORY,
      goldenSnapshotMode: GOLDEN_SNAPSHOT_MODE_DISABLED,
    },
    limits,
  };
  const hash = shortHash(JSON.stringify(body), 16);
  return {
    atespace: substrate.atespace,
    name: `tpl-${hash}`,
    ...body,
  };
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export interface SubstrateExecutorDeps {
  readonly substrate: SubstrateClient;
  readonly substrateConfig: SubstrateConfig;
  readonly kube: Kube;
  readonly config: SandboxConfig;
  readonly image: SandboxImage;
  readonly clusterName?: string;
  readonly pendingWake?: (key: string) => Promise<boolean>;
  readonly capacity?: () => number | null;
  readonly shape?: () => SandboxShape;
  readonly skills?: (profile: Profile) => readonly Skill[];
  readonly log: Log;
  readonly clock?: Clock;
  readonly metrics?: ExecutorInstruments;
  readonly threadStore?: ThreadStore;
  readonly onDetachedSnapshot?: (key: string, id: string | null) => void;
  readonly checkpoint?: (key: string, text: string) => Promise<void>;
  readonly githubApp?: TokenSource | null;
  readonly kthxSites?: KthxSitesClient | null;
  readonly kthxApiUrl?: string | null;
  readonly credentialTtlMs?: number;
  readonly githubAllowedRepos?: readonly string[];
  readonly clusterCa?: string | null;
  readonly sshKey?: string | null;
  readonly talosconfig?: string | null;
  readonly maxSubagentSandboxes?: number;
  readonly openTunnel?: (opts: SubstrateTunnelOptions) => Promise<ExecStream>;
  readonly epochs?: Epochs;
}

export class SubstrateExecutor implements PoolExecutor {
  private readonly threads = new Map<string, ThreadExecutorImpl>();
  private readonly actorByThread = new Map<string, string>();
  private readonly threadByActor = new Map<string, ThreadRef>();
  private readonly poolByActor = new Map<string, string>();
  private readonly liveKeys = new Set<string>();
  private readonly ensuredTemplates = new Set<string>();
  private readonly activeEphemeralNames = new Set<string>();
  private readonly pressureEvictions = new Map<string, Promise<boolean>>();
  private readonly ephemerals = new Set<{
    parentKey: string;
    close(): Promise<void>;
  }>();
  private readonly slots: SandboxSlots;
  private readonly credentials: Credentials;
  private readonly idle = new Map<string, Handle>();
  private readonly releasing = new Set<Promise<void>>();
  private readonly suspending = new Map<
    string,
    Promise<'suspended' | 'snapshotted' | 'none'>
  >();
  private sweepTimer: Handle | null = null;
  private stopped = false;
  private readonly clock: Clock;
  private readonly epochs: Epochs;
  private readonly leaseDeps: LeaseDeps;
  private readonly openTunnel: (
    opts: SubstrateTunnelOptions,
  ) => Promise<ExecStream>;

  constructor(private readonly deps: SubstrateExecutorDeps) {
    this.clock = deps.clock ?? systemClock;
    this.epochs = deps.epochs ?? new Epochs();
    this.openTunnel = deps.openTunnel ?? openSubstrateTunnel;
    this.slots = new SandboxSlots({
      capacity: () => deps.capacity?.() ?? null,
      clock: this.clock,
      log: deps.log,
      metrics: deps.metrics,
      evict: (key, wanted) => this.evict(key, wanted),
    });
    const { vault } = deps.config;
    const tokenFile = vault?.connectTokenFile;
    this.credentials = new Credentials({
      wifi:
        vault && tokenFile
          ? follyWifi(vault, () => Bun.file(tokenFile).text())
          : undefined,
      kube: deps.kube,
      namespace: deps.config.namespace ?? deps.kube.namespace,
      blank: async () => {},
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
      home: AGENT_HOME,
    });
    this.leaseDeps = {
      idle: (thread) => {
        if (
          thread.profile.mode === 'interactive' &&
          this.slots.holds(thread.key)
        )
          this.armIdle(thread.ref);
      },
      pendingSuspend: (key) => this.suspending.get(key),
      skills: deps.skills,
      log: deps.log,
      clock: this.clock,
      metrics: deps.metrics,
      slots: this.slots,
      credentials: this.credentials,
      workspace: WORKSPACE,
      home: AGENT_HOME,
      acquire: (ref, profile, onStep) => this.acquire(ref, profile, onStep),
      find: (ref, profile) => this.findReady(ref, profile),
      link: (handle) => this.link(handle),
      slide: async () => {},
      lose: (claim) => this.deleteActorQuietly(claim.name),
      discard: (claim) => this.deleteActorQuietly(claim.name),
    };
  }

  private get atespace(): string {
    return this.deps.substrateConfig.atespace;
  }

  private shape(): SandboxShape {
    return this.deps.shape?.() ?? DEFAULT_SHAPE;
  }

  private workerPoolFor(profile: Profile): string {
    const cfg = this.deps.substrateConfig;
    const requested = profile.sandbox.pool?.trim();
    if (
      requested &&
      cfg.adminWorkerPool &&
      (requested === 'admin' || requested === cfg.adminWorkerPool)
    ) {
      return cfg.adminWorkerPool;
    }
    if (
      requested &&
      cfg.heavyWorkerPool &&
      (requested === 'heavy' || requested === cfg.heavyWorkerPool)
    ) {
      return cfg.heavyWorkerPool;
    }
    return cfg.workerPool;
  }

  private shapeFor(pool: string): SandboxShape {
    const base = this.shape();
    const override = this.deps.substrateConfig.poolShapes?.[pool];
    if (!override) return base;
    const cpuLimit = override.cpuLimit ?? base.cpuLimit;
    const memoryLimit = override.memoryLimit ?? base.memoryLimit;
    const cpuRequest =
      cpuLimit !== null && cpuMillis(base.cpuRequest) > cpuMillis(cpuLimit)
        ? cpuLimit
        : base.cpuRequest;
    const memoryRequest =
      bytesOf(base.memoryRequest) > bytesOf(memoryLimit)
        ? memoryLimit
        : base.memoryRequest;
    return { ...base, cpuRequest, cpuLimit, memoryRequest, memoryLimit };
  }

  private runtimeLabel(pool?: string): string {
    if (pool) {
      const override =
        this.deps.substrateConfig.poolShapes?.[pool]?.sandboxClass;
      if (override) return override;
    }
    return this.deps.substrateConfig.sandboxClass ?? 'gvisor';
  }

  private isThreadBusy(key: string): boolean {
    const thread = this.threads.get(key);
    return Boolean(thread?.openLease || thread?.busy);
  }

  private link(handle: SandboxHandle): ExecutorLink {
    const cfg = this.deps.substrateConfig;
    return new ExecutorLink({
      log: this.deps.log,
      clock: this.clock,
      metrics: this.deps.metrics,
      cwd: WORKSPACE,
      expectHome: AGENT_HOME,
      epochs: this.epochs,
      locate: async () => ({ sandbox: handle.sandbox, pod: handle.pod }),
      openExec: (target, command) =>
        this.openTunnel({
          routerAddr: cfg.routerAddr,
          caFile: cfg.caFile,
          clientBundleFile: cfg.clientBundleFile,
          atespace: cfg.atespace,
          actor: target.sandbox,
          port: cfg.actorPort,
          init: {
            epoch: command.epoch,
            cwd: command.cwd,
            ...(command.watchdogMs ? { watchdogMs: command.watchdogMs } : {}),
          },
        }),
    });
  }

  private toHandle(
    actor: ActorRecord,
    source: SandboxHandle['source'],
  ): SandboxHandle {
    const name = actor.metadata.name;
    const uid = actor.metadata.uid ?? name;
    const pod = actor.assignment?.workerPod ?? name;
    const podUid = actor.assignment?.workerPodUid ?? uid;
    const actorPool =
      actor.workerSelector?.['ate.dev/worker-pool'] ??
      this.poolByActor.get(name) ??
      this.deps.substrateConfig.workerPool;
    return {
      sandbox: name,
      pod,
      podUid,
      claim: { name, uid },
      source,
      shape: `${this.runtimeLabel(actorPool)}/${this.shapeFor(actorPool).cpuLimit ?? '2'}`,
    };
  }

  private async ensureTemplate(
    profile: Profile,
    workerPool = this.workerPoolFor(profile),
    shape = this.shapeFor(workerPool),
  ): Promise<ActorTemplateSpec> {
    const image = await this.deps.image();
    const spec = buildActorTemplate({
      substrate: this.deps.substrateConfig,
      config: this.deps.config,
      image,
      profile,
      shape,
      workerPool,
    });
    if (!this.ensuredTemplates.has(spec.name)) {
      await this.deps.substrate.ensureActorTemplate(spec);
      this.ensuredTemplates.add(spec.name);
    }
    return spec;
  }

  private async checkoutFreshActor(
    actor: ActorRecord,
    signal?: AbortSignal,
  ): Promise<void> {
    const cfg = this.deps.substrateConfig;
    const epoch = this.epochs.next(this.clock.now());
    const stream = await this.openTunnel({
      routerAddr: cfg.routerAddr,
      caFile: cfg.caFile,
      clientBundleFile: cfg.clientBundleFile,
      atespace: cfg.atespace,
      actor: actor.metadata.name,
      port: cfg.actorPort,
      init: { epoch, cwd: WORKSPACE },
    });
    const client = await ExecutorClient.connect(stream, {
      epoch,
      log: this.deps.log,
      clock: this.clock,
      fields: { sandbox: actor.metadata.name, step: 'checkout' },
    }).catch(async (error) => {
      stream.close();
      throw error;
    });
    const marker = `${WORKSPACE}/.git/mate-checkout-complete`;
    try {
      const done = await client.call('exists', { path: marker }, { signal });
      if (done) return;
      const mirror = this.deps.config.checkoutMirror ?? '';
      const repo = this.deps.config.checkoutRepo;
      const ref = this.deps.config.checkoutRef;
      const script = [
        'set -e',
        `if [ -f ${shellQuote(marker)} ]; then exit 0; fi`,
        `if [ -n ${shellQuote(mirror)} ]; then`,
        `  if timeout 60 git clone --depth ${CHECKOUT_DEPTH} --branch ${shellQuote(ref)} ${shellQuote(mirror)} ${WORKSPACE}; then`,
        `    git -C ${WORKSPACE} remote set-url origin ${shellQuote(repo)}`,
        `    : > ${shellQuote(marker)}`,
        '    exit 0',
        '  fi',
        'fi',
        `git clone --depth ${CHECKOUT_DEPTH} --branch ${shellQuote(ref)} ${shellQuote(repo)} ${WORKSPACE}`,
        `: > ${shellQuote(marker)}`,
      ].join('\n');
      const result = await client.call(
        'exec',
        {
          command: script,
          cwd: AGENT_HOME,
          timeout: Math.floor(CHECKOUT_TIMEOUT_MS / 1000),
          capture: { limits: { maxBytes: 16_384, maxLines: 200 } },
        },
        { signal },
      );
      if (result.exitCode !== 0) {
        throw new Error(`fresh actor checkout exited ${result.exitCode}`);
      }
    } finally {
      await client.close();
    }
  }

  private async existingActorName(key: string): Promise<string | null> {
    const cached = this.actorByThread.get(key);
    if (cached) return cached;
    const row = await this.deps.threadStore?.get(key).catch(() => undefined);
    if (row?.sandbox) {
      this.actorByThread.set(key, row.sandbox);
      this.threadByActor.set(row.sandbox, row.ref);
      return row.sandbox;
    }
    return null;
  }

  private async acquire(
    ref: ThreadRef,
    profile: Profile,
    onStep: OnMintStep,
  ): Promise<SandboxHandle> {
    const key = threadKey(ref);
    this.disarmIdle(key);
    await this.suspending.get(key)?.catch(() => {});
    const pool = this.workerPoolFor(profile);
    const known = await this.existingActorName(key);
    if (known) {
      let existing = await this.deps.substrate.getActor(this.atespace, known);
      if (existing) {
        const existingPool =
          existing.workerSelector?.['ate.dev/worker-pool'] ??
          this.poolByActor.get(known) ??
          pool;
        this.poolByActor.set(known, existingPool);
        if (existing.state === ACTOR_STATE.SUSPENDING) {
          const settled = await this.finishSuspending(key, known).catch(
            async (error) => {
              this.deps.log.warn('could not finish suspending actor', {
                actor: known,
                error: plain(error),
              });
              await this.deleteActorQuietly(known);
              return null;
            },
          );
          if (settled === 'suspended') {
            existing = await this.deps.substrate.getActor(this.atespace, known);
          } else {
            existing = null;
          }
        }
        if (existing && existing.state === ACTOR_STATE.RUNNING) {
          onStep('reusing');
          this.liveKeys.add(key);
          return this.toHandle(existing, 'reused');
        }
        if (
          existing &&
          (existing.state === ACTOR_STATE.SUSPENDED ||
            existing.state === ACTOR_STATE.RESUMING)
        ) {
          if (
            existing.state === ACTOR_STATE.SUSPENDED &&
            existing.snapshotSandboxClass &&
            existing.snapshotSandboxClass !== this.runtimeLabel(existingPool)
          ) {
            await this.deleteActorQuietly(known);
            await this.checkpoint(key, '🔄 Sandbox rebuilt for runtime update');
          } else {
            onStep('resuming');
            const resumed = await this.place(known, existingPool).catch(
              (error) => {
                this.slots.release(key);
                throw error;
              },
            );
            this.liveKeys.add(key);
            await this.deps.threadStore?.patch(key, {
              sandbox: known,
              sandboxState: 'active',
              activeSnapshotId: null,
              workspaceReset: null,
            });
            this.deps.metrics?.snapshotOp?.('resume', 'ok');
            await this.checkpoint(key, '💤 Sandbox resumed');
            return this.toHandle(resumed.actor, 'reused');
          }
        }
        if (
          existing &&
          (existing.state === ACTOR_STATE.CRASHED ||
            existing.state === ACTOR_STATE.DELETING)
        ) {
          await this.deleteActorQuietly(known);
        }
      }
      this.actorByThread.delete(key);
      this.threadByActor.delete(known);
      this.poolByActor.delete(known);
    }

    onStep('creating');
    const template = await this.ensureTemplate(
      profile,
      pool,
      this.shapeFor(pool),
    );
    const name = `${sandboxNameFor(ref, profile)}-${shortRand()}`;
    await this.deps.substrate.createActor({
      atespace: this.atespace,
      name,
      template: template.name,
      workerSelector: {
        'ate.dev/worker-pool': pool,
      },
    });
    this.poolByActor.set(name, pool);
    const rules = buildEgressRules(this.deps.config, profile);
    await this.deps.substrate.setActorEgressPolicy(this.atespace, name, rules);
    onStep('booting');
    const { actor } = await this.place(name, pool).catch(async (error) => {
      await this.deleteActorQuietly(name);
      throw error;
    });
    this.actorByThread.set(key, name);
    this.threadByActor.set(name, ref);
    this.liveKeys.add(key);
    await this.deps.threadStore?.patch(key, {
      sandbox: name,
      sandboxState: 'active',
      activeSnapshotId: null,
      workspaceReset: null,
    });
    if (!profile.workspace) {
      await this.checkoutFreshActor(actor);
    }
    return this.toHandle(actor, 'fresh');
  }

  private async findReady(
    ref: ThreadRef,
    _profile: Profile,
  ): Promise<SandboxHandle | null> {
    const key = threadKey(ref);
    await this.suspending.get(key)?.catch(() => {});
    const name = await this.existingActorName(key);
    if (!name) return null;
    const actor = await this.deps.substrate.getActor(this.atespace, name);
    if (!actor || actor.state !== ACTOR_STATE.RUNNING) return null;
    return this.toHandle(actor, 'reused');
  }

  private async deleteActorQuietly(name: string): Promise<void> {
    await this.deps.substrate
      .deleteActor(this.atespace, name)
      .catch((error: unknown) => {
        this.deps.log.warn('could not delete substrate actor', {
          actor: name,
          error: plain(error),
        });
      });
    this.poolByActor.delete(name);
    const ref = this.threadByActor.get(name);
    if (ref) {
      const key = threadKey(ref);
      if (this.actorByThread.get(key) === name) {
        this.actorByThread.delete(key);
        this.liveKeys.delete(key);
      }
      this.threadByActor.delete(name);
    }
  }

  private disarmIdle(key: string) {
    const timer = this.idle.get(key);
    if (timer) this.clock.cancel(timer);
    this.idle.delete(key);
  }

  private armIdle(ref: ThreadRef, checkWake = true) {
    const key = threadKey(ref);
    this.disarmIdle(key);
    const expire = () => {
      if (this.idle.get(key) !== timer) return;
      void this.evict(key, () => true).catch((error) =>
        this.deps.log.warn('idle suspension failed', {
          key,
          error: plain(error),
        }),
      );
    };
    const timer = this.clock.after(7 * 60_000, expire);
    this.idle.set(key, timer);
    if (checkWake)
      void this.deps
        .pendingWake?.(key)
        .then((pending) => {
          if (pending) expire();
        })
        .catch((error) =>
          this.deps.log.warn('wake lookup failed', {
            key,
            error: plain(error),
          }),
        );
  }

  private isNoRoomError(error: unknown): boolean {
    return (
      error instanceof SubstrateApiError &&
      error.code === GRPC_STATUS.RESOURCE_EXHAUSTED &&
      /no worker has room for the actor/i.test(error.message)
    );
  }

  private pickIdleVictim(
    pool: string,
    tried: ReadonlySet<string>,
  ): string | null {
    let fallback: string | null = null;
    for (const key of this.idle.keys()) {
      if (tried.has(key)) continue;
      const actorName = this.actorByThread.get(key);
      const actorPool = actorName ? this.poolByActor.get(actorName) : undefined;
      if (actorPool === pool) return key;
      if (actorPool === undefined && fallback === null) fallback = key;
    }
    return fallback;
  }

  private async place(
    name: string,
    pool = this.deps.substrateConfig.workerPool,
  ) {
    const resume = () => this.deps.substrate.resumeActor(this.atespace, name);
    const tried = new Set<string>();
    while (true) {
      try {
        return await resume();
      } catch (error) {
        if (!this.isNoRoomError(error)) throw error;
        const inflight = this.pressureEvictions.get(pool);
        if (inflight) {
          await inflight.catch(() => false);
          continue;
        }
        const victim = this.pickIdleVictim(pool, tried);
        if (!victim) throw error;
        tried.add(victim);
        const task = this.evict(victim, () => true);
        this.pressureEvictions.set(pool, task);
        try {
          await task;
        } finally {
          if (this.pressureEvictions.get(pool) === task) {
            this.pressureEvictions.delete(pool);
          }
        }
      }
    }
  }

  private async evict(key: string, wanted: () => boolean): Promise<boolean> {
    if (
      !wanted() ||
      this.isThreadBusy(key) ||
      this.suspending.has(key) ||
      !this.slots.holds(key)
    )
      return false;
    const thread = this.threads.get(key);
    if (thread && (thread.released || thread.profile.mode !== 'interactive'))
      return false;
    const ref =
      thread?.ref ?? this.threadByActor.get(this.actorByThread.get(key) ?? '');
    return !!ref && (await this.suspend(ref)) === 'suspended';
  }

  private async checkpoint(
    key: string,
    label: string,
    reason?: string,
  ): Promise<void> {
    if (!key.startsWith('web:') || !this.deps.checkpoint) return;
    const text = reason ? `${label}\n${reason}` : label;
    await this.deps.checkpoint(key, text).catch(() => {});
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
    const existing = this.actorByThread.get(key) ?? null;
    const made = new ThreadExecutorImpl(
      ref,
      key,
      hooks,
      this.leaseDeps,
      profile,
      existing,
    );
    this.threads.set(key, made);
    return made;
  }

  async ephemeralSandbox(
    options: EphemeralSandboxOptions,
  ): Promise<EphemeralSandboxHandle> {
    const parentKey = threadKey(options.parentRef);
    assertEphemeralCapacity(
      this.ephemerals,
      parentKey,
      this.deps.maxSubagentSandboxes,
    );
    const ephemeralProfile: Profile = {
      ...options.profile,
      mode: 'job',
      sandbox: { ...options.profile.sandbox, spares: false },
    };
    const name = `${subagentSandboxName(parentKey, options.subagentId)}-${shortRand()}`;
    const pool = this.workerPoolFor(ephemeralProfile);
    const creds = this.credentials.turn(ephemeralProfile, options.turnContext);
    let created = false;
    let closed = false;
    let link: ExecutorLink | null = null;
    const cleanup = async () => {
      if (closed) return;
      closed = true;
      this.ephemerals.delete(entry);
      this.activeEphemeralNames.delete(name);
      creds.seal();
      link?.seal();
      await creds.revoke().catch(() => {});
      await link?.close().catch(() => {});
      if (created) await this.deleteActorQuietly(name);
    };
    const entry = { parentKey, close: cleanup };
    this.ephemerals.add(entry);
    this.activeEphemeralNames.add(name);
    try {
      if (options.signal?.aborted) {
        throw options.signal.reason ?? new Error('aborted');
      }
      options.onEvent?.({ kind: 'step', step: 'creating' });
      const template = await this.ensureTemplate(
        ephemeralProfile,
        pool,
        this.shapeFor(pool),
      );
      await this.deps.substrate.createActor({
        atespace: this.atespace,
        name,
        template: template.name,
        workerSelector: {
          'ate.dev/worker-pool': pool,
        },
      });
      this.poolByActor.set(name, pool);
      created = true;
      await this.deps.substrate.setActorEgressPolicy(
        this.atespace,
        name,
        buildEgressRules(this.deps.config, ephemeralProfile),
      );
      options.onEvent?.({ kind: 'step', step: 'booting' });
      const { actor } = await this.place(name, pool);
      if (!ephemeralProfile.workspace) {
        await this.checkoutFreshActor(actor, options.signal);
      }
      const handle = this.toHandle(actor, 'fresh');
      options.onEvent?.({ kind: 'connecting' });
      link = this.link(handle);
      const client = await link.get(options.signal);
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
          home: AGENT_HOME,
          clock: this.clock,
          metrics: this.deps.metrics,
          lease: () => lease,
        });
      return {
        sandboxName: handle.sandbox,
        env: envFor(WORKSPACE),
        envFor,
        close: cleanup,
      };
    } catch (error) {
      await cleanup();
      throw error;
    }
  }

  async suspend(ref: ThreadRef): Promise<'suspended' | 'snapshotted' | 'none'> {
    const key = threadKey(ref);
    if (this.isThreadBusy(key)) {
      throw new SnapshotError(409, 'cannot suspend while a turn is running');
    }
    const pending = this.suspending.get(key);
    if (pending) return pending;
    this.disarmIdle(key);
    const task = this.suspendActorForThread(key);
    this.suspending.set(key, task);
    try {
      return await task;
    } catch (error) {
      if (this.slots.holds(key)) this.armIdle(ref, false);
      throw error;
    } finally {
      this.suspending.delete(key);
    }
  }

  private finishSuspending(
    key: string,
    name: string,
    opts?: {
      readonly emitCheckpoint?: boolean;
      readonly teardownReason?: TeardownReason;
    },
  ): Promise<'suspended' | 'snapshotted' | 'none'> {
    const existing = this.suspending.get(key);
    if (existing) return existing;
    const task = this.completeSuspending(key, name, opts);
    this.suspending.set(key, task);
    return task.finally(() => {
      if (this.suspending.get(key) === task) this.suspending.delete(key);
    });
  }

  private async completeSuspending(
    key: string,
    name: string,
    opts?: {
      readonly emitCheckpoint?: boolean;
      readonly teardownReason?: TeardownReason;
    },
  ): Promise<'suspended' | 'none'> {
    await this.deps.substrate.suspendActor(this.atespace, name, {
      mode: DURABILITY_MODE_ASYNCHRONOUS,
    });
    await this.deps.threadStore?.patch(key, {
      sandbox: name,
      sandboxState: 'suspended',
      workspaceReset: null,
    });
    const thread = this.threads.get(key);
    thread?.tell((hooks) => hooks.onSandboxSuspended?.(name, null));
    this.slots.release(key);
    this.deps.metrics?.snapshotOp?.('suspend', 'ok');
    this.deps.metrics?.teardown(opts?.teardownReason ?? 'suspended');
    if (opts?.emitCheckpoint ?? true) {
      await this.checkpoint(key, '💤 Sandbox suspended');
    }
    return 'suspended';
  }

  private async suspendActorForThread(
    key: string,
    opts?: {
      readonly emitCheckpoint?: boolean;
      readonly teardownReason?: TeardownReason;
    },
  ): Promise<'suspended' | 'none'> {
    const name = await this.existingActorName(key);
    if (!name) {
      this.slots.release(key);
      return 'none';
    }
    const actor = await this.deps.substrate.getActor(this.atespace, name);
    if (!actor) {
      this.actorByThread.delete(key);
      this.threadByActor.delete(name);
      this.poolByActor.delete(name);
      this.liveKeys.delete(key);
      this.slots.release(key);
      return 'none';
    }
    if (actor.state === ACTOR_STATE.SUSPENDED) {
      this.slots.release(key);
      return 'suspended';
    }
    if (
      actor.state === ACTOR_STATE.CRASHED ||
      actor.state === ACTOR_STATE.DELETING
    ) {
      await this.deleteActorQuietly(name);
      await this.deps.threadStore?.patch(key, {
        sandbox: null,
        sandboxState: 'none',
        activeSnapshotId: null,
      });
      this.slots.release(key);
      return 'none';
    }
    return this.completeSuspending(key, name, opts);
  }

  release(ref: ThreadRef, reason: TeardownReason): Promise<void> {
    const task = this.releaseInternal(ref, reason);
    this.releasing.add(task);
    return task.finally(() => {
      this.releasing.delete(task);
    });
  }

  private async releaseInternal(
    ref: ThreadRef,
    reason: TeardownReason,
  ): Promise<void> {
    const key = threadKey(ref);
    const thread = this.threads.get(key);
    if (thread) thread.released = true;
    try {
      this.disarmIdle(key);
      await this.suspending.get(key)?.catch(() => {});
      this.disarmIdle(key);
      await thread?.openLease?.abandon();
      const name = await this.existingActorName(key);
      const canPreserve =
        (reason === 'quiet' ||
          reason === 'suspended' ||
          reason === 'preempted') &&
        (thread == null || thread.profile.mode === 'interactive');
      if (name && canPreserve) {
        const actor = await this.deps.substrate.getActor(this.atespace, name);
        if (actor?.state === ACTOR_STATE.SUSPENDED) {
          this.slots.release(key);
          this.threads.delete(key);
          return;
        }
        if (
          actor &&
          (actor.state === ACTOR_STATE.RUNNING ||
            actor.state === ACTOR_STATE.SUSPENDING)
        ) {
          await this.finishSuspending(key, name, {
            emitCheckpoint: false,
            teardownReason: reason,
          });
          this.threads.delete(key);
          return;
        }
      }
      if (name) {
        await this.deleteActorQuietly(name);
        await this.deps.threadStore?.patch(key, {
          sandbox: null,
          sandboxState: 'none',
          activeSnapshotId: null,
        });
      }
      this.slots.release(key);
      this.threads.delete(key);
      if (name) {
        thread?.tell((hooks) => hooks.onSandboxGone(reason));
        this.deps.metrics?.teardown(reason);
      }
    } catch (error) {
      if (thread) thread.released = false;
      this.deps.log.warn('could not release substrate actor', {
        thread: key,
        reason,
        error: plain(error),
      });
    }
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
      'Substrate manages snapshots automatically on suspend',
    );
  }

  async restoreSnapshot(
    _ref: ThreadRef,
    _snapshotId: string,
  ): Promise<SnapshotRecord> {
    throw new SnapshotError(
      400,
      'Substrate manages snapshots automatically on suspend',
    );
  }

  async deleteSnapshot(_ref: ThreadRef, _snapshotId: string): Promise<boolean> {
    throw new SnapshotError(
      400,
      'Substrate manages snapshots automatically on suspend',
    );
  }

  async deleteThreadSnapshots(_key: string): Promise<void> {}

  async archiveIdleSuspended(): Promise<void> {}

  async sweepSnapshots(): Promise<void> {}

  async ensureSpares(): Promise<void> {}

  claimKeys(): ReadonlySet<string> {
    return this.liveKeys;
  }

  hasStanding(key: string): boolean {
    return (
      this.actorByThread.has(key) ||
      this.threads.has(key) ||
      this.liveKeys.has(key)
    );
  }

  async reconcile(extraLiveKeys?: ReadonlySet<string>): Promise<void> {
    const store = this.deps.threadStore;
    if (!store) return;
    const live = new Set<string>(this.liveKeys);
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

  private scheduleSweep(): void {
    if (this.sweepTimer) this.clock.cancel(this.sweepTimer);
    if (this.stopped) return;
    this.sweepTimer = this.clock.after(SWEEP_INTERVAL_MS, () => {
      void this.sweepOrphans()
        .catch((error) => {
          this.deps.log.warn('substrate orphan sweep failed', {
            error: plain(error),
          });
        })
        .finally(() => this.scheduleSweep());
    });
  }

  private async reapOrphanActor(actor: ActorRecord): Promise<void> {
    const name = actor.metadata.name;
    if (actor.state === ACTOR_STATE.SUSPENDING) {
      await this.deps.substrate
        .suspendActor(this.atespace, name, {
          mode: DURABILITY_MODE_ASYNCHRONOUS,
        })
        .catch((error: unknown) => {
          this.deps.log.warn('could not finish suspending orphan actor', {
            actor: name,
            error: plain(error),
          });
        });
    }
    await this.deleteActorQuietly(name);
  }

  private async sweepOrphans(): Promise<void> {
    const actors = await this.deps.substrate.listActors(this.atespace);
    for (const actor of actors) {
      const name = actor.metadata.name;
      if (this.threadByActor.has(name) || this.activeEphemeralNames.has(name)) {
        continue;
      }
      if (
        name.startsWith('crew-sub-') ||
        actor.state === ACTOR_STATE.SUSPENDING ||
        actor.state === ACTOR_STATE.CRASHED
      ) {
        await this.reapOrphanActor(actor);
      }
    }
  }

  async start(): Promise<readonly ThreadRef[]> {
    this.stopped = false;
    await this.deps.substrate.ensureAtespace(this.atespace);
    const actors = await this.deps.substrate.listActors(this.atespace);
    const byName = new Map<string, ActorRecord>();
    for (const actor of actors) byName.set(actor.metadata.name, actor);
    this.actorByThread.clear();
    this.threadByActor.clear();
    this.poolByActor.clear();
    this.liveKeys.clear();
    const rows = await this.deps.threadStore?.list({}).catch(() => []);
    const matched = new Set<string>();
    const pendingRecoveries: Promise<unknown>[] = [];
    for (const row of rows ?? []) {
      if (!row.sandbox) continue;
      const actor = byName.get(row.sandbox);
      if (!actor) continue;
      this.poolByActor.set(
        actor.metadata.name,
        actor.workerSelector?.['ate.dev/worker-pool'] ??
          this.deps.substrateConfig.workerPool,
      );
      if (
        actor.state === ACTOR_STATE.RUNNING ||
        actor.state === ACTOR_STATE.SUSPENDED ||
        actor.state === ACTOR_STATE.SUSPENDING ||
        actor.state === ACTOR_STATE.RESUMING
      ) {
        this.actorByThread.set(row.key, actor.metadata.name);
        this.threadByActor.set(actor.metadata.name, row.ref);
        this.liveKeys.add(row.key);
        matched.add(actor.metadata.name);
        if (
          actor.state === ACTOR_STATE.RUNNING ||
          actor.state === ACTOR_STATE.RESUMING
        ) {
          this.slots.register(row.key, 'interactive');
          this.armIdle(row.ref);
        } else if (actor.state === ACTOR_STATE.SUSPENDING) {
          pendingRecoveries.push(
            this.finishSuspending(row.key, actor.metadata.name, {
              emitCheckpoint: false,
            }).catch(async (error) => {
              this.deps.log.warn(
                'could not recover suspending actor on start',
                {
                  actor: actor.metadata.name,
                  error: plain(error),
                },
              );
              await this.deleteActorQuietly(actor.metadata.name);
              await this.deps.threadStore
                ?.patch(row.key, {
                  sandbox: null,
                  sandboxState: 'none',
                  activeSnapshotId: null,
                })
                .catch(() => {});
            }),
          );
        }
      }
    }
    for (const actor of actors) {
      if (matched.has(actor.metadata.name)) continue;
      if (
        actor.metadata.name.startsWith('crew-sub-') ||
        actor.state === ACTOR_STATE.SUSPENDING ||
        actor.state === ACTOR_STATE.CRASHED
      ) {
        void this.reapOrphanActor(actor);
      }
    }
    if (this.deps.threadStore) {
      await this.reconcile();
    }
    if (pendingRecoveries.length > 0) {
      await Promise.allSettled(pendingRecoveries);
    }
    this.scheduleSweep();
    this.deps.log.info('substrate executor ready', {
      atespace: this.atespace,
      workerPool: this.deps.substrateConfig.workerPool,
      actors: actors.length,
    });
    return [];
  }

  async shutdown(): Promise<void> {
    this.stopped = true;
    if (this.sweepTimer) {
      this.clock.cancel(this.sweepTimer);
      this.sweepTimer = null;
    }
    const leases = [...this.threads.values()].flatMap((thread) =>
      thread.openLease ? [thread.openLease] : [],
    );
    await Promise.all([
      ...leases.map((lease) => lease.abandon()),
      ...[...this.ephemerals].map((item) => item.close()),
    ]);
    await Promise.allSettled(this.releasing);
    await Promise.allSettled(this.suspending.values());
    for (const key of this.idle.keys()) this.disarmIdle(key);
    this.deps.substrate.close();
  }

  capacityChanged(): void {
    this.slots.recheck();
  }

  async inventory(): Promise<SandboxInventoryItem[]> {
    const actors = await this.deps.substrate.listActors(this.atespace);
    return actors.map((actor) => {
      const ref = this.threadByActor.get(actor.metadata.name);
      const threadId = ref
        ? ref.channel === 'web'
          ? ref.thread
          : threadKey(ref)
        : null;
      return {
        name: actor.metadata.name,
        threadId,
        profile: '',
        runtime: this.runtimeLabel(
          actor.workerSelector?.['ate.dev/worker-pool'] ??
            this.poolByActor.get(actor.metadata.name),
        ),
        ready: actor.state === ACTOR_STATE.RUNNING,
        ...(this.deps.clusterName ? { cluster: this.deps.clusterName } : {}),
        operatingMode:
          actor.state === ACTOR_STATE.SUSPENDED ? 'Suspended' : 'Running',
        storage: 'pvc',
      };
    });
  }
}
