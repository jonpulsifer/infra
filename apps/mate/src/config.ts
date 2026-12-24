import type { ModelThinkingLevel as ThinkingLevel } from '@earendil-works/pi-ai';
import { openaiCodexProvider } from '@earendil-works/pi-ai/providers/openai-codex';
import {
  isRealtimeModel,
  REALTIME_DEFAULT_MAX_DURATION_SECS,
  REALTIME_MODELS,
  type RealtimeModel,
} from '@repo/mate-voice-speech';
import { z } from 'zod';
import { TTL_MS } from './lease.ts';
import { LEETIFY_API_DEFAULT } from './leetify.ts';
import type { ProxyAuthConfig } from './oidc.ts';
import type { KthxSitesConfig } from './site-tools.ts';
import {
  parseVoicesEnv,
  VOICE_ID_PATTERN,
  type VoiceOption,
} from './voices.ts';

const APP_TURN_CAP_MS = 55 * 60_000;

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

export type MateRole = 'primary' | 'edge' | 'sessions';

export interface McpGatewayConfig {
  readonly url: string;
  readonly tokenFile: string | null;
}

export interface EdgeConfig {
  readonly port: number;
  readonly webPort: number;
  readonly voice: WebVoiceConfig;
  readonly deviceVoiceTokenFile: string;
  readonly mcp: McpGatewayConfig | null;
}

export interface PeerSandboxConfig {
  readonly name: string;
  readonly apiUrl: string;
  readonly caFile: string;
  readonly serviceAccount: string;
  readonly sandbox: SandboxConfig;
}

export interface Config {
  readonly token: string;
  readonly guildId: string;
  readonly voiceGuildIds?: ReadonlySet<string>;
  readonly discordOwnerId?: string;
  readonly voiceTranscripts?: boolean;
  readonly allowedUserIds: ReadonlySet<string>;
  readonly allowedChannelIds: ReadonlySet<string>;
  readonly quietMs: number;
  readonly maxTurnsPerThread: number;
  readonly maxTurnsPerDay: number;
  readonly maxConcurrent: number | null;
  readonly maxSandboxes: number | null;
  readonly port: number;
  readonly sandbox: SandboxConfig;
  readonly peerSandboxes?: readonly PeerSandboxConfig[];
  readonly brain: BrainConfig;
  readonly voice: VoiceConfig;
  readonly leetify?: LeetifyConfig | null;
  readonly githubApp: GithubAppConfig | null;
  readonly sshKeyFile: string | null;
  readonly talosconfigFile: string | null;
  readonly slack: SlackConfig | null;
  readonly web: WebConfig;
  readonly kthxSites?: KthxSitesConfig | null;
  readonly identityDomain?: string;
  readonly credentialTtlMs?: number;
  readonly githubAllowedRepos?: readonly string[];
}

export interface LeetifyConfig {
  readonly api: string;
  readonly keyFile: string;
}

export interface WebConfig {
  readonly bookmarkUrl?: string;
  readonly rexHost?: string;
  readonly rexTallboyHost?: string;
  readonly rexFleetHosts?: readonly string[];
  readonly workerDashboardUrl?: string;
  readonly port: number;
  readonly ownerLogin?: string;
  readonly peopleFile: string | null;
  readonly deviceVoiceTokenFile?: string | null;
  readonly trustedProxies: readonly string[];
  readonly proxyAuth?: ProxyAuthConfig | null;
  readonly crewProxyIssuer?: string;
}

export interface SlackConfig {
  readonly botToken: string;
  readonly appToken: string;
  readonly teamId: string;
  readonly allowedUserIds: ReadonlySet<string>;
  readonly allowedChannelIds: ReadonlySet<string>;
}

export interface VoiceRealtimeConfig {
  readonly api: string;
  readonly keyFile: string;
  readonly model: RealtimeModel;
  readonly voiceId: string;
  readonly voices: readonly VoiceOption[];
  readonly connectTimeoutMs: number;
  readonly maxDurationSecs: number;
}

export interface VoiceConfig {
  readonly model: string;
  readonly thinking: ThinkingLevel;
  readonly timeoutMs: number;
  readonly fillerMs: number;
  readonly speechEngineKeySha256: string | null;
  readonly voices: readonly VoiceOption[];
  readonly realtime?: VoiceRealtimeConfig | null;
  readonly web: WebVoiceConfig | null;
}

export interface WebVoiceConfig {
  readonly api: string;
  readonly keyFile: string;
  readonly voiceId: string;
  readonly voices: readonly VoiceOption[];
  readonly ttsModel: string;
  readonly connectTimeoutMs: number;
  readonly scribeRedialCap: number;
  readonly idleMs: number;
  readonly realtime?: {
    readonly model: RealtimeModel;
    readonly maxDurationSecs: number;
  } | null;
}

export interface BrainConfig {
  readonly chatModel: string | null;
  readonly model: string;
  readonly thinking: ThinkingLevel;
  readonly fallbackModel: string | null;
  readonly fallbackThinking: ThinkingLevel | null;
  readonly databaseUrl: string | null;
  readonly databaseCaFile: string;
  readonly elevenLabsMcp?: boolean;
  readonly mcp: McpGatewayConfig | null;
  readonly profileRoot: string | null;
  readonly sessionRetentionDays: number;
}

export interface NodeLabel {
  readonly key: string;
  readonly value: string;
}

