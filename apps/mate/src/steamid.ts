export const STEAM64_BASE = 76561197960265728n;
const STEAM64 = /^7656119\d{10}$/;
const ACCOUNT_ID = /^\d{1,10}$/;
const LEGACY = /^(?:STEAM_[0-5]|\[U:1):([0-4]):(\d+)\]?$/i;
const UNIVERSE_ACCOUNT = /^\[U:1:(\d+)\]$/i;
const VANITY = /^[A-Za-z0-9_-]{2,32}$/;
const LEETIFY_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const STEAM_PROFILE = 'https://steamcommunity.com';
const RESOLVE_TIMEOUT_MS = 8_000;

export interface SteamIdOptions {
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}

export function isLeetifyId(value: string): boolean {
  return LEETIFY_ID.test(value.trim());
}

export function steam64ForAccount(accountId: bigint | number | string): string {
  const id = BigInt(accountId);
  if (id < 0n || id > 4_294_967_295n) {
    throw new Error('That Steam account ID is out of range.');
  }
  return (STEAM64_BASE + id).toString();
}

export function accountIdForSteam64(steam64: string): string {
  return (BigInt(steam64) - STEAM64_BASE).toString();
}

export async function resolveSteam64(
  input: string,
  options: SteamIdOptions = {},
): Promise<string> {
  const value = input.trim();
  if (!value)
    throw new Error('Provide a Steam ID, vanity name, or profile URL.');
  const direct = resolveSteam64Locally(value);
  if (direct) return direct;
  const vanity = vanityOf(value);
  if (!vanity) {
    throw new Error(
      `"${value}" is not a Steam ID, vanity name, or profile URL.`,
    );
  }
  return lookupVanity(vanity, options);
}

export function resolveSteam64Locally(value: string): string | null {
  const text = value.trim();
  if (STEAM64.test(text)) return text;
  if (ACCOUNT_ID.test(text)) return steam64ForAccount(text);
  const legacy = LEGACY.exec(text);
  if (legacy) {
    const [, auth = '0', id = '0'] = legacy;
    return steam64ForAccount(BigInt(id) * 2n + BigInt(auth));
  }
  const unified = UNIVERSE_ACCOUNT.exec(text);
  if (unified?.[1]) return steam64ForAccount(unified[1]);
  const profile = /steamcommunity\.com\/profiles\/(\d{17})/i.exec(text);
  if (profile?.[1]) return profile[1];
  return null;
}

export function vanityOf(value: string): string | null {
  const text = value.trim();
  const url = /steamcommunity\.com\/id\/([^/?#\s]+)/i.exec(text);
  const candidate = url?.[1] ?? text;
  if (!VANITY.test(candidate)) return null;
  if (/^\d+$/.test(candidate)) return null;
  return candidate;
}

async function lookupVanity(
  vanity: string,
  options: SteamIdOptions,
): Promise<string> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(
    `${STEAM_PROFILE}/id/${encodeURIComponent(vanity)}/?xml=1`,
    {
      method: 'GET',
      headers: { accept: 'application/xml' },
      signal: AbortSignal.timeout(options.timeoutMs ?? RESOLVE_TIMEOUT_MS),
    },
  );
  if (!response.ok) {
    throw new Error(`Steam returned HTTP ${response.status} for "${vanity}".`);
  }
  const body = await response.text();
  const found = /<steamID64>(\d{17})<\/steamID64>/.exec(body);
  if (!found?.[1]) {
    throw new Error(`No Steam profile found for "${vanity}".`);
  }
  return found[1];
}
