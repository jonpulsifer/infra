import type { ModelThinkingLevel as ThinkingLevel } from '@earendil-works/pi-ai';
import { openaiCodexProvider } from '@earendil-works/pi-ai/providers/openai-codex';
import { TTL_MS } from './lease.ts';
import {
  isVoiceProfile,
  VOICE_PROFILES,
  type VoiceProfile,
} from './voice-profiles.ts';

// Installation tokens live 60 minutes, less the 5 the token cache reserves
// for the final push.
const APP_TURN_CAP_MS = 55 * 60_000;

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

export interface Config {
  readonly token: string;
  readonly guildId: string;
  readonly voiceGuildIds?: ReadonlySet<string>;
  readonly discordOwnerId?: string;
  readonly voiceTranscriptReplies?: boolean;
  readonly allowedUserIds: ReadonlySet<string>;
  readonly allowedChannelIds: ReadonlySet<string>;
  readonly quietMs: number;
  readonly maxTurnsPerThread: number;
  readonly maxTurnsPerDay: number;
  /** Running turns, across every thread and surface. */
  readonly maxConcurrent: number;
  /** Sandboxes leased at once; a turn's first tool call waits for one. */
  readonly maxSandboxes: number;
  readonly port: number;
  readonly sandbox: SandboxConfig;
  readonly brain: BrainConfig;
  readonly voice: VoiceConfig;
  // Outside `sandbox`: `sandboxManifest` turns a `SandboxConfig` into a pod
  // spec, so no secret may be reachable from it.
  readonly githubApp: GithubAppConfig | null;
  /** `null` for no host access. Outside `sandbox`, as `githubApp` is. */
  readonly sshKeyFile: string | null;
  /**
   * The `os:reader` talosconfig for the nodes' Talos API, or `null` for none.
   * Outside `sandbox`, as `sshKeyFile` is. A missing file is the same as `null`.
   */
  readonly talosconfigFile: string | null;
  /** The second surface, or `null` when mate answers on Discord alone. */
  readonly slack: SlackConfig | null;
  /** A daily 18:00 America/Halifax report, disabled without a channel. */
  readonly custodianChannel: string | null;
  /** Where the alert responder opens a thread per alert group; disabled without a channel. */
  readonly responderChannel: string | null;
  /** Where the nightly 03:00 America/Halifax dream opens its thread; disabled without a channel. */
  readonly dreamsChannel: string | null;
  /** The file holding the bearer Alertmanager's webhook carries to `/alertmanager`, read at each request. */
  readonly alertmanagerTokenFile: string;
  readonly web: WebConfig;
}

/** The web surface's own port, which alone believes `Tailscale-User-Login`. */
export interface WebConfig {
  readonly port: number;
  /** The people registry; `null` leaves the web surface off. */
  readonly peopleFile: string | null;
  /** Peers whose login header is believed; empty leaves the web surface off. */
  readonly trustedProxies: readonly string[];
}

export interface SlackConfig {
  readonly botToken: string;
  readonly appToken: string;
  readonly teamId: string;
  readonly allowedUserIds: ReadonlySet<string>;
  readonly allowedChannelIds: ReadonlySet<string>;
}

/** The voice lane ElevenLabs Speech Engine dials, and the key that admits it. */
export interface VoiceConfig {
  /** `provider/model` that answers a spoken turn; a second provider is fine. */
  readonly model: string;
  readonly thinking: ThinkingLevel;
  /** The whole spoken reply, first token included. */
  readonly timeoutMs: number;
  /** Silence before the first word that earns a spoken filler; 0 for none. */
  readonly fillerMs: number;
  /** Hex SHA-256 of the API key that owns the engine; `null` refuses every connection. */
  readonly speechEngineKeySha256: string | null;
  /** Browser calls on the web port; `null` answers every `/talk` with 503. */
  readonly web: WebVoiceConfig | null;
}

/** ElevenLabs Scribe and text-to-speech for browser calls, run in mate itself. */
export interface WebVoiceConfig {
  readonly api: string;
  /** The read key (speech_to_text, text_to_speech), read on every dial, so a rotated key needs no restart. */
  readonly keyFile: string;
  /** The voice for a person with no `voiceId` of their own. */
  readonly voiceId: string;
  readonly profileVoiceIds: Partial<Record<VoiceProfile, string>>;
  readonly ttsModel: string;
  readonly connectTimeoutMs: number;
  /** Redials of the Scribe session in one call before the call ends. */
  readonly scribeRedialCap: number;
  /** Quiet, with nothing heard or said, after which a call hangs up. */
  readonly idleMs: number;
}

