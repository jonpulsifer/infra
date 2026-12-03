import { PROTOCOL_VERSION } from '@repo/mate-hands/protocol';
import { type Clock, systemClock } from './clock.ts';
import type {
  KthxConfig,
  KthxGcpConfig,
  SandboxConfig,
  SwitchboardConfig,
  VaultConfig,
} from './config.ts';
import {
  Credentials,
  KUBECONFIG_PATH,
  kubeAccount,
  TOKEN_PATH,
} from './credentials.ts';
import { HARNESS_CONTAINER } from './hands.ts';
import {
  type Epochs,
  HandsLink,
  type HandsTarget,
  SandboxGone,
} from './hands-env.ts';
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
  HANDS_LABEL,
  type Hands,
  type KubeHandsDeps,
  type OnMintStep,
  type SandboxSource,
  START_BUDGET_MS,
  type TeardownReason,
  type ThreadHands,
  type ThreadHandsHooks,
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
  type LeaseDeps,
  type SandboxHandle,
  SandboxSlots,
  ThreadHandsImpl,
} from './sandbox-lease.ts';
import { type SurfaceName, type ThreadRef, threadKey } from './surface.ts';

export const SANDBOX_API = 'agents.x-k8s.io/v1beta1';
const SANDBOXES = '/apis/agents.x-k8s.io/v1beta1';
const PODS = '/api/v1';
const CEPS = '/apis/cilium.io/v2';

export const MINTED_BY = 'mate';
export const MINTED_BY_READER = 'mate-reader';
export const MINTED_BY_LABEL = 'lolwtf.ca/minted-by';
export const CHECKOUT_LABEL = 'lolwtf.ca/checkout';
const READER_NETWORK: Network = 'mate-sandbox-reader';
export const THREAD_LABEL = 'lolwtf.ca/thread';
export const CHANNEL_LABEL = 'lolwtf.ca/channel';
export const SURFACE_LABEL = 'lolwtf.ca/surface';
export const GUILD_LABEL = 'lolwtf.ca/guild';
export const SPARE_LABEL = 'lolwtf.ca/spare';
const SPARE = 'true';
const CONDEMNED = 'condemned';
const HANDS = String(PROTOCOL_VERSION);
export const TURN_ANNOTATION = 'lolwtf.ca/turn-started';

export const CHECKOUT_CONTAINER = 'checkout';
export const AGENT_UID = 1337;
const GIT_USER = 'clanky-bot[bot]';
const GIT_EMAIL = '332275392+clanky-bot[bot]@users.noreply.github.com';
const GIT_HTTPS_USER = 'x-access-token';
const CHECKOUT_DEPTH = 50;
const TOKEN_FILE_ENV = 'MATE_GITHUB_TOKEN_FILE';
const TOKEN_FILE = `${AGENT_HOME}/${TOKEN_PATH}`;
const KUBECONFIG_FILE = `${AGENT_HOME}/${KUBECONFIG_PATH}`;
const CREDENTIAL_KEY = 'credential.https://github.com.helper';
const CREDENTIAL_HELPER = `!f() { test "$1" = get || exit 0; t=$(cat "$${TOKEN_FILE_ENV}" 2>/dev/null) || exit 1; test -n "$t" || exit 1; printf "username=${GIT_HTTPS_USER}\\npassword=%s\\n" "$t"; }; f`;

export const SPARE_TTL_MS = 30 * 60_000;
export const SPARE_SWEEP_MS = 5 * 60_000;
const READY_TIMEOUT_MS = 300_000;
const CHECKOUT_CLOSE_MS = 90_000;
const CHECKOUT_POLL_MS = 1_000;
const REFRESH_TIMEOUT_MS = 60_000;
const GONE_TIMEOUT_MS = 180_000;
const WATCH_SECONDS = 60;
const WATCH_IDLE_MS = 1_000;
const STDERR_LIMIT = 500;
const MERGE_PATCH = 'application/merge-patch+json';

type CheckoutState = 'open' | 'labelled' | 'closed';

class CheckoutNotClosed extends Error {
  constructor(
    name: string,
    readonly wasClosed: boolean,
    cause: unknown,
  ) {
    super(
      `sandbox ${name} could not close its checkout window${cause ? `: ${plain(cause)}` : ''}`,
    );
  }
}

function passing(error: unknown): boolean {
  return (
    !(error instanceof KubeError) || error.status === 429 || error.status >= 500
  );
}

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
type Pod = KubeObject<Record<string, unknown>, { phase?: string }>;

const SNOWFLAKE = /^\d{15,22}$/;
const SLACK_CHANNEL = /^[A-Z][A-Z0-9]{1,20}$/;
const SLACK_TS = /^\d{10}\.\d{6}$/;
const WEB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function sandboxName(thread: ThreadRef): string {
  if (thread.surface === 'discord') {
    if (!SNOWFLAKE.test(thread.id)) {
      throw new Error(`thread id ${thread.id} is not a snowflake`);
    }
    return `mate-${thread.id}`;
  }
  if (thread.surface === 'web') {
    if (thread.channelId !== 'web' || !WEB_ID.test(thread.id)) {
      throw new Error(
        `thread ${thread.channelId}/${thread.id} is not a web thread`,
      );
    }
    return `mate-web-${thread.id}`;
  }
  if (!SLACK_CHANNEL.test(thread.channelId) || !SLACK_TS.test(thread.id)) {
    throw new Error(
      `thread ${thread.channelId}/${thread.id} is not a Slack thread`,
    );
  }
  return `mate-slack-${thread.channelId.toLowerCase()}-${thread.id.replace('.', '-')}`;
}