export interface SnapshotS3Config {
  readonly endpoint: string;
  readonly bucket: string;
  readonly region: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
}

export interface SnapshotConfig {
  readonly storageClass: string | null;
  readonly homeSize: string;
  readonly workspaceSize: string;
  readonly suspendTimeoutMinutes: number;
  readonly maxSuspendMinutes: number;
  readonly retentionDays: number;
  readonly maxSnapshotsPerThread: number;
  readonly maxArchiveBytes: number;
  readonly s3: SnapshotS3Config | null;
}

export interface SandboxCacheConfig {
  readonly npmRegistry: string | null;
  readonly turboApi: string | null;
  readonly turboReadOnlyApi: string | null;
  readonly turboTeam: string;
  readonly turboToken: string;
  readonly testDatabaseUrl: string | null;
}

export interface SubstratePoolShape {
  readonly cpuLimit?: string;
  readonly memoryLimit?: string;
  readonly sandboxClass?: 'gvisor' | 'microvm';
}

export interface SubstrateConfig {
  readonly apiUrl: string;
  readonly routerAddr: string;
  readonly atespace: string;
  readonly workerPool: string;
  readonly adminWorkerPool?: string | null;
  readonly heavyWorkerPool?: string | null;
  readonly sandboxClass?: 'gvisor' | 'microvm';
  readonly poolShapes?: Readonly<Record<string, SubstratePoolShape>>;
  readonly caFile: string;
  readonly tokenFile: string;
  readonly clientBundleFile: string;
  readonly actorPort: number;
  readonly healthPort: number;
  readonly extraEgressHosts: readonly string[];
}

export interface SandboxConfig {
  readonly backend?: 'kube' | 'substrate';
  readonly substrate?: SubstrateConfig | null;
  readonly imageFile: string;
  readonly runtimeClasses: readonly string[];
  readonly nodeLabel: NodeLabel | null;
  readonly namespace: string | null;
  readonly checkoutRepo: string;
  readonly checkoutMirror: string | null;
  readonly checkoutRef: string;
  readonly turnTimeoutMs: number;
  readonly spares: number;
  readonly vault: VaultConfig | null;
  readonly github: boolean;
  readonly crewBrokerShadow?: boolean;
  readonly githubCheckoutActionsWrite?: boolean;
  readonly kubeServiceAccount: string | null;
  readonly kubeReaderServiceAccount: string | null;
  readonly kubeContext: string;
  readonly kubePeers: readonly string[];
  readonly labJump: string;
  readonly kthx: KthxConfig;
  readonly switchboard: SwitchboardConfig | null;
  readonly snapshots?: SnapshotConfig;
  readonly cache?: SandboxCacheConfig;
  readonly egressBandwidth?: string | null;
}

export interface KthxConfig {
  readonly origin: string | null;
  readonly apiUrl?: string | null;
  readonly gcp: KthxGcpConfig | null;
}

export interface KthxGcpConfig {
  readonly audience: string;
  readonly serviceAccount: string;
  readonly credentialsConfigMap: string;
}

export interface SwitchboardConfig {
  readonly url: string;
  readonly secret: string;
}

export interface VaultConfig {
  readonly connectHost: string;
  readonly connectSecret: string;
}

