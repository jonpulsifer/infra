export type Fetcher = (request: Request) => Promise<Response>;

export type TokenProvider = () => string | Promise<string>;

const SCOPE = 'https://www.googleapis.com/auth/cloud-platform';

const GRANT = 'urn:ietf:params:oauth:grant-type:token-exchange';
const ACCESS_TOKEN = 'urn:ietf:params:oauth:token-type:access_token';
const JWT = 'urn:ietf:params:oauth:token-type:jwt';

const EXPIRY_SKEW_MS = 60_000;

export interface FederationConfig {
  readonly audience: string;
  readonly tokenUrl: string;
  readonly tokenPath: string;
  readonly impersonationUrl: string | null;
}

export interface FederationOptions extends FederationConfig {
  readonly fetch?: Fetcher;
  readonly readToken?: (path: string) => Promise<string>;
  readonly now?: () => number;
}

export class FederationError extends Error {
  override readonly name = 'FederationError';
}

interface CachedToken {
  readonly value: string;
  readonly expiresAt: number;
}

export function workloadIdentityToken(
  options: FederationOptions,
): TokenProvider {
  let cached: CachedToken | null = null;
  let inflight: Promise<CachedToken> | null = null;

  const clock = () => options.now?.() ?? Date.now();

  return async (): Promise<string> => {
    const current = cached;
    if (current !== null && clock() < current.expiresAt - EXPIRY_SKEW_MS) {
      return current.value;
    }
    if (inflight === null) {
      inflight = exchange(options, clock).finally(() => {
        inflight = null;
      });
    }
    cached = await inflight;
    return cached.value;
  };
}

async function exchange(
  options: FederationOptions,
  clock: () => number,
): Promise<CachedToken> {
  const subject = (await readProjectedToken(options)).trim();
  if (subject === '') {
    throw new FederationError(
      `the projected token at ${options.tokenPath} is empty: this process cannot reach a cloud Target`,
    );
  }

  const federated = await post<{
    access_token?: string;
    expires_in?: number;
  }>(options, options.tokenUrl, {
    audience: options.audience,
    grantType: GRANT,
    requestedTokenType: ACCESS_TOKEN,
    scope: SCOPE,
    subjectTokenType: JWT,
    subjectToken: subject,
  });
  const value = federated.access_token;
  if (value === undefined) {
    throw new FederationError('the token exchange returned no access token');
  }
  const expiresAt = clock() + (federated.expires_in ?? 3600) * 1_000;

  if (options.impersonationUrl === null) {
    return { value, expiresAt };
  }

  const impersonated = await post<{
    accessToken?: string;
    expireTime?: string;
  }>(options, options.impersonationUrl, { scope: [SCOPE] }, value);
  const token = impersonated.accessToken;
  if (token === undefined) {
    throw new FederationError('impersonation returned no access token');
  }
  const expiry =
    impersonated.expireTime === undefined
      ? expiresAt
      : Date.parse(impersonated.expireTime);
  return {
    value: token,
    expiresAt: Number.isFinite(expiry) ? expiry : expiresAt,
  };
}

async function readProjectedToken(options: FederationOptions): Promise<string> {
  if (options.readToken !== undefined) {
    return options.readToken(options.tokenPath);
  }
  const file = Bun.file(options.tokenPath);
  if (!(await file.exists())) {
    throw new FederationError(
      `no projected token at ${options.tokenPath}: this process cannot reach a cloud Target. ` +
        'A pod needs a projected service account token volume whose audience is the workload-identity pool.',
    );
  }
  return file.text();
}

async function post<Result>(
  options: FederationOptions,
  url: string,
  body: unknown,
  bearer?: string,
): Promise<Result> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  if (bearer !== undefined) headers.Authorization = `Bearer ${bearer}`;

  const send = options.fetch ?? ((request: Request) => fetch(request));
  const response = await send(
    new Request(url, { method: 'POST', headers, body: JSON.stringify(body) }),
  );
  if (!response.ok) {
    throw new FederationError(
      `${url} refused the exchange with ${response.status}: ${await response.text()}`,
    );
  }
  return (await response.json()) as Result;
}