export function sandboxNameFor(thread: ThreadRef, profile: Profile): string {
  const name = sandboxName(thread);
  return profile.sandbox.network === READER_NETWORK ? `${name}-r` : name;
}

function spareName(): string {
  return `mate-spare-${crypto.randomUUID().slice(0, 8)}`;
}

const CHECKOUT_SCRIPT = `set -e
workspace=$1
shift
marker="$workspace/.git/mate-checkout-complete"
if [ -f "$marker" ]; then exit 0; fi
git clone "$@" "$workspace"
: > "$marker"`;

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

const CONTAINER_SECURITY = {
  allowPrivilegeEscalation: false,
  capabilities: { drop: ['ALL'] },
  runAsNonRoot: true,
  runAsUser: AGENT_UID,
  seccompProfile: { type: 'RuntimeDefault' },
};

function pullPolicy(image: string): string {
  return image.includes('@sha256:') ? 'IfNotPresent' : 'Always';
}

export function gitEnv(github: boolean): { name: string; value: string }[] {
  const settings: [string, string][] = [
    ['safe.directory', WORKSPACE],
    ['user.name', GIT_USER],
    ['user.email', GIT_EMAIL],
  ];
  if (github) {
    settings.push([CREDENTIAL_KEY, ''], [CREDENTIAL_KEY, CREDENTIAL_HELPER]);
  }
  return [
    { name: 'GIT_CONFIG_COUNT', value: String(settings.length) },
    ...settings.flatMap(([key, value], index) => [
      { name: `GIT_CONFIG_KEY_${index}`, value: key },
      { name: `GIT_CONFIG_VALUE_${index}`, value },
    ]),
    ...(github
      ? [
          { name: 'GIT_TERMINAL_PROMPT', value: '0' },
          { name: TOKEN_FILE_ENV, value: TOKEN_FILE },
        ]
      : []),
  ];
}

function connectEnv(vault: VaultConfig): Record<string, unknown>[] {
  return [
    { name: 'OP_CONNECT_HOST', value: vault.connectHost },
    {
      name: 'OP_CONNECT_TOKEN',
      valueFrom: {
        secretKeyRef: {
          name: vault.connectSecret,
          key: 'OP_CONNECT_TOKEN',
          optional: true,
        },
      },
    },
  ];
}

function kthxEnv(kthx: KthxConfig): Record<string, unknown>[] {
  return [
    ...(kthx.origin ? [{ name: 'KTHX_ORIGIN', value: kthx.origin }] : []),
    ...(kthx.gcp
      ? [
          {
            name: 'GOOGLE_APPLICATION_CREDENTIALS',
            value: `${KTHX_GCP_DIR}/${KTHX_GCP_CREDENTIALS}`,
          },
        ]
      : []),
  ];
}

const KTHX_GCP_DIR = '/var/run/kthx';
const KTHX_GCP_CREDENTIALS = 'gcp-credentials.json';
const KTHX_GCP_TOKEN = 'gcp-token';
const KTHX_GCP_VOLUME = 'kthx-gcp';
const KTHX_GCP_TOKEN_SECONDS = 3600;

function kthxGcpVolume(gcp: KthxGcpConfig): Record<string, unknown> {
  return {
    name: KTHX_GCP_VOLUME,
    projected: {
      sources: [
        {
          serviceAccountToken: {
            audience: gcp.audience,
            expirationSeconds: KTHX_GCP_TOKEN_SECONDS,
            path: KTHX_GCP_TOKEN,
          },
        },
        {
          configMap: {
            name: gcp.credentialsConfigMap,
            items: [{ key: KTHX_GCP_CREDENTIALS, path: KTHX_GCP_CREDENTIALS }],
          },
        },
      ],
    },
  };
}

function switchboardEnv(
  switchboard: SwitchboardConfig,
): Record<string, unknown>[] {
  const token = (key: string) => ({
    name: key,
    valueFrom: {
      secretKeyRef: { name: switchboard.secret, key, optional: true },
    },
  });
  return [
    { name: 'SWITCHBOARD_URL', value: switchboard.url },
    token('SWITCHBOARD_RING_TOKEN'),
    token('SWITCHBOARD_MISSION_TOKEN'),
    token('SWITCHBOARD_PERSONA_TOKEN'),
  ];
}

export interface SandboxDeclaration {
  name: string;
  namespace: string;
  labels: Record<string, string>;
  config: SandboxConfig;
  image: string;
  shutdownTime: string;
  profile: Profile;
}

function defaultProfile(): Profile {
  return PROFILES.get(DEFAULT_PROFILE) as Profile;
}

function profileOfSandbox(sandbox: Sandbox): Profile | undefined {
  return PROFILES.get(
    sandbox.metadata.labels?.[PROFILE_LABEL] ?? DEFAULT_PROFILE,
  );
}

function baseLabels(guildId: string, profile: Profile): Record<string, string> {
  const reader = profile.sandbox.network === READER_NETWORK;
  return {
    'app.kubernetes.io/name': profile.sandbox.network,
    'app.kubernetes.io/part-of': 'mate',
    [MINTED_BY_LABEL]: reader ? MINTED_BY_READER : MINTED_BY,
    [GUILD_LABEL]: guildId,
    [HANDS_LABEL]: HANDS,
    [PROFILE_LABEL]: profile.id,
    ...(reader ? { [CHECKOUT_LABEL]: 'open' } : {}),
  };
}