/** The agent loop in mate's own process: its model, its store and its kthx tools. */
export interface BrainConfig {
  /** `provider/model`. */
  readonly model: string;
  readonly thinking: ThinkingLevel;
  /** `provider/model` that answers when ChatGPT cannot; `null` for `none`. */
  readonly fallbackModel: string | null;
  /** `null` takes the fallback's supported level nearest `thinking`. */
  readonly fallbackThinking: ThinkingLevel | null;
  /** Read on every request; never copied into the environment. */
  readonly modelKeyFile: string;
  /** `null` leaves the store down, which is not a reason to refuse to boot. */
  readonly databaseUrl: string | null;
  readonly databaseCaFile: string;
  /**
   * The MCP servers whose tools the brain loads. kthx needs both halves or is
   * absent: its token is a secret, so it stays out of `SandboxConfig`.
   */
  readonly mcpServers: readonly McpServerConfig[];
  /** Holds the persona, the owner's and the repo's AGENTS.md, and the skills; `null` is the repo root beside the source. */
  readonly profileRoot: string | null;
  /** 0 keeps every session. */
  readonly sessionRetentionDays: number;
}

export interface McpServerConfig {
  /** Also the tool prefix, as `<name>_`. */
  readonly name: 'kthx' | 'weather';
  readonly url: string;
  /** `null` for a server that takes none. */
  readonly token: string | null;
}

/** A node label, `key=value` in the environment. */
export interface NodeLabel {
  readonly key: string;
  readonly value: string;
}

export interface SandboxConfig {
  /** Holds the harness image every new sandbox runs; CD rewrites its digest in the ConfigMap behind it. */
  readonly imageFile: string;
  readonly runtimeClass: string;
  /**
   * The label of the node sandboxes run on, whose `NoSchedule` taint of the
   * same key and value they tolerate. `null`, the default, lets them run on
   * any node but the control plane.
   */
  readonly nodeLabel: NodeLabel | null;
  /** Where sandboxes are minted, or `null` for the namespace mate runs in. */
  readonly namespace: string | null;
  readonly checkoutRepo: string;
  readonly checkoutRef: string;
  readonly turnTimeoutMs: number;
  /** 0, the default, is off: an idle spare holds a full sandbox's memory. */
  readonly spares: number;
  /** `null`, the default, gives the sandbox no 1Password Connect access. */
  readonly vault: VaultConfig | null;
  /** Follows the App: without one, nothing writes the file the helper reads. */
  readonly github: boolean;
  /**
   * `null`, the default, gives no cluster access. A separate account from
   * mate's, in `sandbox-rbac.yaml`.
   */
  readonly kubeServiceAccount: string | null;
  /**
   * `null`, the default, gives read-only profiles no cluster access. A
   * separate account from the admin, in `sandbox-rbac.yaml`.
   */
  readonly kubeReaderServiceAccount: string | null;
  /** The kubeconfig context for the cluster mate runs on. */
  readonly kubeContext: string;
  /**
   * Other clusters that admit the same token, by their directory under
   * `clusters/`; the sandbox's checkout says where each is and what CA it has.
   */
  readonly kubePeers: readonly string[];
  /**
   * The host the sandbox's ssh reaches folly's Anchor network hosts through, which
   * offsite routes to and the folly firewall admits on 22. A name, never a
   * key, so `sandboxManifest` may read it.
   */
  readonly labJump: string;
  readonly kthx: KthxConfig;
  /** `null`, the default, gives the sandbox no way to ring the owner. */
  readonly switchboard: SwitchboardConfig | null;
}

/**
 * The `kthx` CLI in the sandbox, off on a `null` origin: it runs against the
 * private claiming host. Names only, never a token, so `sandboxManifest` may
 * read it.
 */
export interface KthxConfig {
  readonly origin: string | null;
  /** How the CLI signs in to Google, or `null` for no credential. */
  readonly gcp: KthxGcpConfig | null;
}

/**
 * Keyless Google federation for a sandbox with the kthx grant: its pod runs as
 * `serviceAccount` and holds a projected token for `audience` beside the
 * `external_account` document in `credentialsConfigMap`.
 */
