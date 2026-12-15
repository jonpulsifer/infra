import { GOOGLE_JWKS } from './identity.ts';

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

export interface Config {
  readonly zone: string;
  readonly controlHost: string | null;
  readonly identityHost: string | null;
  readonly identityHeader: string;
  readonly bucket: string | null;
  readonly sitesBucket: string;
  readonly idAudiences: readonly string[];
  readonly jwksUrl: string;
  readonly databaseUrl: string;
  readonly meKey: string;
  readonly mePreviousKey: string | null;
  readonly pgKey: string;
  readonly adminLogins: readonly string[];
  readonly pgPrefix: string;
  readonly maxDbBytes: number;
  readonly maxCollections: number;
  readonly aiUrl: string;
  readonly aiKey: string | null;
  readonly aiModel: string;
  readonly aiModels: readonly string[];
  readonly aiMaxTokens: number;
  readonly aiBuildMaxTokens: number;
  readonly aiBuildModel: string;
  readonly aiBuildFallbackModel: string | null;
  readonly trustedProxies: readonly string[];
  readonly tailnetProxies: readonly string[];
  readonly engine: EngineConfig | null;
  readonly internalSubjects: readonly string[];
  readonly consoleUrl: string | null;
  readonly port: number;
}

export interface EngineConfig {
  readonly issuer: string;
  readonly extraIssuers?: readonly string[];
  readonly audience: string;
  readonly subject: string;
}

type Env = Record<string, string | undefined>;

const KEY_BYTES = 32;

function required(env: Env, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new ConfigError(`${name} is not set`);
  return value;
}

function positive(raw: string | undefined, fallback: number): number {
  const asked = Number(raw?.trim() ?? '');
  return Number.isFinite(asked) && asked > 0 ? asked : fallback;
}