function threadLabels(thread: ThreadRef): Record<string, string> {
  return {
    [SURFACE_LABEL]: thread.surface,
    [THREAD_LABEL]: thread.id,
    [CHANNEL_LABEL]: thread.channelId,
  };
}

export function sandboxLabels(
  thread: ThreadRef,
  guildId: string,
  profile: Profile,
): Record<string, string> {
  return { ...baseLabels(guildId, profile), ...threadLabels(thread) };
}

function spareLabels(guildId: string): Record<string, string> {
  return { ...baseLabels(guildId, defaultProfile()), [SPARE_LABEL]: SPARE };
}

function claimLabels(
  thread: ThreadRef,
  profile: Profile,
): Record<string, string | null> {
  return {
    ...threadLabels(thread),
    [PROFILE_LABEL]: profile.id,
    [SPARE_LABEL]: null,
  };
}

function condemnLabels(): Record<string, string | null> {
  return {
    [SURFACE_LABEL]: null,
    [THREAD_LABEL]: null,
    [CHANNEL_LABEL]: null,
    [SPARE_LABEL]: CONDEMNED,
  };
}

function threadOf(labels: Record<string, string>): ThreadRef | null {
  const id = labels[THREAD_LABEL];
  const channelId = labels[CHANNEL_LABEL];
  if (!id || !channelId || labels[SPARE_LABEL]) return null;
  const surface = (labels[SURFACE_LABEL] ?? 'discord') as SurfaceName;
  return { surface, channelId, id };
}

function harnessImage(sandbox: Sandbox): string | undefined {
  const template = sandbox.spec?.podTemplate as
    | { spec?: { containers?: { name?: string; image?: string }[] } }
    | undefined;
  return template?.spec?.containers?.find((c) => c.name === HARNESS_CONTAINER)
    ?.image;
}

function templateLabels(sandbox: Sandbox): Record<string, string> {
  const template = sandbox.spec?.podTemplate as
    | { metadata?: { labels?: Record<string, string> } }
    | undefined;
  return template?.metadata?.labels ?? {};
}

function belongsTo(sandbox: Sandbox, thread: ThreadRef): boolean {
  const labels = sandbox.metadata.labels ?? {};
  return (
    labels[THREAD_LABEL] === thread.id &&
    (labels[SURFACE_LABEL] ?? 'discord') === thread.surface &&
    (labels[CHANNEL_LABEL] ?? thread.channelId) === thread.channelId
  );
}

export function sandboxManifest(declaration: SandboxDeclaration): Sandbox {
  const { name, namespace, labels, config, image, shutdownTime, profile } =
    declaration;
  const { grants } = profile;
  const gcp = grants.kthxSites ? config.kthx.gcp : null;
  return {
    apiVersion: SANDBOX_API,
    kind: 'Sandbox',
    metadata: { name, namespace, labels },
    spec: {
      shutdownTime,
      shutdownPolicy: 'Delete',
      podTemplate: {
        metadata: { labels },
        spec: {
          runtimeClassName: config.runtimeClass,
          affinity: {
            nodeAffinity: {
              requiredDuringSchedulingIgnoredDuringExecution: {
                nodeSelectorTerms: [
                  {
                    matchExpressions: [
                      {
                        key: 'node-role.kubernetes.io/control-plane',
                        operator: 'DoesNotExist',
                      },
                      ...(config.nodeLabel === null
                        ? []
                        : [
                            {
                              key: config.nodeLabel.key,
                              operator: 'In',
                              values: [config.nodeLabel.value],
                            },
                          ]),
                    ],
                  },
                ],
              },
            },
          },
          ...(config.nodeLabel === null
            ? {}
            : {
                tolerations: [
                  {
                    key: config.nodeLabel.key,
                    operator: 'Equal',
                    value: config.nodeLabel.value,
                    effect: 'NoSchedule',
                  },
                ],
              }),
          restartPolicy: 'Always',
          ...(gcp ? { serviceAccountName: gcp.serviceAccount } : {}),
          automountServiceAccountToken: false,
          enableServiceLinks: false,
          securityContext: {
            runAsNonRoot: true,
            runAsUser: AGENT_UID,
            runAsGroup: AGENT_UID,
            fsGroup: AGENT_UID,
            seccompProfile: { type: 'RuntimeDefault' },
          },
          initContainers: [
            {
              name: CHECKOUT_CONTAINER,
              image,
              imagePullPolicy: pullPolicy(image),
              command: [
                '/bin/sh',
                '-c',
                CHECKOUT_SCRIPT,
                'mate-checkout',
                WORKSPACE,
                '--depth',
                String(CHECKOUT_DEPTH),
                '--branch',
                config.checkoutRef,
                config.checkoutRepo,
              ],
              env: gitEnv(false),
              volumeMounts: [{ name: 'workspace', mountPath: WORKSPACE }],
              securityContext: CONTAINER_SECURITY,
              resources: {
                requests: { cpu: '100m', memory: '128Mi' },
                limits: { memory: '512Mi' },
              },
            },
          ],
          containers: [
            {
              name: HARNESS_CONTAINER,
              image,
              imagePullPolicy: pullPolicy(image),
              env: [
                ...(config.vault && grants.vault
                  ? connectEnv(config.vault)
                  : []),
                ...(grants.kthxSites ? kthxEnv(config.kthx) : []),
                ...(config.switchboard && grants.switchboard
                  ? switchboardEnv(config.switchboard)
                  : []),
                ...gitEnv(config.github && grants.github),
                ...(kubeAccount(config, grants.kube)
                  ? [{ name: 'KUBECONFIG', value: KUBECONFIG_FILE }]
                  : []),
              ],
              volumeMounts: [
                { name: 'home', mountPath: AGENT_HOME },
                { name: 'workspace', mountPath: WORKSPACE },
                ...(gcp
                  ? [
                      {
                        name: KTHX_GCP_VOLUME,
                        mountPath: KTHX_GCP_DIR,
                        readOnly: true,
                      },
                    ]
                  : []),
              ],
              securityContext: CONTAINER_SECURITY,
              resources: {
                requests: { cpu: '250m', memory: '512Mi' },
                limits: { cpu: '2000m', memory: '4Gi' },
              },
            },
          ],
          volumes: [
            { name: 'home', emptyDir: {} },
            { name: 'workspace', emptyDir: {} },
            ...(gcp ? [kthxGcpVolume(gcp)] : []),
          ],
        },
      },
    },
  };
}