export interface GithubAppConfig {
  readonly appId: string;
  readonly keyFile: string;
  readonly owner: string;
  readonly repo: string;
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

const CLUSTER_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const HOST_NAME =
  /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;

function hostName(env: Env, key: string, fallback: string): string {
  const value = text(env, key, fallback);
  if (!HOST_NAME.test(value)) {
    throw new ConfigError(`${key} is not a host name: ${value}`);
  }
  return value;
}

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

function cap(env: Env, key: string): number | null {
  return env[key]?.trim() ? integer(env, key, 1) : null;
}

const RUNTIME_CLASS = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;

function runtimeClasses(env: Env, key: string): readonly string[] {
  const names = [
    ...new Set(
      (env[key] ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  for (const name of names) {
    if (!RUNTIME_CLASS.test(name)) {
      throw new ConfigError(`${key} holds a non-RuntimeClass name: ${name}`);
    }
  }
  return names;
}

const GIT_URL = /^(git|https?):\/\/[^\s'"]+$/;

function gitUrl(env: Env, key: string): string | null {
  const raw = env[key]?.trim();
  if (!raw) return null;
  if (!GIT_URL.test(raw)) {
    throw new ConfigError(`${key} must be a git, http or https URL`);
  }
  return raw;
}

function text(env: Env, key: string, fallback: string): string {
  return env[key]?.trim() || fallback;
}

function urlWithProtocols(
  env: Env,
  key: string,
  protocols: readonly string[],
  label: string,
): string | null {
  const raw = env[key]?.trim();
  if (!raw) return null;
  let url: URL | null = null;
  try {
    url = new URL(raw);
  } catch {}
  if (!url || !protocols.includes(url.protocol)) {
    throw new ConfigError(`${key} must be ${label}, got ${raw}`);
  }
  return raw;
}

function httpUrl(env: Env, key: string): string | null {
  return urlWithProtocols(env, key, ['http:', 'https:'], 'an http(s) URL');
}

function httpUrls(env: Env, key: string): string[] {
  const raw = env[key]?.trim();
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const entry = part.trim();
    if (!entry) continue;
    let url: URL | null = null;
    try {
      url = new URL(entry);
    } catch {}
    if (!url || !['http:', 'https:'].includes(url.protocol)) {
      throw new ConfigError(`${key} must hold http(s) URLs, got ${entry}`);
    }
    out.push(entry.replace(/\/+$/, ''));
  }
  return [...new Set(out)];
}

function postgresUrl(env: Env, key: string): string | null {
  return urlWithProtocols(
    env,
    key,
    ['postgres:', 'postgresql:'],
    'a postgres URL',
  );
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

const MODEL_SPEC = /^[a-z0-9][a-z0-9-]*\/\S+$/;

const RENAMED: Readonly<Record<string, string>> = {
  MATE_SANDBOX_MODEL: 'MATE_MODEL',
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

function mcpGateway(env: Env): McpGatewayConfig | null {
  const url = httpUrl(env, 'MATE_MCP_URL');
  if (!url) return null;
  const tokenFile = env.MATE_MCP_TOKEN_FILE?.trim() || null;
  return { url, tokenFile };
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
      : modelSpec(env, 'MATE_FALLBACK_MODEL', 'aperture/gpt-6-luna');
  if (fallbackModel === model) {
    throw new ConfigError(
      `MATE_FALLBACK_MODEL must differ from MATE_MODEL, both ${model}; set it to none for no fallback`,
    );
  }
  const fallbackThinking = env.MATE_FALLBACK_THINKING?.trim();
  return {
    chatModel: modelSpec(env, 'MATE_CHAT_MODEL', 'openai-codex/gpt-6-luna'),
    model,
    thinking: thinking('MATE_THINKING', text(env, 'MATE_THINKING', 'medium')),
    fallbackModel,
    fallbackThinking: fallbackThinking
      ? thinking('MATE_FALLBACK_THINKING', fallbackThinking)
      : null,
    databaseUrl: env.DATABASE_URL?.trim() || null,
    databaseCaFile: text(env, 'MATE_DB_CA_FILE', '/var/run/mate/db-ca/ca.crt'),
    ...(env.MATE_ELEVENLABS_MCP === 'true' ? { elevenLabsMcp: true } : {}),
    mcp: mcpGateway(env),
    profileRoot: env.MATE_PROFILE_DIR?.trim() || null,
    sessionRetentionDays: integer(env, 'MATE_SESSION_RETENTION_DAYS', 0, 0),
  };
}

function kthx(env: Env): KthxConfig {
  const origin = httpUrl(env, 'MATE_KTHX_ORIGIN')?.replace(/\/+$/, '') ?? null;
  const apiUrl =
    httpUrl(env, 'MATE_KTHX_API_URL')?.replace(/\/+$/, '') ??
    (env.MATE_KTHX_INTERNAL_URL?.trim() ? origin : null);
  return {
    origin,
    ...(apiUrl ? { apiUrl } : {}),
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
  };
}

export function repoSlug(url: string): { owner: string; repo: string } | null {
  const match = /github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(
    url.trim(),
  );
  const owner = match?.[1];
  const repo = match?.[2];
  return owner && repo ? { owner, repo } : null;
}

const KUBE_STORAGE = /^\d+(Ki|Mi|Gi|Ti)$/;
const BANDWIDTH_QUANTITY = /^\d+(K|M|G|k|m|g)?$/;
const DEFAULT_MAX_ARCHIVE_BYTES = 256 * 1024 * 1024;

function egressBandwidth(
  env: Env,
  key: string,
  fallback: string | null = null,
): string | null {
  const raw = env[key]?.trim();
  if (!raw) return fallback;
  if (raw.toLowerCase() === 'none') return null;
  if (!BANDWIDTH_QUANTITY.test(raw)) {
    throw new ConfigError(
      `${key} must be a bandwidth quantity such as 3M or none, got ${JSON.stringify(raw)}`,
    );
  }
  return raw;
}

function kubeStorage(env: Env, key: string, fallback: string): string {
  const value = text(env, key, fallback);
  if (!KUBE_STORAGE.test(value)) {
    throw new ConfigError(
      `${key} must be a binary Kubernetes storage quantity such as 2Gi, got ${JSON.stringify(value)}`,
    );
  }
  return value;
}

function readSnapshotS3Config(env: Env): SnapshotS3Config | null {
  const endpoint = httpUrl(env, 'MATE_SNAPSHOT_S3_ENDPOINT');
  const accessKeyId = env.MATE_SNAPSHOT_S3_ACCESS_KEY_ID?.trim() || null;
  const secretAccessKey =
    env.MATE_SNAPSHOT_S3_SECRET_ACCESS_KEY?.trim() || null;
  if (!endpoint || !accessKeyId || !secretAccessKey) return null;
  return {
    endpoint: endpoint.replace(/\/+$/, ''),
    bucket: text(env, 'MATE_SNAPSHOT_S3_BUCKET', 'crew-snapshots'),
    region: text(env, 'MATE_SNAPSHOT_S3_REGION', 'garage'),
    accessKeyId,
    secretAccessKey,
  };
}

export function readSandboxCacheConfig(env: Env): SandboxCacheConfig {
  return {
    npmRegistry:
      httpUrl(env, 'MATE_SANDBOX_NPM_REGISTRY')?.replace(/\/+$/, '') ?? null,
    turboApi:
      httpUrl(env, 'MATE_SANDBOX_TURBO_API')?.replace(/\/+$/, '') ?? null,
    turboReadOnlyApi:
      httpUrl(env, 'MATE_SANDBOX_TURBO_RO_API')?.replace(/\/+$/, '') ?? null,
    turboTeam: text(env, 'MATE_SANDBOX_TURBO_TEAM', 'infra'),
    turboToken: text(env, 'MATE_SANDBOX_TURBO_TOKEN', 'crew-local'),
    testDatabaseUrl: postgresUrl(env, 'MATE_SANDBOX_TEST_DATABASE_URL'),
  };
}

export function readSnapshotConfig(env: Env): SnapshotConfig {
  const storageClass = env.MATE_SANDBOX_STORAGE_CLASS?.trim() || null;
  const maxArchiveMb = integer(
    env,
    'MATE_SNAPSHOT_MAX_ARCHIVE_MB',
    DEFAULT_MAX_ARCHIVE_BYTES / (1024 * 1024),
    1,
  );
  return {
    storageClass,
    homeSize: kubeStorage(env, 'MATE_SANDBOX_HOME_SIZE', '5Gi'),
    workspaceSize: kubeStorage(env, 'MATE_SANDBOX_WORKSPACE_SIZE', '15Gi'),
    suspendTimeoutMinutes: integer(env, 'MATE_SNAPSHOT_SUSPEND_MINUTES', 30, 0),
    maxSuspendMinutes: integer(
      env,
      'MATE_SNAPSHOT_MAX_SUSPEND_MINUTES',
      1440,
      1,
    ),
    retentionDays: integer(env, 'MATE_SNAPSHOT_RETENTION_DAYS', 30, 1),
    maxSnapshotsPerThread: integer(env, 'MATE_SNAPSHOT_MAX_PER_THREAD', 10, 1),
    maxArchiveBytes: maxArchiveMb * 1024 * 1024,
    s3: readSnapshotS3Config(env),
  };
}

const SUBSTRATE_POOL_SHAPE_SCHEMA = z.record(
  z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  z.strictObject({
    cpuLimit: z
      .string()
      .trim()
      .regex(/^(\d+(\.\d+)?|\d+m)$/)
      .optional(),
    memoryLimit: z
      .string()
      .trim()
      .regex(/^\d+(Ki|Mi|Gi|Ti)?$/)
      .optional(),
    sandboxClass: z.enum(['gvisor', 'microvm']).optional(),
  }),
);

function readSubstratePoolShapes(
  env: Env,
): Readonly<Record<string, SubstratePoolShape>> | undefined {
  const raw = env.MATE_SUBSTRATE_POOL_SHAPES?.trim();
  if (!raw) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ConfigError('MATE_SUBSTRATE_POOL_SHAPES must be valid JSON');
  }
  const result = SUBSTRATE_POOL_SHAPE_SCHEMA.safeParse(parsed);
  if (!result.success) {
    throw new ConfigError(
      `MATE_SUBSTRATE_POOL_SHAPES is invalid: ${result.error.message}`,
    );
  }
  return result.data;
}

function readSubstrateSandboxClass(env: Env): 'gvisor' | 'microvm' {
  const raw = (env.MATE_SUBSTRATE_SANDBOX_CLASS ?? 'gvisor')
    .trim()
    .toLowerCase();
  if (raw !== 'gvisor' && raw !== 'microvm') {
    throw new ConfigError(
      `MATE_SUBSTRATE_SANDBOX_CLASS must be gvisor or microvm, got ${raw}`,
    );
  }
  return raw;
}

function readSubstrateConfig(env: Env): SubstrateConfig {
  const apiUrl =
    httpUrl(env, 'MATE_SUBSTRATE_API_URL') ?? 'https://api.ate-system.svc:443';
  const extraEgressHosts = (env.MATE_SUBSTRATE_EXTRA_EGRESS_HOSTS ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  const adminWorkerPool = env.MATE_SUBSTRATE_ADMIN_WORKER_POOL?.trim() || null;
  const heavyWorkerPool = env.MATE_SUBSTRATE_HEAVY_WORKER_POOL?.trim() || null;
  const poolShapes = readSubstratePoolShapes(env);
  return {
    apiUrl: apiUrl.replace(/\/+$/, ''),
    routerAddr: text(
      env,
      'MATE_SUBSTRATE_ROUTER_ADDR',
      'atenet-router.ate-system.svc:8444',
    ),
    atespace: text(env, 'MATE_SUBSTRATE_ATESPACE', 'crew'),
    workerPool: text(env, 'MATE_SUBSTRATE_WORKER_POOL', 'crew'),
    adminWorkerPool,
    heavyWorkerPool,
    sandboxClass: readSubstrateSandboxClass(env),
    ...(poolShapes ? { poolShapes } : {}),
    caFile: text(
      env,
      'MATE_SUBSTRATE_CA_FILE',
      '/var/run/mate/substrate-ca/trust-bundle.pem',
    ),
    tokenFile: text(
      env,
      'MATE_SUBSTRATE_TOKEN_FILE',
      '/var/run/mate/substrate-token/token',
    ),
    clientBundleFile: text(
      env,
      'MATE_SUBSTRATE_CLIENT_BUNDLE_FILE',
      '/var/run/mate/substrate-id/credential-bundle.pem',
    ),
    actorPort: integer(env, 'MATE_SUBSTRATE_ACTOR_PORT', 9000),
    healthPort: integer(env, 'MATE_SUBSTRATE_HEALTH_PORT', 8080),
    extraEgressHosts,
  };
}

export function readSandboxConfig(env: Env): SandboxConfig {
  const rawBackend = (env.MATE_SANDBOXES ?? 'kube').trim().toLowerCase();
  if (rawBackend !== 'kube' && rawBackend !== 'substrate') {
    throw new ConfigError(
      `MATE_SANDBOXES must be kube or substrate, got ${rawBackend}`,
    );
  }
  const backend = rawBackend;
  const substrate = backend === 'substrate' ? readSubstrateConfig(env) : null;
  const turnTimeoutMs = integer(env, 'MATE_TURN_MINUTES', 45) * 60_000;
  if (turnTimeoutMs >= TTL_MS) {
    throw new ConfigError(
      `MATE_TURN_MINUTES must be under the sandbox TTL of ${TTL_MS / 60_000} minutes, got ${turnTimeoutMs / 60_000}`,
    );
  }
  if (env.MATE_GITHUB_APP_ID?.trim() && turnTimeoutMs >= APP_TURN_CAP_MS) {
    throw new ConfigError(
      `MATE_TURN_MINUTES must be under ${APP_TURN_CAP_MS / 60_000} minutes while a GitHub App is configured, got ${turnTimeoutMs / 60_000}`,
    );
  }
  const kubeServiceAccount = env.MATE_SANDBOX_KUBE_SA?.trim() || null;
  const kubeReaderServiceAccount =
    env.MATE_SANDBOX_KUBE_READER_SA?.trim() || null;
  if (
    kubeReaderServiceAccount &&
    kubeReaderServiceAccount === kubeServiceAccount
  ) {
    throw new ConfigError(
      'MATE_SANDBOX_KUBE_READER_SA must differ from MATE_SANDBOX_KUBE_SA',
    );
  }
  const bandwidth = egressBandwidth(env, 'MATE_SANDBOX_EGRESS_BANDWIDTH');
  return {
    backend,
    substrate,
    imageFile: required(env, 'MATE_SANDBOX_IMAGE_FILE'),
    runtimeClasses: runtimeClasses(env, 'MATE_SANDBOX_RUNTIME_CLASSES'),
    nodeLabel: nodeLabel(env, 'MATE_SANDBOX_NODE_LABEL'),
    namespace: env.MATE_SANDBOX_NAMESPACE?.trim() || null,
    checkoutRepo: text(
      env,
      'MATE_CHECKOUT_REPO',
      'https://github.com/jonpulsifer/infra',
    ),
    checkoutRef: text(env, 'MATE_CHECKOUT_REF', 'main'),
    checkoutMirror: gitUrl(env, 'MATE_CHECKOUT_MIRROR'),
    turnTimeoutMs,
    spares: integer(env, 'MATE_SPARES', 0, 0),
    vault: vault(env),
    github: Boolean(env.MATE_GITHUB_APP_ID?.trim()),
    crewBrokerShadow: env.MATE_CREW_BROKER_SHADOW === 'true',
    githubCheckoutActionsWrite:
      env.MATE_GITHUB_OPERATOR_ACTIONS_WRITE === 'true',
    kubeServiceAccount,
    kubeReaderServiceAccount,
    kubeContext: clusterName(env, 'MATE_SANDBOX_KUBE_CONTEXT', 'cluster'),
    kubePeers: clusterNames(env, 'MATE_SANDBOX_KUBE_PEERS'),
    labJump: hostName(env, 'MATE_SANDBOX_LAB_JUMP', 'capsule.lolwtf.ca'),
    kthx: kthx(env),
    switchboard: switchboard(env),
    snapshots: readSnapshotConfig(env),
    cache: readSandboxCacheConfig(env),
    ...(bandwidth ? { egressBandwidth: bandwidth } : {}),
  };
}

export function readPeerSandboxConfig(
  env: Env,
  primary: SandboxConfig,
): PeerSandboxConfig[] {
  const rawUrl = env.MATE_PEER_SANDBOX_API_URL?.trim();
  if (!rawUrl) return [];
  const apiUrl = httpUrl(env, 'MATE_PEER_SANDBOX_API_URL')!.replace(/\/+$/, '');
  const name = clusterName(env, 'MATE_PEER_SANDBOX_NAME', 'folly');
  if (name === primary.kubeContext) {
    throw new ConfigError(
      `MATE_PEER_SANDBOX_NAME must differ from MATE_SANDBOX_KUBE_CONTEXT (${primary.kubeContext})`,
    );
  }
  const caFile = required(env, 'MATE_PEER_SANDBOX_CA_FILE');
  const serviceAccount = text(
    env,
    'MATE_PEER_SANDBOX_AUTH_SA',
    primary.kubeServiceAccount ?? 'mate-sandbox-admin',
  );
  const snapshots = readSnapshotConfig(env);
  const storageClass = env.MATE_PEER_SANDBOX_STORAGE_CLASS?.trim() || null;
  const runtimeList = env.MATE_PEER_SANDBOX_RUNTIME_CLASSES?.trim()
    ? runtimeClasses(env, 'MATE_PEER_SANDBOX_RUNTIME_CLASSES')
    : primary.runtimeClasses;
  const peerSandbox: SandboxConfig = {
    ...primary,
    namespace:
      env.MATE_PEER_SANDBOX_NAMESPACE?.trim() || primary.namespace || 'mate',
    nodeLabel: nodeLabel(env, 'MATE_PEER_SANDBOX_NODE_LABEL'),
    runtimeClasses: runtimeList,
    spares: integer(env, 'MATE_PEER_SANDBOX_SPARES', 0, 0),
    egressBandwidth: egressBandwidth(
      env,
      'MATE_PEER_SANDBOX_EGRESS_BANDWIDTH',
      '3M',
    ),
    kubeContext: name,
    kubePeers: [primary.kubeContext],
    checkoutMirror:
      gitUrl(env, 'MATE_PEER_SANDBOX_CHECKOUT_MIRROR') ??
      primary.checkoutMirror,
    snapshots: {
      ...(primary.snapshots ?? snapshots),
      storageClass,
      s3: null,
    },
    kthx: { ...primary.kthx, gcp: null },
  };
  return [
    {
      name,
      apiUrl,
      caFile,
      serviceAccount,
      sandbox: peerSandbox,
    },
  ];
}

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

export function readVoiceConfig(env: Env): VoiceConfig {
  const hash = env.MATE_SPEECH_ENGINE_KEY_SHA256?.trim().toLowerCase() || null;
  if (hash !== null && !/^[0-9a-f]{64}$/.test(hash)) {
    throw new ConfigError(
      'MATE_SPEECH_ENGINE_KEY_SHA256 must be the hex SHA-256 of the API key, 64 hex digits',
    );
  }
  let voices: VoiceOption[] = [];
  const rawVoices = env.MATE_VOICES?.trim();
  if (rawVoices) {
    try {
      voices = parseVoicesEnv(rawVoices);
    } catch (error) {
      throw new ConfigError(`MATE_VOICES: ${(error as Error).message}`);
    }
  }
  const realtime = voiceRealtime(env, voices);
  return {
    model: modelSpec(env, 'MATE_VOICE_MODEL', 'openai-codex/gpt-6-luna'),
    thinking: thinking(
      'MATE_VOICE_THINKING',
      text(env, 'MATE_VOICE_THINKING', 'off'),
    ),
    timeoutMs: integer(env, 'MATE_VOICE_TIMEOUT_MS', 20_000, 1_000),
    fillerMs: integer(env, 'MATE_VOICE_FILLER_MS', 1_200, 0),
    speechEngineKeySha256: hash,
    voices,
    realtime,
    web: webVoice(
      env,
      realtime
        ? {
            model: realtime.model,
            maxDurationSecs: realtime.maxDurationSecs,
          }
        : null,
      voices,
    ),
  };
}

function elevenLabsApi(env: Env): string {
  const api = text(env, 'MATE_ELEVENLABS_API', 'https://api.elevenlabs.io');
  if (!URL.canParse(api) || new URL(api).protocol !== 'https:') {
    throw new ConfigError(
      `MATE_ELEVENLABS_API must be an https URL, got ${api}`,
    );
  }
  return api;
}

function voiceRealtime(
  env: Env,
  voices: readonly VoiceOption[],
): VoiceRealtimeConfig | null {
  const rawModel = env.MATE_VOICE_REALTIME_MODEL?.trim();
  if (!rawModel) return null;
  if (!isRealtimeModel(rawModel)) {
    throw new ConfigError(
      `MATE_VOICE_REALTIME_MODEL must be one of ${REALTIME_MODELS.join(', ')}, got ${rawModel}`,
    );
  }
  const keyFile = env.MATE_ELEVENLABS_KEY_FILE?.trim();
  if (!keyFile) {
    throw new ConfigError(
      'MATE_ELEVENLABS_KEY_FILE is required when MATE_VOICE_REALTIME_MODEL is set',
    );
  }
  const discordVoice = env.MATE_DISCORD_VOICE_ID?.trim();
  const webVoiceEnv = env.MATE_WEB_VOICE_ID?.trim();
  const voiceKey = discordVoice
    ? 'MATE_DISCORD_VOICE_ID'
    : webVoiceEnv
      ? 'MATE_WEB_VOICE_ID'
      : 'MATE_VOICES';
  const voiceId = discordVoice || webVoiceEnv || voices[0]?.voiceId || '';
  if (!voiceId) {
    throw new ConfigError(
      'MATE_DISCORD_VOICE_ID, MATE_WEB_VOICE_ID, or MATE_VOICES is required when MATE_VOICE_REALTIME_MODEL is set',
    );
  }
  if (!VOICE_ID_PATTERN.test(voiceId)) {
    throw new ConfigError(`${voiceKey} must be a voice id, got ${voiceId}`);
  }
  const maxDurationSecs = integer(
    env,
    'MATE_VOICE_REALTIME_MAX_DURATION_SECS',
    REALTIME_DEFAULT_MAX_DURATION_SECS,
    60,
  );
  if (maxDurationSecs > 7_200) {
    throw new ConfigError(
      `MATE_VOICE_REALTIME_MAX_DURATION_SECS must be at most 7200, got ${maxDurationSecs}`,
    );
  }
  return {
    api: elevenLabsApi(env),
    keyFile,
    model: rawModel,
    voiceId,
    voices,
    connectTimeoutMs: integer(env, 'MATE_WEB_CONNECT_TIMEOUT_MS', 10_000, 100),
    maxDurationSecs,
  };
}

function webVoice(
  env: Env,
  realtime: WebVoiceConfig['realtime'] = null,
  voices: readonly VoiceOption[] = [],
): WebVoiceConfig | null {
  const keyFile = env.MATE_ELEVENLABS_KEY_FILE?.trim();
  if (!keyFile) return null;
  const webVoiceEnv = env.MATE_WEB_VOICE_ID?.trim();
  const voiceId = webVoiceEnv || voices[0]?.voiceId || '';
  if (!voiceId) {
    throw new ConfigError('MATE_WEB_VOICE_ID is required');
  }
  if (!VOICE_ID_PATTERN.test(voiceId)) {
    throw new ConfigError(
      `MATE_WEB_VOICE_ID must be a voice id, got ${voiceId}`,
    );
  }
  return {
    api: elevenLabsApi(env),
    keyFile,
    voiceId,
    voices,
    ttsModel: text(env, 'MATE_WEB_TTS_MODEL', 'eleven_v4_turbo'),
    connectTimeoutMs: integer(env, 'MATE_WEB_CONNECT_TIMEOUT_MS', 10_000, 100),
    scribeRedialCap: integer(env, 'MATE_WEB_SCRIBE_REDIAL_CAP', 5, 0),
    idleMs: integer(env, 'MATE_WEB_CALL_IDLE_MS', 5 * 60_000, 1_000),
    realtime,
  };
}

function leetify(env: Env): LeetifyConfig | null {
  const keyFile = env.MATE_LEETIFY_KEY_FILE?.trim();
  if (!keyFile) return null;
  const api = text(env, 'MATE_LEETIFY_API', LEETIFY_API_DEFAULT);
  if (!URL.canParse(api) || new URL(api).protocol !== 'https:') {
    throw new ConfigError(`MATE_LEETIFY_API must be an https URL, got ${api}`);
  }
  return { api, keyFile };
}

const REX_FLEET_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function readWebConfig(env: Env): WebConfig {
  const primaryIssuers = httpUrls(env, 'MATE_PROXY_ISSUER');
  const extraIssuersRaw = httpUrls(env, 'MATE_PROXY_EXTRA_ISSUERS');
  if (primaryIssuers.length === 0 && extraIssuersRaw.length > 0) {
    throw new ConfigError(
      'MATE_PROXY_EXTRA_ISSUERS requires MATE_PROXY_ISSUER',
    );
  }
  const [issuer, ...restPrimary] = primaryIssuers;
  const extraIssuers = [
    ...new Set([...restPrimary, ...extraIssuersRaw]),
  ].filter((entry) => entry !== issuer);
  const rexHost = env.MATE_REX_HOST?.trim();
  if (rexHost && !/^rex\.[a-z0-9-]+\.ts\.net$/.test(rexHost))
    throw new ConfigError('MATE_REX_HOST must name the Rex tailnet device');
  const rexTallboyHost = env.MATE_REX_TALLBOY_HOST?.trim();
  if (rexTallboyHost && (!rexHost || rexTallboyHost !== `tallboy-${rexHost}`))
    throw new ConfigError(
      'MATE_REX_TALLBOY_HOST must name Tallboy Rex on the same tailnet',
    );
  const rexFleetHosts = [
    ...new Set(
      (env.MATE_REX_FLEET_HOSTS ?? '')
        .split(',')
        .map((entry) => entry.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  if (rexFleetHosts.length > 0 && !rexHost)
    throw new ConfigError('MATE_REX_FLEET_HOSTS requires MATE_REX_HOST');
  for (const host of rexFleetHosts) {
    if (!REX_FLEET_LABEL.test(host) || host === 'rex' || host === 'tallboy') {
      throw new ConfigError(
        `MATE_REX_FLEET_HOSTS holds an invalid fleet host: ${host}`,
      );
    }
  }
  const bookmarkUrl = httpUrl(env, 'MATE_BOOKMARK_URL');
  const workerDashboardUrl = httpUrl(env, 'MATE_WORKER_DASHBOARD_URL');
  return {
    ...(bookmarkUrl ? { bookmarkUrl } : {}),
    ...(rexHost ? { rexHost } : {}),
    ...(rexTallboyHost ? { rexTallboyHost } : {}),
    ...(rexFleetHosts.length > 0 ? { rexFleetHosts } : {}),
    ...(workerDashboardUrl ? { workerDashboardUrl } : {}),
    port: integer(env, 'MATE_WEB_PORT', 8081),
    ...(env.MATE_OWNER_LOGIN?.trim()
      ? { ownerLogin: env.MATE_OWNER_LOGIN.trim().toLowerCase() }
      : {}),
    peopleFile: env.MATE_PEOPLE_FILE?.trim() || null,
    ...(env.MATE_DEVICE_VOICE_TOKEN_FILE?.trim()
      ? { deviceVoiceTokenFile: env.MATE_DEVICE_VOICE_TOKEN_FILE.trim() }
      : {}),
    trustedProxies: (env.MATE_WEB_TRUSTED_PROXIES ?? '')
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean),
    ...(env.MATE_CREW_PROXY_ISSUER?.trim()
      ? { crewProxyIssuer: env.MATE_CREW_PROXY_ISSUER.trim() }
      : {}),
    ...(issuer
      ? {
          proxyAuth: {
            issuer,
            ...(extraIssuers.length > 0 ? { extraIssuers } : {}),
            audience: text(env, 'MATE_PROXY_AUDIENCE', 'mate'),
            subject: text(
              env,
              'MATE_PROXY_SUBJECT',
              'system:serviceaccount:kthx-engine:kthx-proxy',
            ),
          },
        }
      : {}),
  };
}

function readKthxSitesConfig(env: Env): KthxSitesConfig | null {
  const internalUrl = httpUrl(env, 'MATE_KTHX_INTERNAL_URL');
  if (!internalUrl) return null;
  const tokenFile = text(
    env,
    'MATE_KTHX_TOKEN_FILE',
    '/var/run/mate/kthx-token/token',
  );
  const publicZone = text(env, 'MATE_KTHX_PUBLIC_ZONE', 'kthx.dev')
    .replace(/^\.+/, '')
    .toLowerCase();
  return {
    internalUrl: internalUrl.replace(/\/+$/, ''),
    tokenFile,
    publicZone,
  };
}

function readIdentityDomain(env: Env): string {
  const raw = env.MATE_IDENTITY_DOMAIN?.trim().toLowerCase() ?? '';
  return raw || 'kthx.dev';
}

function readCredentialTtlMs(env: Env): number {
  const secs = integer(env, 'MATE_CREDENTIAL_TTL_SECONDS', 300, 30);
  return Math.min(secs, 3600) * 1000;
}

function readGithubAllowedRepos(env: Env): readonly string[] {
  return [
    ...new Set(
      (env.MATE_GITHUB_ALLOWED_REPOS ?? '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

export function readMateRole(env: Env): MateRole {
  const raw = (env.MATE_ROLE ?? 'primary').trim().toLowerCase();
  if (raw === 'primary' || raw === 'edge' || raw === 'sessions') return raw;
  throw new ConfigError(
    `MATE_ROLE must be primary, sessions or edge, got ${raw}`,
  );
}

export function readEdgeConfig(env: Env): EdgeConfig {
  refuseRenamed(env);
  const voice = readVoiceConfig(env).web;
  if (!voice) {
    throw new ConfigError('MATE_ELEVENLABS_KEY_FILE is required in edge mode');
  }
  if (!voice.realtime) {
    throw new ConfigError('MATE_VOICE_REALTIME_MODEL is required in edge mode');
  }
  const deviceVoiceTokenFile = env.MATE_DEVICE_VOICE_TOKEN_FILE?.trim() || '';
  if (!deviceVoiceTokenFile) {
    throw new ConfigError(
      'MATE_DEVICE_VOICE_TOKEN_FILE is required in edge mode',
    );
  }
  return {
    port: integer(env, 'MATE_PORT', 8080),
    webPort: integer(env, 'MATE_WEB_PORT', 8081),
    voice,
    deviceVoiceTokenFile,
    mcp: mcpGateway(env),
  };
}

export function readConfig(env: Env): Config {
  refuseRenamed(env);
  const sandbox = readSandboxConfig(env);
  const peerSandboxes = readPeerSandboxConfig(env, sandbox);
  return {
    token: required(env, 'DISCORD_TOKEN'),
    guildId: required(env, 'MATE_GUILD_ID'),
    ...(env.MATE_VOICE_GUILD_IDS?.trim()
      ? { voiceGuildIds: ids(env, 'MATE_VOICE_GUILD_IDS') }
      : {}),
    ...(env.MATE_DISCORD_OWNER_ID?.trim()
      ? { discordOwnerId: env.MATE_DISCORD_OWNER_ID.trim() }
      : {}),
    voiceTranscripts: env.MATE_VOICE_TRANSCRIPT_REPLIES === 'true',
    allowedUserIds: ids(env, 'MATE_ALLOWED_USER_IDS'),
    allowedChannelIds: ids(env, 'MATE_ALLOWED_CHANNEL_IDS'),
    quietMs: integer(env, 'MATE_QUIET_MINUTES', 30) * 60_000,
    maxTurnsPerThread: integer(env, 'MATE_MAX_TURNS_PER_THREAD', 30),
    maxTurnsPerDay: integer(env, 'MATE_MAX_TURNS_PER_DAY', 120),
    maxConcurrent: cap(env, 'MATE_MAX_CONCURRENT'),
    maxSandboxes: cap(env, 'MATE_MAX_SANDBOXES'),
    port: integer(env, 'MATE_PORT', 8080),
    sandbox,
    ...(peerSandboxes.length > 0 ? { peerSandboxes } : {}),
    brain: readBrainConfig(env),
    voice: readVoiceConfig(env),
    leetify: leetify(env),
    githubApp: githubApp(env, sandbox.checkoutRepo),
    sshKeyFile: env.MATE_SSH_KEY_FILE?.trim() || null,
    talosconfigFile: env.MATE_TALOSCONFIG_FILE?.trim() || null,
    slack: slack(env),
    web: readWebConfig(env),
    kthxSites: readKthxSitesConfig(env),
    identityDomain: readIdentityDomain(env),
    credentialTtlMs: readCredentialTtlMs(env),
    githubAllowedRepos: readGithubAllowedRepos(env),
  };
}

export function readSessionConfig(env: Env) {
  return {
    port: integer(env, 'MATE_WEB_PORT', 8081),
    issuer: required(env, 'MATE_CREW_PROXY_ISSUER'),
    peopleFile: required(env, 'MATE_PEOPLE_FILE'),
    ownerLogin: required(env, 'MATE_OWNER_LOGIN').toLowerCase(),
    databaseUrl: required(env, 'DATABASE_URL'),
    databaseCaFile: text(env, 'MATE_DB_CA_FILE', '/var/run/mate/db-ca/ca.crt'),
  };
}
