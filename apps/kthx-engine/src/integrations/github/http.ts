export type Fetcher = (request: Request) => Promise<Response>;

export type AuthorizationProvider = () => string | Promise<string>;

export interface GitHubEndpoint {
  readonly baseUrl: string;
  readonly authorization: AuthorizationProvider;
  readonly onUnauthorized?: (
    authorization: string,
  ) => 'retry' | Error | Promise<'retry' | Error>;
  readonly fetch?: Fetcher;
}

export type GitHubAccessCode = 'ACCESS_LOST' | 'RATE_LIMITED' | 'UNAVAILABLE';

export class GitHubAccessError extends Error {
  override readonly name = 'GitHubAccessError';

  constructor(
    readonly code: GitHubAccessCode,
    readonly method: string,
    readonly url: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(`${method} ${url} failed with ${status}: ${body}`);
  }
}

export const TRANSIENT_ATTEMPTS = 3;

export const TRANSIENT_BACKOFF_MS: readonly number[] = [1_000, 4_000];

export async function retryTransient<Result>(
  attempt: () => Promise<Result>,
  sleep: (ms: number) => Promise<void> = (ms) => Bun.sleep(ms),
): Promise<Result> {
  for (let index = 0; ; index += 1) {
    try {
      return await attempt();
    } catch (cause) {
      const fatal =
        cause instanceof GitHubAccessError && cause.code === 'ACCESS_LOST';
      const wait = TRANSIENT_BACKOFF_MS[index];
      if (fatal || index >= TRANSIENT_ATTEMPTS - 1 || wait === undefined) {
        throw cause;
      }
      await sleep(wait);
    }
  }
}

const API_VERSION = '2022-11-28';

const RATE_LIMIT_REMAINING = 'X-RateLimit-Remaining';

function classify(response: Response): GitHubAccessCode {
  if (response.status === 429) return 'RATE_LIMITED';
  if (response.status === 403) {
    return response.headers.get(RATE_LIMIT_REMAINING) === '0'
      ? 'RATE_LIMITED'
      : 'ACCESS_LOST';
  }
  if (response.status === 401 || response.status === 404) return 'ACCESS_LOST';
  return 'UNAVAILABLE';
}

interface RequestOptions {
  method: string;
  path: string;
  body?: unknown;
  accept?: string;
  tolerate?: readonly number[];
}

export class GitHubHttp {
  constructor(private readonly endpoint: GitHubEndpoint) {}

  async json<Result>(options: RequestOptions): Promise<Result | null> {
    const response = await this.send(options);
    if (response === null) return null;
    return (await response.json()) as Result;
  }

  async bytes(options: RequestOptions): Promise<Uint8Array> {
    const response = await this.send(options);
    if (response === null) {
      throw new TypeError('a tolerated status cannot return bytes');
    }
    return new Uint8Array(await response.arrayBuffer());
  }

  async send(options: RequestOptions): Promise<Response | null> {
    const url = `${this.endpoint.baseUrl}${options.path}`;
    for (let attempt = 0; ; attempt += 1) {
      const authorization = await this.endpoint.authorization();
      const headers: Record<string, string> = {
        Accept: options.accept ?? 'application/vnd.github+json',
        Authorization: authorization,
        'X-GitHub-Api-Version': API_VERSION,
      };
      if (options.body !== undefined) {
        headers['Content-Type'] = 'application/json';
      }

      const request = new Request(url, {
        method: options.method,
        headers,
        body:
          options.body === undefined ? undefined : JSON.stringify(options.body),
      });

      const send = this.endpoint.fetch ?? ((input: Request) => fetch(input));
      const response = await send(request);

      if (response.ok) return response;
      if (options.tolerate?.includes(response.status)) return null;
      if (
        response.status === 401 &&
        this.endpoint.onUnauthorized !== undefined &&
        attempt === 0
      ) {
        const outcome = await this.endpoint.onUnauthorized(authorization);
        if (outcome === 'retry') continue;
        throw outcome;
      }
      throw new GitHubAccessError(
        classify(response),
        options.method,
        url,
        response.status,
        await response.text(),
      );
    }
  }
}