async function runningPod(
  kube: Kube,
  namespace: string,
  sandbox: Sandbox,
): Promise<Pod | null> {
  const selector = sandbox.status?.selector;
  if (!selector) return null;
  const pods = await kube.json<KubeList<Pod>>(
    `${PODS}/namespaces/${namespace}/pods`,
    { query: { labelSelector: selector } },
  );
  const uid = sandbox.metadata.uid;
  return (
    pods.items.find(
      (candidate) =>
        !candidate.metadata.deletionTimestamp &&
        candidate.status?.phase === 'Running' &&
        (!uid ||
          (candidate.metadata.ownerReferences ?? []).some(
            (o) => o.uid === uid,
          )),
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
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const query = { fieldSelector: `metadata.name=${name}` };
  for (;;) {
    const list = await kube.json<KubeList<unknown>>(path, { query });
    if (list.items.length === 0) return;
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

export interface HandsLayout {
  readonly workspace: string;
  readonly home: string;
  readonly expectHome: string | null;
  readonly epochs?: Epochs;
  readonly checkout?: { readonly closeMs: number; readonly pollMs: number };
}

const SANDBOX_LAYOUT: HandsLayout = {
  workspace: WORKSPACE,
  home: AGENT_HOME,
  expectHome: AGENT_HOME,
};

export class KubeHands implements Hands {
  private readonly threads = new Map<string, ThreadHandsImpl>();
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
  private inheritedSpares = true;
  private inheritedSandboxes = false;

  constructor(
    private readonly deps: KubeHandsDeps,
    private readonly layout: HandsLayout = SANDBOX_LAYOUT,
  ) {
    this.clock = deps.clock ?? systemClock;
    this.slots = new SandboxSlots({
      capacity: deps.maxSandboxes,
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
      clusterCa: deps.clusterCa,
      sshKey: deps.sshKey,
      talosconfig: deps.talosconfig,
      home: layout.home,
    });
    this.leaseDeps = {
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
    hooks: ThreadHandsHooks,
    profile: Profile,
  ): ThreadHands {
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
    const made = new ThreadHandsImpl(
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
      const found = await this.sandboxesOf(ref);
      for (const sandbox of found) {
        const name = sandbox.metadata.name;
        await this.destroy(name);
      }
      const held = found.length > 0 || Boolean(thread?.holding);
      this.slots.release(key);
      this.standing.delete(key);
      this.threads.delete(key);
      if (!held) return;
      thread?.tell((hooks) => hooks.onSandboxGone(reason));
      metrics?.teardown(reason);
    } catch (error) {
      if (thread) thread.released = false;
      log.warn("could not release the thread's sandbox", {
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
    let listed: Sandbox[];
    try {
      listed = await this.listWithin(START_BUDGET_MS);
    } catch (error) {
      log.warn('could not count the standing sandboxes at boot', {
        error: plain(error),
      });
      this.inheritedSandboxes = true;
      return [];
    }
    const interrupted: ThreadRef[] = [];
    const inherited: Sandbox[] = [];
    for (const sandbox of listed) {
      const labels = sandbox.metadata.labels ?? {};
      const thread = threadOf(labels);
      if (labels[HANDS_LABEL] === HANDS) {
        if (!thread) continue;
        const key = threadKey(thread);
        this.standing.set(key, {
          ref: thread,
          name: sandbox.metadata.name,
          profile: labels[PROFILE_LABEL] ?? DEFAULT_PROFILE,
        });
        this.slots.register(
          key,
          laneOf(profileOfSandbox(sandbox) ?? defaultProfile()),
        );
        continue;
      }
      if (labels[SPARE_LABEL] === CONDEMNED) continue;
      if (thread && sandbox.metadata.annotations?.[TURN_ANNOTATION]) {
        interrupted.push(thread);
      }
      inherited.push(sandbox);
    }
    if (inherited.length > 0) {
      this.inheritedSandboxes = true;
      void this.condemnInherited(inherited);
    }
    return interrupted;
  }

  async shutdown(): Promise<void> {
    const leases = [...this.threads.values()].flatMap((thread) =>
      thread.openLease ? [thread.openLease] : [],
    );
    await Promise.all(leases.map((lease) => lease.abandon()));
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
    const { config, log } = this.deps;
    if (this.inheritedSandboxes) {
      const listed = await this.list().catch((error: unknown) => {
        log.warn('could not list sandboxes an earlier mate left', {
          error: plain(error),
        });
        return null;
      });
      if (listed) {
        await this.condemnInherited(
          listed.filter(
            (s) =>
              s.metadata.labels?.[HANDS_LABEL] !== HANDS &&
              s.metadata.labels?.[SPARE_LABEL] !== CONDEMNED,
          ),
        );
      }
    }
    const want = config.spares;
    if (want === 0) return;
    if (this.inheritedSpares) await this.discardSpares();
    const image = await this.deps.image();
    const ready: Sandbox[] = [];
    let stuck = 0;
    for (const spare of await this.spares()) {
      const current = harnessImage(spare) === image;
      if (isReady(spare) && current) {
        ready.push(spare);
        continue;
      }
      const why = current ? 'stopped being ready' : 'runs an older image';
      const name = spare.metadata.name;
      try {
        await this.condemn(name, spare.metadata.resourceVersion);
        log.info(`condemned a spare that ${why}`, { sandbox: name });
      } catch (error) {
        if (error instanceof KubeError && error.status === 409) continue;
        stuck += 1;
        log.warn(`could not condemn a spare that ${why}`, {
          sandbox: name,
          error: plain(error),
        });
      }
    }
    for (const spare of ready.slice(0, want)) {
      try {
        await this.patch(spare.metadata.name, {
          metadata: { resourceVersion: spare.metadata.resourceVersion },
          spec: { shutdownTime: this.spareShutdownTime() },
        });
      } catch (error) {
        if (error instanceof KubeError && error.status === 409) continue;
        log.warn('could not renew a spare', {
          sandbox: spare.metadata.name,
          error: plain(error),
        });
      }
    }
    let warm = ready.length;
    for (let short = want - ready.length - stuck; short > 0; short -= 1) {
      try {
        await this.mintSpare();
        warm += 1;
      } catch (error) {
        log.warn('warming a spare failed', { error: plain(error) });
        break;
      }
    }
    this.deps.metrics?.spares(warm, want);
  }

  private async condemnInherited(sandboxes: Sandbox[]): Promise<void> {
    const { log, metrics } = this.deps;
    let all = true;
    for (const sandbox of sandboxes) {
      const name = sandbox.metadata.name;
      const claimed = threadOf(sandbox.metadata.labels ?? {}) !== null;
      try {
        await this.condemn(name);
        if (claimed) metrics?.teardown('inherited');
        log.info('condemned a sandbox an earlier mate left', {
          sandbox: name,
        });
      } catch (error) {
        all = false;
        log.warn('could not condemn a sandbox an earlier mate left', {
          sandbox: name,
          error: plain(error),
        });
      }
    }
    if (all) this.inheritedSandboxes = false;
  }

  private async acquire(
    ref: ThreadRef,
    profile: Profile,
    onStep: OnMintStep,
  ): Promise<SandboxHandle> {
    const existing = await this.find(ref, profile);
    if (existing) {
      const reused = await this.reuse(existing, onStep);
      return this.handle(ref, reused, 'reused', profile);
    }
    const adopted = profile.sandbox.spares
      ? await this.adopt(ref, profile, onStep)
      : null;
    if (adopted) {
      void this.ensureSpares().catch((error) =>
        this.deps.log.warn('minting a replacement spare failed', {
          error: plain(error),
        }),
      );
      return this.handle(ref, adopted, 'spare', profile);
    }
    const minted = await this.mintFresh(ref, profile, onStep);
    return this.handle(ref, minted.sandbox, minted.source, profile);
  }

  private async handle(
    ref: ThreadRef,
    sandbox: Sandbox,
    source: SandboxSource,
    profile: Profile,
  ): Promise<SandboxHandle> {
    if (profile.sandbox.network === READER_NETWORK) {
      try {
        await this.closeCheckout(sandbox);
      } catch (error) {
        if (error instanceof CheckoutNotClosed && error.wasClosed) throw error;
        const name = sandbox.metadata.name;
        await this.destroy(name).catch((failure) =>
          this.deps.log.warn('could not delete a sandbox left open', {
            sandbox: name,
            error: plain(failure),
          }),
        );
        const thread = this.threads.get(threadKey(ref));
        if (thread?.holding === name) {
          thread.gone(name);
          thread.tell((hooks) => hooks.onSandboxGone('lost'));
        }
        throw error;
      }
    }
    const pod = await runningPod(this.deps.kube, this.namespace, sandbox);
    if (!pod) {
      throw new Error(`sandbox ${sandbox.metadata.name} has no running pod`);
    }
    return {
      sandbox: sandbox.metadata.name,
      pod: pod.metadata.name,
      podUid: pod.metadata.uid ?? null,
      source,
    };
  }

  private async findReady(
    ref: ThreadRef,
    profile: Profile,
  ): Promise<SandboxHandle | null> {
    const found = await this.find(ref, profile);
    if (!found || !isReady(found)) return null;
    return this.handle(ref, found, 'reused', profile);
  }

  private async closeCheckout(sandbox: Sandbox): Promise<void> {
    const name = sandbox.metadata.name;
    const { closeMs, pollMs } = this.layout.checkout ?? {
      closeMs: CHECKOUT_CLOSE_MS,
      pollMs: CHECKOUT_POLL_MS,
    };
    const deadline = Date.now() + closeMs;
    let wasClosed: boolean | null = null;
    let patched = false;
    let last: unknown = null;
    let lastState: CheckoutState | null = null;
    for (;;) {
      let state: CheckoutState | null = null;
      try {
        state = await this.checkoutState(sandbox);
        last = null;
        lastState = state;
      } catch (error) {
        if (!passing(error)) {
          throw new CheckoutNotClosed(name, wasClosed === true, error);
        }
        last = error;
      }
      if (state === 'closed') return;
      if (state) wasClosed ??= state === 'labelled';
      if (state === 'open' && !patched) {
        const labels = { [CHECKOUT_LABEL]: 'closed' };
        await this.patch(name, {
          metadata: { labels },
          spec: { podTemplate: { metadata: { labels } } },
        });
        patched = true;
      }
      if (Date.now() >= deadline) {
        throw new CheckoutNotClosed(
          name,
          wasClosed === true,
          last ?? `last observed state: ${lastState ?? 'unknown'}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
  }

  private async checkoutState(sandbox: Sandbox): Promise<CheckoutState> {
    const pod = await runningPod(this.deps.kube, this.namespace, sandbox);
    if (pod?.metadata.labels?.[CHECKOUT_LABEL] !== 'closed') return 'open';
    let endpoint: {
      status?: { state?: string; identity?: { labels?: string[] } };
    };
    try {
      endpoint = await this.deps.kube.json(
        `${CEPS}/namespaces/${this.namespace}/ciliumendpoints/${pod.metadata.name}`,
      );
    } catch (error) {
      if (error instanceof KubeError && error.status === 404) return 'labelled';
      throw error;
    }
    const closed =
      endpoint.status?.state === 'ready' &&
      (endpoint.status.identity?.labels ?? []).includes(
        `k8s:${CHECKOUT_LABEL}=closed`,
      );
    return closed ? 'closed' : 'labelled';
  }

  private link(handle: SandboxHandle): HandsLink {
    return new HandsLink({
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

  private async locate(handle: SandboxHandle): Promise<HandsTarget> {
    const name = handle.sandbox;
    let sandbox: Sandbox;
    try {
      sandbox = await this.deps.kube.json<Sandbox>(this.path(name));
    } catch (error) {
      if (error instanceof KubeError && error.status === 404) {
        throw new SandboxGone(`sandbox ${name} was deleted`);
      }
      throw error;
    }
    if (sandbox.metadata.deletionTimestamp) {
      throw new SandboxGone(`sandbox ${name} is being deleted`);
    }
    if (!isReady(sandbox)) {
      throw new SandboxGone(
        `sandbox ${name} stopped being ready: ${whyNotReady(sandbox)}`,
      );
    }
    const pod = await runningPod(this.deps.kube, this.namespace, sandbox);
    if (
      !pod ||
      pod.metadata.name !== handle.pod ||
      (handle.podUid !== null && pod.metadata.uid !== handle.podUid)
    ) {
      throw new SandboxGone(`sandbox ${name} lost its pod ${handle.pod}`);
    }
    if (
      sandbox.metadata.labels?.['app.kubernetes.io/name'] === READER_NETWORK &&
      pod.metadata.labels?.[CHECKOUT_LABEL] !== 'closed'
    ) {
      throw new SandboxGone(
        `sandbox ${name} still has its checkout window open`,
      );
    }
    return { sandbox: name, pod: handle.pod };
  }

  private async lose(name: string): Promise<void> {
    try {
      await this.condemn(name);
    } catch (error) {
      if (error instanceof KubeError && error.status === 404) return;
      this.deps.log.warn('could not condemn a lost sandbox', {
        sandbox: name,
        error: plain(error),
      });
    }
  }

  private async discardOne(name: string): Promise<void> {
    await this.condemn(name).catch((error: unknown) =>
      this.deps.log.warn('could not discard a sandbox nobody wants', {
        sandbox: name,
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
    const found = await this.sandboxesOf(ref);
    if (inUse() || !wanted()) return false;
    const thread = this.threads.get(key);
    for (const sandbox of found) {
      const name = sandbox.metadata.name;
      await this.condemn(name);
      thread?.gone(name);
    }
    this.standing.delete(key);
    if (thread) thread.holding = null;
    if (found.length === 0) return true;
    log.info('preempted an idle sandbox for a waiting thread', {
      thread: key,
      sandboxes: found.map((s) => s.metadata.name),
    });
    thread?.tell((hooks) => hooks.onSandboxGone('preempted'));
    metrics?.teardown('preempted');
    return true;
  }

  private async list(): Promise<Sandbox[]> {
    const list = await this.deps.kube.json<KubeList<Sandbox>>(this.path(), {
      query: { labelSelector: this.selector() },
    });
    return list.items.filter((s) => !s.metadata.deletionTimestamp);
  }

  private listWithin(ms: number): Promise<Sandbox[]> {
    return new Promise((resolve, reject) => {
      const timer = this.clock.after(ms, () =>
        reject(new Error(`listing took over ${ms / 1000}s`)),
      );
      this.list().then(
        (listed) => {
          this.clock.cancel(timer);
          resolve(listed);
        },
        (error: unknown) => {
          this.clock.cancel(timer);
          reject(error);
        },
      );
    });
  }

  private path(name?: string): string {
    const base = `${SANDBOXES}/namespaces/${this.namespace}/sandboxes`;
    return name ? `${base}/${name}` : base;
  }

  private selector(): string {
    return `${MINTED_BY_LABEL} in (${MINTED_BY},${MINTED_BY_READER}),${GUILD_LABEL}=${this.deps.guildId}`;
  }

  private handsSelector(): string {
    return `${this.selector()},${HANDS_LABEL}=${HANDS}`;
  }

  private shutdownTime(): string {
    return new Date(Date.now() + (this.deps.ttlMs ?? TTL_MS)).toISOString();
  }

  private spareShutdownTime(): string {
    return new Date(Date.now() + SPARE_TTL_MS).toISOString();
  }

  private spareSelector(): string {
    return `${this.handsSelector()},${SPARE_LABEL}=${SPARE}`;
  }

  private async find(
    thread: ThreadRef,
    profile: Profile,
  ): Promise<Sandbox | undefined> {
    const list = await this.deps.kube.json<KubeList<Sandbox>>(this.path(), {
      query: {
        labelSelector: `${this.handsSelector()},${THREAD_LABEL}=${thread.id}`,
      },
    });
    for (const found of list.items) {
      if (found.metadata.deletionTimestamp || !belongsTo(found, thread)) {
        continue;
      }
      const name = found.metadata.name;
      const labelled = found.metadata.labels?.[PROFILE_LABEL];
      if ((labelled ?? DEFAULT_PROFILE) !== profile.id) {
        this.deps.log.error(
          'a sandbox of this thread is labelled for another profile',
          { sandbox: name, profile: profile.id, labelled },
        );
        await this.condemn(name);
        continue;
      }
      if (
        profile.sandbox.network === READER_NETWORK &&
        !isReady(found) &&
        templateLabels(found)[CHECKOUT_LABEL] === 'closed'
      ) {
        this.deps.log.info(
          'condemned a read-only sandbox whose pod cannot clone again',
          { sandbox: name },
        );
        await this.condemn(name);
        continue;
      }
      return found;
    }
    return undefined;
  }

  private async sandboxesOf(thread: ThreadRef): Promise<Sandbox[]> {
    const list = await this.deps.kube.json<KubeList<Sandbox>>(this.path(), {
      query: {
        labelSelector: `${this.selector()},${THREAD_LABEL}=${thread.id}`,
      },
    });
    return list.items.filter(
      (found) => !found.metadata.deletionTimestamp && belongsTo(found, thread),
    );
  }

  private async reuse(existing: Sandbox, onStep: OnMintStep): Promise<Sandbox> {
    const name = existing.metadata.name;
    if (existing.metadata.deletionTimestamp) {
      throw new Error(`sandbox ${name} is still terminating`);
    }
    this.deps.log.info('sandbox already existed', { sandbox: name });
    onStep('reusing');
    const ready = await this.waitUsable(name);
    await this.slide(name);
    return ready;
  }

  private async mintFresh(
    thread: ThreadRef,
    profile: Profile,
    onStep: OnMintStep,
  ): Promise<{ sandbox: Sandbox; source: SandboxSource }> {
    const { kube } = this.deps;
    const base = sandboxNameFor(thread, profile);
    const labels = sandboxLabels(thread, this.deps.guildId, profile);
    onStep('creating');
    let name = base;
    let response = await this.create(name, labels, profile);
    if (response.status === 409) {
      await drain(response);
      const holder = await kube.json<Sandbox>(this.path(name));
      if (
        !holder.metadata.deletionTimestamp &&
        holder.metadata.labels?.[HANDS_LABEL] === HANDS &&
        (holder.metadata.labels?.[PROFILE_LABEL] ?? DEFAULT_PROFILE) ===
          profile.id &&
        belongsTo(holder, thread)
      ) {
        return { sandbox: await this.reuse(holder, onStep), source: 'reused' };
      }
      name = `${base}-${crypto.randomUUID().slice(0, 4)}`;
      response = await this.create(name, labels, profile);
    }
    if (!ok(response)) throw await kubeError(response);
    await drain(response);
    onStep('booting');
    return { sandbox: await this.waitUsable(name), source: 'fresh' };
  }

  private async create(
    name: string,
    labels: Record<string, string>,
    profile: Profile,
    shutdownTime = this.shutdownTime(),
  ): Promise<Response> {
    return this.deps.kube.request(this.path(), {
      method: 'POST',
      body: sandboxManifest({
        name,
        namespace: this.namespace,
        labels,
        config: this.deps.config,
        image: await this.deps.image(),
        shutdownTime,
        profile,
      }),
    });
  }

  private async waitUsable(name: string): Promise<Sandbox> {
    try {
      return await this.waitReady(name);
    } catch (error) {
      await this.destroy(name).catch((failure) =>
        this.deps.log.warn('could not delete a sandbox that never came up', {
          sandbox: name,
          error: plain(failure),
        }),
      );
      throw error;
    }
  }

  private async adopt(
    thread: ThreadRef,
    profile: Profile,
    onStep: OnMintStep,
  ): Promise<Sandbox | null> {
    const { config, log } = this.deps;
    if (config.spares === 0) return null;
    const labels = claimLabels(thread, profile);
    const image = await this.deps.image();
    for (const spare of await this.spares()) {
      if (!isReady(spare) || harnessImage(spare) !== image) continue;
      const name = spare.metadata.name;
      onStep('adopting');
      try {
        await this.patch(name, {
          metadata: {
            resourceVersion: spare.metadata.resourceVersion,
            labels,
          },
          spec: {
            shutdownTime: this.shutdownTime(),
            podTemplate: { metadata: { labels } },
          },
        });
      } catch (error) {
        if (error instanceof KubeError && error.status === 409) {
          log.info('a spare was taken while this thread was reaching for it', {
            sandbox: name,
          });
          continue;
        }
        throw error;
      }
      onStep('refreshing');
      try {
        await this.refresh(spare);
      } catch (error) {
        log.warn('could not bring an adopted spare up to date; minting one', {
          sandbox: name,
          error: plain(error),
        });
        await this.condemn(name);
        return null;
      }
      log.info('adopted a warm spare', {
        sandbox: name,
        surface: thread.surface,
        threadId: thread.id,
      });
      return spare;
    }
    return null;
  }

  private async condemn(name: string, resourceVersion?: string): Promise<void> {
    const labels = condemnLabels();
    await this.patch(name, {
      metadata: { labels, ...(resourceVersion ? { resourceVersion } : {}) },
      spec: { podTemplate: { metadata: { labels } } },
    });
    void this.destroy(name).catch((failure) =>
      this.deps.log.warn('could not delete a condemned sandbox', {
        sandbox: name,
        error: plain(failure),
      }),
    );
  }

  private async refresh(spare: Sandbox): Promise<void> {
    const { kube, config, log } = this.deps;
    const name = spare.metadata.name;
    const pod = await resolvePod(kube, this.namespace, spare);
    let said = '';
    const stream = await kube.exec({
      namespace: this.namespace,
      pod,
      container: HARNESS_CONTAINER,
      command: ['/bin/sh', '-c', refreshScript(), 'mate', config.checkoutRef],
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
    log.info('refreshed an adopted workspace', { sandbox: name, pod });
  }

  private async spares(): Promise<Sandbox[]> {
    const list = await this.deps.kube.json<KubeList<Sandbox>>(this.path(), {
      query: { labelSelector: this.spareSelector() },
    });
    return list.items.filter((spare) => !spare.metadata.deletionTimestamp);
  }

  private async discardSpares(): Promise<void> {
    let all = true;
    for (const stale of await this.spares()) {
      const name = stale.metadata.name;
      try {
        await this.condemn(name);
        this.deps.log.info('discarded a spare left by an earlier mate', {
          sandbox: name,
        });
      } catch (error) {
        all = false;
        this.deps.log.warn('could not discard an inherited spare', {
          sandbox: name,
          error: plain(error),
        });
      }
    }
    this.inheritedSpares = !all;
  }

  private async mintSpare(): Promise<void> {
    const name = spareName();
    const response = await this.create(
      name,
      spareLabels(this.deps.guildId),
      defaultProfile(),
      this.spareShutdownTime(),
    );
    if (!ok(response)) throw await kubeError(response);
    await drain(response);
    await this.waitUsable(name);
    this.deps.log.info('a spare is warm', { sandbox: name });
  }

  private async destroy(name: string): Promise<void> {
    const { kube } = this.deps;
    const response = await kube.request(this.path(name), { method: 'DELETE' });
    if (!ok(response, 404)) throw await kubeError(response);
    await drain(response);
    await waitUntilGone(
      kube,
      this.path(),
      name,
      this.deps.goneTimeoutMs ?? GONE_TIMEOUT_MS,
    );
  }

  private async waitReady(name: string): Promise<Sandbox> {
    const { kube } = this.deps;
    const deadline =
      Date.now() + (this.deps.readyTimeoutMs ?? READY_TIMEOUT_MS);
    const query = { fieldSelector: `metadata.name=${name}` };
    let why = 'nothing reported';
    for (;;) {
      const list = await kube.json<KubeList<Sandbox>>(this.path(), { query });
      const found = list.items[0];
      if (found) {
        if (isReady(found)) return found;
        why = whyNotReady(found);
      }
      const left = deadline - Date.now();
      if (left <= 0) break;
      const events = kube.watch<Sandbox>(
        this.path(),
        { ...query, resourceVersion: list.metadata.resourceVersion ?? '' },
        Math.min(WATCH_SECONDS, Math.ceil(left / 1000)),
      );
      let saw = false;
      for await (const event of events) {
        saw = true;
        if (event.type === 'DELETED') {
          throw new Error(`sandbox ${name} was deleted before it was ready`);
        }
        if (event.type !== 'ADDED' && event.type !== 'MODIFIED') continue;
        if (isReady(event.object)) return event.object;
        why = whyNotReady(event.object);
      }
      if (!saw) await idle(deadline);
    }
    throw new Error(`sandbox ${name} was not ready in time: ${why}`);
  }

  private async slide(name: string): Promise<void> {
    await this.patch(name, { spec: { shutdownTime: this.shutdownTime() } });
  }

  private async patch(name: string, body: unknown): Promise<void> {
    const response = await this.deps.kube.request(this.path(name), {
      method: 'PATCH',
      body,
      contentType: MERGE_PATCH,
    });
    if (!response.ok) throw await kubeError(response);
    await drain(response);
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