function peers(raw: string | undefined): readonly string[] {
  return (raw ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
}

const byteLength = (value: string): number =>
  new TextEncoder().encode(value).byteLength;

function longEnough(name: string, value: string): string {
  if (byteLength(value) < KEY_BYTES) {
    throw new ConfigError(`${name} is shorter than ${KEY_BYTES} bytes`);
  }
  return value;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

function validateIssuerUrl(raw: string, varName: string): string {
  const normalized = raw.trim().replace(/\/+$/, '');
  let url: URL;
  try {
    url = new URL(normalized);
  } catch {
    throw new ConfigError(`${varName} is not a URL`);
  }
  const secure =
    url.protocol === 'https:' ||
    (url.protocol === 'http:' && LOOPBACK.has(url.hostname));
  if (!secure) throw new ConfigError(`${varName} must be https`);
  return normalized;
}

function engineConfig(
  env: Env,
  controlHost: string | null,
): EngineConfig | null {
  const primaryRaw = peers(env.KTHX_ENGINE_ISSUER);
  const extraRaw = peers(env.KTHX_ENGINE_EXTRA_ISSUERS);
  if (primaryRaw.length === 0) {
    if (extraRaw.length > 0) {
      throw new ConfigError(
        'KTHX_ENGINE_EXTRA_ISSUERS needs KTHX_ENGINE_ISSUER',
      );
    }
    return null;
  }
  const primaryList = primaryRaw.map((entry) =>
    validateIssuerUrl(entry, 'KTHX_ENGINE_ISSUER'),
  );
  const extraList = extraRaw.map((entry) =>
    validateIssuerUrl(entry, 'KTHX_ENGINE_EXTRA_ISSUERS'),
  );
  const issuer = primaryList[0]!;
  const extraIssuers = [
    ...new Set([...primaryList.slice(1), ...extraList]),
  ].filter((entry) => entry !== issuer);
  const audience = env.KTHX_ENGINE_AUDIENCE?.trim() || null;
  const subject = env.KTHX_ENGINE_SUBJECT?.trim() || null;
  if (audience === null || subject === null) {
    throw new ConfigError(
      'KTHX_ENGINE_ISSUER needs KTHX_ENGINE_AUDIENCE and KTHX_ENGINE_SUBJECT',
    );
  }
  if (controlHost === null) {
    throw new ConfigError('KTHX_ENGINE_ISSUER needs KTHX_CONTROL_HOST');
  }
  return {
    issuer,
    ...(extraIssuers.length > 0 ? { extraIssuers } : {}),
    audience,
    subject,
  };
}

function consoleUrl(env: Env): string | null {
  const raw = env.KTHX_CONSOLE_URL?.trim() || null;
  if (raw === null) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError('KTHX_CONSOLE_URL is not a URL');
  }
  if (url.protocol !== 'https:') {
    throw new ConfigError('KTHX_CONSOLE_URL must be https');
  }
  return url.href;
}

export function readConfig(env: Env = Bun.env): Config {
  const previous = env.KTHX_ME_KEY_PREVIOUS?.trim();
  const zone = env.KTHX_ZONE?.trim().toLowerCase() || 'kthx.dev';
  const controlHost = env.KTHX_CONTROL_HOST?.trim().toLowerCase() || null;
  if (
    controlHost !== null &&
    (controlHost === zone || controlHost.endsWith(`.${zone}`))
  ) {
    throw new ConfigError(`KTHX_CONTROL_HOST must be outside ${zone}`);
  }
  const identityHost = env.KTHX_IDENTITY_HOST?.trim().toLowerCase() || null;
  const tailnetProxies = peers(env.KTHX_TAILNET_PROXIES);
  if (identityHost !== null) {
    if (identityHost === zone || identityHost.endsWith(`.${zone}`)) {
      throw new ConfigError(`KTHX_IDENTITY_HOST must be outside ${zone}`);
    }
    if (identityHost === controlHost) {
      throw new ConfigError('KTHX_IDENTITY_HOST must not be KTHX_CONTROL_HOST');
    }
    if (tailnetProxies.length === 0) {
      throw new ConfigError(
        'KTHX_IDENTITY_HOST needs KTHX_TAILNET_PROXIES: the hop whose identity header is believed',
      );
    }
  }
  const aiModel = env.KTHX_AI_MODEL?.trim() || 'minimax-m3';
  const aiModels = (env.KTHX_AI_MODELS ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
  if (aiModels.length > 0 && !aiModels.includes(aiModel)) {
    throw new ConfigError(
      `KTHX_AI_MODEL ${aiModel} is not one of KTHX_AI_MODELS`,
    );
  }
  const aiBuildModel = env.KTHX_AI_BUILD_MODEL?.trim() || aiModel;
  const aiBuildFallbackModel = env.KTHX_AI_BUILD_FALLBACK_MODEL?.trim() || null;
  for (const named of [aiBuildModel, aiBuildFallbackModel]) {
    if (named === null || aiModels.length === 0 || aiModels.includes(named)) {
      continue;
    }
    throw new ConfigError(`build model ${named} is not one of KTHX_AI_MODELS`);
  }
  const aiMaxTokens = positive(env.KTHX_AI_MAX_TOKENS, 4096);
  return {
    zone,
    controlHost,
    identityHost,
    identityHeader:
      env.KTHX_IDENTITY_HEADER?.trim().toLowerCase() || 'tailscale-user-login',
    bucket: env.KTHX_BUCKET?.trim() || null,
    sitesBucket: required(env, 'KTHX_SITES_BUCKET'),
    idAudiences: peers(env.KTHX_ID_AUDIENCES),
    jwksUrl: GOOGLE_JWKS,
    databaseUrl: required(env, 'DATABASE_URL'),
    meKey: longEnough('KTHX_ME_KEY', required(env, 'KTHX_ME_KEY')),
    mePreviousKey:
      previous === undefined
        ? null
        : longEnough('KTHX_ME_KEY_PREVIOUS', previous),
    pgKey: longEnough('KTHX_PG_KEY', required(env, 'KTHX_PG_KEY')),
    adminLogins: (env.KTHX_ADMIN_LOGINS ?? '')
      .split(',')
      .map((entry) => entry.trim().toLowerCase())
      .filter((entry) => entry !== ''),
    pgPrefix: 'kthx',
    maxDbBytes: 256 * 1024 * 1024,
    maxCollections: 256,
    aiUrl: (env.KTHX_AI_URL?.trim() || 'https://opencode.ai/zen/v1').replace(
      /\/+$/,
      '',
    ),
    aiKey: env.KTHX_AI_KEY?.trim() || null,
    aiModel,
    aiModels,
    aiMaxTokens,
    aiBuildMaxTokens: positive(env.KTHX_AI_BUILD_MAX_TOKENS, aiMaxTokens),
    aiBuildModel,
    aiBuildFallbackModel,
    trustedProxies: peers(env.KTHX_TRUSTED_PROXIES),
    tailnetProxies,
    engine: engineConfig(env, controlHost),
    internalSubjects:
      env.KTHX_INTERNAL_SUBJECTS !== undefined
        ? peers(env.KTHX_INTERNAL_SUBJECTS)
        : [
            ...(env.KTHX_ENGINE_SUBJECT?.trim()
              ? [env.KTHX_ENGINE_SUBJECT.trim()]
              : []),
            'system:serviceaccount:mate:mate',
            'system:serviceaccount:kthx-engine:kthx-proxy',
          ],
    consoleUrl: consoleUrl(env),
    port: Number(env.PORT?.trim() || 8080),
  };
}