export interface KthxGcpConfig {
  readonly audience: string;
  readonly serviceAccount: string;
  /** The ConfigMap whose `gcp-credentials.json` names the token file `gcp-token`. */
  readonly credentialsConfigMap: string;
}

// Switchboard fixes the number and the caps server-side; the sandbox holds a
// token that can only ask it to ring.
export interface SwitchboardConfig {
  readonly url: string;
  /** The Secret holding the ring token as `SWITCHBOARD_RING_TOKEN`. */
  readonly secret: string;
}

// The vault is the boundary: the agent's commands are auto-allowed, so it can
// read anything the vault holds.
export interface VaultConfig {
  readonly connectHost: string;
  /** The Secret holding the Connect token as `OP_CONNECT_TOKEN`. */
  readonly connectSecret: string;
}

export interface GithubAppConfig {
  readonly appId: string;
  // A file, since an env var would expose the key in `/proc/self/environ`.
  readonly keyFile: string;
  /** Parsed from the checkout, so the App is never pointed at a repo nobody clones. */
  readonly owner: string;
  readonly repo: string;
  /** More of the owner's repositories the turn's token also names, for reading another app's code or opening a PR there. */
  readonly extraRepos: readonly string[];
}

type Env = Record<string, string | undefined>;

function required(env: Env, key: string): string {
  const value = env[key]?.trim();
  if (!value) throw new ConfigError(`${key} is required`);
  return value;
}

