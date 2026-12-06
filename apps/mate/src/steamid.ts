/**
 * Steam IDs arrive in half a dozen shapes: the 17-digit Steam64 ID, the
 * account ID that shows up as Steam32, the older `STEAM_0:0:29152` and
 * `[U:1:58304]` forms, a vanity name, and the profile URL people paste from
 * their browser. Every shape resolves to one Steam64 ID here, so a lookup
 * tool accepts whatever the owner says.
 */

/** What every individual account's Steam64 ID starts with. */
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

/** A Leetify user ID is a UUID; anything else Steam-shaped resolves to Steam64. */
export function isLeetifyId(value: string): boolean {
  return LEETIFY_ID.test(value.trim());
}

/** The Steam64 ID as a decimal string: `76561197960382336`. */
export function steam64ForAccount(accountId: bigint | number | string): string {
  const id = BigInt(accountId);
  if (id < 0n || id > 4_294_967_295n) {
    throw new Error('That Steam account ID is out of range.');
  }
  return (STEAM64_BASE + id).toString();
}

/** The account ID an older ID form or a Steam64 ID carries. */
export function accountIdForSteam64(steam64: string): string {
  return (BigInt(steam64) - STEAM64_BASE).toString();
}

/**
 * A Steam64 ID from whatever the caller was given. A vanity name or profile
 * URL is looked up at the Steam Community, which needs a network request.
 */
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

/** The shapes that need no network request, or null for a vanity name. */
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

/** The vanity name in a name or a `steamcommunity.com/id/<name>` URL, or null. */
export function vanityOf(value: string): string | null {
  const text = value.trim();
  const url = /steamcommunity\.com\/id\/([^/?#\s]+)/i.exec(text);
  const candidate = url?.[1] ?? text;
  if (!VANITY.test(candidate)) return null;
  // A bare number is an account ID, not a vanity, and was resolved already.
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