function ids(env: Env, key: string): ReadonlySet<string> {
  const set = new Set(
    required(env, key)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
  for (const id of set) {
    if (!/^\d{15,22}$/.test(id)) {
      throw new ConfigError(`${key} holds a non-snowflake entry: ${id}`);
    }
  }
  if (set.size === 0) throw new ConfigError(`${key} is empty`);
  return set;
}

/** Slack ids are uppercase: `U…` a user, `C…` a channel, `T…` a workspace. */
const SLACK_ID = /^[A-Z][A-Z0-9]{1,20}$/;

function slackIds(env: Env, key: string): ReadonlySet<string> {
  const set = new Set(
    required(env, key)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
  for (const id of set) {
    if (!SLACK_ID.test(id)) {
      throw new ConfigError(`${key} holds a non-Slack id: ${id}`);
    }
  }
  if (set.size === 0) throw new ConfigError(`${key} is empty`);
  return set;
}

/** A cluster name is also a path segment and a kubeconfig name. */
const CLUSTER_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** A host name as ssh_config takes it: no user, port or option can ride in. */
const HOST_NAME =
  /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;

function hostName(env: Env, key: string, fallback: string): string {
  const value = text(env, key, fallback);
  if (!HOST_NAME.test(value)) {
    throw new ConfigError(`${key} is not a host name: ${value}`);
  }
  return value;
}

/** A Kubernetes label key, with its optional prefix, and a non-empty value. */
const LABEL_KEY =
  /^([a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*\/)?[A-Za-z0-9]([-A-Za-z0-9_.]{0,61}[A-Za-z0-9])?$/;
const LABEL_VALUE = /^[A-Za-z0-9]([-A-Za-z0-9_.]{0,61}[A-Za-z0-9])?$/;

function nodeLabel(env: Env, key: string): NodeLabel | null {
  const raw = env[key]?.trim();
  if (!raw) return null;
  const at = raw.indexOf('=');
  const labelKey = at === -1 ? raw : raw.slice(0, at);
  const value = at === -1 ? '' : raw.slice(at + 1);
  if (!LABEL_KEY.test(labelKey) || !LABEL_VALUE.test(value)) {
    throw new ConfigError(`${key} is not a key=value node label: ${raw}`);
  }
  return { key: labelKey, value };
}

function clusterName(env: Env, key: string, fallback: string): string {
  const value = text(env, key, fallback);
  if (!CLUSTER_NAME.test(value)) {
    throw new ConfigError(`${key} is not a cluster name: ${value}`);
  }
  return value;
}

function clusterNames(env: Env, key: string): readonly string[] {
  const names = [
    ...new Set(
      (env[key] ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  for (const name of names) {
    if (!CLUSTER_NAME.test(name)) {
      throw new ConfigError(`${key} holds a non-cluster name: ${name}`);
    }
  }
  return names;
}

// `min` is 0 only for a setting where 0 means off.
function integer(env: Env, key: string, fallback: number, min = 1): number {
  const raw = env[key]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min) {
    throw new ConfigError(
      `${key} must be an integer of at least ${min}, got ${raw}`,
    );
  }
  return value;
}

function text(env: Env, key: string, fallback: string): string {
  return env[key]?.trim() || fallback;
}

function httpUrl(env: Env, key: string): string | null {
  const raw = env[key]?.trim();
  if (!raw) return null;
  let url: URL | null = null;
  try {
    url = new URL(raw);
  } catch {}
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
    throw new ConfigError(`${key} must be an http(s) URL, got ${raw}`);
  }
  return raw;
}

const THINKING_LEVELS: readonly ThinkingLevel[] = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];

/** `provider/model`; the catalog check happens where the models are built. */
const MODEL_SPEC = /^[a-z0-9][a-z0-9-]*\/\S+$/;

// Settings whose meaning moved into mate's own process.
const RENAMED: Readonly<Record<string, string>> = {
  MATE_SANDBOX_MODEL: 'MATE_MODEL',
  MATE_OPENCODE_SECRET:
    'MATE_MODEL_KEY_FILE, with the Secret mounted into mate as a file',
};

function refuseRenamed(env: Env): void {
  for (const [key, replacement] of Object.entries(RENAMED)) {
    if (env[key]?.trim()) {
      throw new ConfigError(`${key} is no longer read; set ${replacement}`);
    }
  }
}

function thinking(key: string, raw: string): ThinkingLevel {
  const level = THINKING_LEVELS.find((one) => one === raw);
  if (!level) {
    throw new ConfigError(
      `${key} must be one of ${THINKING_LEVELS.join(', ')}, got ${raw}`,
    );
  }
  return level;
}

function modelSpec(env: Env, key: string, fallback: string): string {
  const model = text(env, key, fallback);
  if (!MODEL_SPEC.test(model)) {
    throw new ConfigError(`${key} must be provider/model, got ${model}`);
  }
  return model;
}

function mcpServers(env: Env): McpServerConfig[] {
  const kthxUrl = httpUrl(env, 'MATE_KTHX_MCP_URL');
  const token = env.KTHX_AGENT_TOKEN?.trim();
  const weatherUrl = httpUrl(env, 'MATE_WEATHER_MCP_URL');
  return [
    ...(kthxUrl && token
      ? [{ name: 'kthx' as const, url: kthxUrl, token }]
      : []),
    ...(weatherUrl
      ? [{ name: 'weather' as const, url: weatherUrl, token: null }]
      : []),
  ];
}

function newestCodexSol(): string {
  const versions = openaiCodexProvider()
    .getModels()
    .map((model) => model.id)
    .filter((id) => /^gpt-\d+(?:\.\d+)*-sol$/.test(id));
  versions.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  const latest = versions[0];
  if (!latest) throw new ConfigError('the Codex catalog has no Sol model');
  return `openai-codex/${latest}`;
}

export function readBrainConfig(env: Env): BrainConfig {
  refuseRenamed(env);
  const model = modelSpec(env, 'MATE_MODEL', newestCodexSol());
  const fallbackModel =
    text(env, 'MATE_FALLBACK_MODEL', '') === 'none'
      ? null
      : modelSpec(env, 'MATE_FALLBACK_MODEL', 'opencode-go/qwen3.8-max');
  if (fallbackModel === model) {
    throw new ConfigError(
      `MATE_FALLBACK_MODEL must differ from MATE_MODEL, both ${model}; set it to none for no fallback`,
    );
  }
  const fallbackThinking = env.MATE_FALLBACK_THINKING?.trim();
  return {
    model,
    thinking: thinking('MATE_THINKING', text(env, 'MATE_THINKING', 'medium')),
    fallbackModel,
    fallbackThinking: fallbackThinking
      ? thinking('MATE_FALLBACK_THINKING', fallbackThinking)
      : null,
    modelKeyFile: text(
      env,
      'MATE_MODEL_KEY_FILE',
      '/var/run/mate/opencode/api-key',
    ),
    databaseUrl: env.DATABASE_URL?.trim() || null,
    databaseCaFile: text(env, 'MATE_DB_CA_FILE', '/var/run/mate/db-ca/ca.crt'),
    mcpServers: mcpServers(env),
    profileRoot: env.MATE_PROFILE_DIR?.trim() || null,
    sessionRetentionDays: integer(env, 'MATE_SESSION_RETENTION_DAYS', 0, 0),
  };
}

function kthx(env: Env): KthxConfig {
  return {
    origin: httpUrl(env, 'MATE_KTHX_ORIGIN')?.replace(/\/+$/, '') ?? null,
    gcp: kthxGcp(env),
  };
}

function kthxGcp(env: Env): KthxGcpConfig | null {
  const audience = env.MATE_KTHX_GCP_AUDIENCE?.trim();
  if (!audience) return null;
  return {
    audience,
    serviceAccount: text(
      env,
      'MATE_KTHX_GCP_SERVICE_ACCOUNT',
      'mate-sandbox-kthx',
    ),
    credentialsConfigMap: text(env, 'MATE_KTHX_GCP_CONFIGMAP', 'mate-kthx-gcp'),
  };
}

function vault(env: Env): VaultConfig | null {
  const connectSecret = env.MATE_CONNECT_SECRET?.trim();
  if (!connectSecret) return null;
  return {
    connectHost: text(
      env,
      'MATE_CONNECT_HOST',
      'http://onepassword-connect.external-secrets.svc.cluster.local:8080',
    ),
    connectSecret,
  };
}

function switchboard(env: Env): SwitchboardConfig | null {
  const url = env.MATE_SWITCHBOARD_URL?.trim();
  if (!url) return null;
  return {
    url,
    secret: text(env, 'MATE_SWITCHBOARD_SECRET', 'mate-switchboard'),
  };
}

// A bad App id or key is not a `ConfigError`, since the one replica failing to
// boot would take both chat surfaces down. A non-GitHub checkout URL is one.
function githubApp(env: Env, checkoutRepo: string): GithubAppConfig | null {
  const appId = env.MATE_GITHUB_APP_ID?.trim();
  if (!appId) return null;
  const slug = repoSlug(checkoutRepo);
  if (!slug) {
    throw new ConfigError(
      `MATE_CHECKOUT_REPO must name a GitHub owner and repository to mint App tokens for, got ${checkoutRepo}`,
    );
  }
  return {
    appId,
    keyFile: text(
      env,
      'MATE_GITHUB_APP_KEY_FILE',
      '/var/run/mate/github-app/private-key',
    ),
    ...slug,
    extraRepos: extraRepos(env, slug.repo),
  };
}

// Names, not `owner/name`: one installation token covers one owner's repos.
function extraRepos(env: Env, checkout: string): string[] {
  const names = (env.MATE_GITHUB_EXTRA_REPOS ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  for (const name of names) {
    if (!/^[A-Za-z0-9._-]+$/.test(name)) {
      throw new ConfigError(
        `MATE_GITHUB_EXTRA_REPOS takes repository names of the checkout's owner, got ${name}`,
      );
    }
  }
  return [...new Set(names)].filter((name) => name !== checkout);
}

export function repoSlug(url: string): { owner: string; repo: string } | null {
  const match = /github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(
    url.trim(),
  );
  const owner = match?.[1];
  const repo = match?.[2];
  return owner && repo ? { owner, repo } : null;
}

export function readSandboxConfig(env: Env): SandboxConfig {
  const turnTimeoutMs = integer(env, 'MATE_TURN_MINUTES', 45) * 60_000;
  // No sandbox lives past TTL_MS, so a longer turn could never finish.
  if (turnTimeoutMs >= TTL_MS) {
    throw new ConfigError(
      `MATE_TURN_MINUTES must be under the sandbox TTL of ${TTL_MS / 60_000} minutes, got ${turnTimeoutMs / 60_000}`,
    );
  }
  // A longer turn could outlive its token and fail the final push.
  if (env.MATE_GITHUB_APP_ID?.trim() && turnTimeoutMs >= APP_TURN_CAP_MS) {
    throw new ConfigError(
      `MATE_TURN_MINUTES must be under ${APP_TURN_CAP_MS / 60_000} minutes while a GitHub App is configured, got ${turnTimeoutMs / 60_000}`,
    );
  }
  const kubeServiceAccount = env.MATE_SANDBOX_KUBE_SA?.trim() || null;
  const kubeReaderServiceAccount =
    env.MATE_SANDBOX_KUBE_READER_SA?.trim() || null;
  // A deploy typo must not hand read-only profiles the admin.
  if (
    kubeReaderServiceAccount &&
    kubeReaderServiceAccount === kubeServiceAccount
  ) {
    throw new ConfigError(
      'MATE_SANDBOX_KUBE_READER_SA must differ from MATE_SANDBOX_KUBE_SA',
    );
  }
  return {
    imageFile: required(env, 'MATE_SANDBOX_IMAGE_FILE'),
    runtimeClass: text(env, 'MATE_SANDBOX_RUNTIME_CLASS', 'kata-clh'),
    nodeLabel: nodeLabel(env, 'MATE_SANDBOX_NODE_LABEL'),
    namespace: env.MATE_SANDBOX_NAMESPACE?.trim() || null,
    checkoutRepo: text(
      env,
      'MATE_CHECKOUT_REPO',
      'https://github.com/jonpulsifer/infra',
    ),
    checkoutRef: text(env, 'MATE_CHECKOUT_REF', 'main'),
    turnTimeoutMs,
    spares: integer(env, 'MATE_SPARES', 0, 0),
    vault: vault(env),
    github: Boolean(env.MATE_GITHUB_APP_ID?.trim()),
    kubeServiceAccount,
    kubeReaderServiceAccount,
    kubeContext: clusterName(env, 'MATE_SANDBOX_KUBE_CONTEXT', 'cluster'),
    kubePeers: clusterNames(env, 'MATE_SANDBOX_KUBE_PEERS'),
    labJump: hostName(env, 'MATE_SANDBOX_LAB_JUMP', 'capsule.lolwtf.ca'),
    kthx: kthx(env),
    switchboard: switchboard(env),
  };
}

// Opt-in; setting only one of the two tokens is a `ConfigError`.
function slack(env: Env): SlackConfig | null {
  const bot = env.MATE_SLACK_BOT_TOKEN?.trim();
  const app = env.MATE_SLACK_APP_TOKEN?.trim();
  if (!bot && !app) return null;
  return {
    botToken: required(env, 'MATE_SLACK_BOT_TOKEN'),
    appToken: required(env, 'MATE_SLACK_APP_TOKEN'),
    teamId: required(env, 'MATE_SLACK_TEAM_ID'),
    allowedUserIds: slackIds(env, 'MATE_SLACK_ALLOWED_USER_IDS'),
    allowedChannelIds: slackIds(env, 'MATE_SLACK_ALLOWED_CHANNEL_IDS'),
  };
}

/** An allowed Slack channel a trusted trigger posts in, or `null` when unset. */
function slackChannel(env: Env, key: string): string | null {
  const channel = env[key]?.trim() || null;
  if (
    channel &&
    (!SLACK_ID.test(channel) || !slack(env)?.allowedChannelIds.has(channel))
  ) {
    throw new ConfigError(`${key} must be an allowed Slack channel`);
  }
  return channel;
}

export function readVoiceConfig(env: Env): VoiceConfig {
  const hash = env.MATE_SPEECH_ENGINE_KEY_SHA256?.trim().toLowerCase() || null;
  if (hash !== null && !/^[0-9a-f]{64}$/.test(hash)) {
    throw new ConfigError(
      'MATE_SPEECH_ENGINE_KEY_SHA256 must be the hex SHA-256 of the API key, 64 hex digits',
    );
  }
  return {
    model: modelSpec(env, 'MATE_VOICE_MODEL', 'opencode-go/gpt-6-luna'),
    thinking: thinking(
      'MATE_VOICE_THINKING',
      text(env, 'MATE_VOICE_THINKING', 'off'),
    ),
    timeoutMs: integer(env, 'MATE_VOICE_TIMEOUT_MS', 20_000, 1_000),
    fillerMs: integer(env, 'MATE_VOICE_FILLER_MS', 1_200, 0),
    speechEngineKeySha256: hash,
    web: webVoice(env),
  };
}

const VOICE_ID = /^[A-Za-z0-9]{10,40}$/;

// Off without the key file; the key file without a default voice is a ConfigError.
function webVoice(env: Env): WebVoiceConfig | null {
  const keyFile = env.MATE_ELEVENLABS_KEY_FILE?.trim();
  if (!keyFile) return null;
  const voiceId = required(env, 'MATE_WEB_VOICE_ID');
  if (!VOICE_ID.test(voiceId)) {
    throw new ConfigError(
      `MATE_WEB_VOICE_ID must be a voice id, got ${voiceId}`,
    );
  }
  const profileVoiceIds: WebVoiceConfig['profileVoiceIds'] = {};
  for (const id of Object.keys(VOICE_PROFILES).filter(isVoiceProfile)) {
    const key = VOICE_PROFILES[id].voiceEnv;
    const value = env[key]?.trim();
    if (!value) continue;
    if (!VOICE_ID.test(value)) {
      throw new ConfigError(`${key} must be a voice id, got ${value}`);
    }
    profileVoiceIds[id] = value;
  }
  const api = text(env, 'MATE_ELEVENLABS_API', 'https://api.elevenlabs.io');
  if (!URL.canParse(api) || new URL(api).protocol !== 'https:') {
    throw new ConfigError(
      `MATE_ELEVENLABS_API must be an https URL, got ${api}`,
    );
  }
  return {
    api,
    keyFile,
    voiceId,
    profileVoiceIds,
    ttsModel: text(env, 'MATE_WEB_TTS_MODEL', 'eleven_v4_turbo'),
    connectTimeoutMs: integer(env, 'MATE_WEB_CONNECT_TIMEOUT_MS', 10_000, 100),
    scribeRedialCap: integer(env, 'MATE_WEB_SCRIBE_REDIAL_CAP', 5, 0),
    idleMs: integer(env, 'MATE_WEB_CALL_IDLE_MS', 5 * 60_000, 1_000),
  };
}

export function readWebConfig(env: Env): WebConfig {
  return {
    port: integer(env, 'MATE_WEB_PORT', 8081),
    peopleFile: env.MATE_PEOPLE_FILE?.trim() || null,
    trustedProxies: (env.MATE_WEB_TRUSTED_PROXIES ?? '')
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean),
  };
}

export function readConfig(env: Env): Config {
  refuseRenamed(env);
  const custodianChannel = slackChannel(env, 'MATE_CUSTODIAN_CHANNEL');
  const responderChannel = slackChannel(env, 'MATE_RESPONDER_CHANNEL');
  const dreamsChannel = slackChannel(env, 'MATE_DREAMS_CHANNEL');
  const sandbox = readSandboxConfig(env);
  return {
    token: required(env, 'DISCORD_TOKEN'),
    guildId: required(env, 'MATE_GUILD_ID'),
    ...(env.MATE_VOICE_GUILD_IDS?.trim()
      ? { voiceGuildIds: ids(env, 'MATE_VOICE_GUILD_IDS') }
      : {}),
    ...(env.MATE_DISCORD_OWNER_ID?.trim()
      ? { discordOwnerId: env.MATE_DISCORD_OWNER_ID.trim() }
      : {}),
    voiceTranscriptReplies: env.MATE_VOICE_TRANSCRIPT_REPLIES === 'true',
    allowedUserIds: ids(env, 'MATE_ALLOWED_USER_IDS'),
    allowedChannelIds: ids(env, 'MATE_ALLOWED_CHANNEL_IDS'),
    quietMs: integer(env, 'MATE_QUIET_MINUTES', 30) * 60_000,
    maxTurnsPerThread: integer(env, 'MATE_MAX_TURNS_PER_THREAD', 30),
    maxTurnsPerDay: integer(env, 'MATE_MAX_TURNS_PER_DAY', 120),
    maxConcurrent: integer(env, 'MATE_MAX_CONCURRENT', 3),
    maxSandboxes: integer(env, 'MATE_MAX_SANDBOXES', 2),
    port: integer(env, 'MATE_PORT', 8080),
    sandbox,
    brain: readBrainConfig(env),
    voice: readVoiceConfig(env),
    githubApp: githubApp(env, sandbox.checkoutRepo),
    sshKeyFile: env.MATE_SSH_KEY_FILE?.trim() || null,
    talosconfigFile: env.MATE_TALOSCONFIG_FILE?.trim() || null,
    slack: slack(env),
    custodianChannel,
    responderChannel,
    dreamsChannel,
    alertmanagerTokenFile: text(
      env,
      'MATE_ALERTMANAGER_TOKEN_FILE',
      '/var/run/mate/alertmanager/token',
    ),
    web: readWebConfig(env),
  };
}
