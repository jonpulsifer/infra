import { createPrivateKey, createSign, type KeyObject } from 'node:crypto';
import type { RepositoryAccess } from './agents.ts';
import type { Clock } from './clock.ts';
import type { GitAuthor } from './lease.ts';
import type { Log } from './log.ts';

const GITHUB_API = 'https://api.github.com';
const REQUEST_TIMEOUT_MS = 10_000;
const JWT_SKEW_SECONDS = 60;
const JWT_LIFETIME_SECONDS = 540;
const REUSE_SLACK_MS = 5 * 60_000;
interface TokenScope {
  readonly repositories: readonly string[];
  readonly permissions: Readonly<Record<string, 'read' | 'write' | 'admin'>>;
}

const READ_PERMISSIONS = {
  contents: 'read',
  pull_requests: 'read',
  actions: 'read',
} as const;

const TOKEN_PERMISSIONS = {
  contents: 'write',
  pull_requests: 'write',
  actions: 'read',
} as const;

export const GIT_HTTPS_USERNAME = 'x-access-token';

export class GithubAppError extends Error {
  override readonly name = 'GithubAppError';
  constructor(
    readonly status: number,
    message: string,
    readonly kind: 'rate-limit' | 'access' | 'other' = status === 429
      ? 'rate-limit'
      : [401, 404].includes(status)
        ? 'access'
        : 'other',
    readonly retryAfterSeconds = 0,
  ) {
    super(message);
  }
}

export interface InstallationToken {
  readonly token: string;
  readonly expiresAt: number;
}

export interface GithubAppStatus {
  readonly installationId: number;
  readonly login: string;
  readonly expiresAt: number;
}

export interface DiscoveredRepo {
  readonly fullName: string;
  readonly owner: string;
  readonly name: string;
  readonly installationId: number;
  readonly private: boolean;
  readonly defaultBranch: string;
}

export interface GithubRepositorySession {
  request(
    path: string,
    method?: 'GET' | 'POST' | 'PUT',
    body?: object,
  ): Promise<unknown>;
  gitAuthorization(): string;
}

export interface GithubAppOptions {
  readonly appId: string;
  readonly privateKey: string;
  readonly owner: string;
  readonly repo: string;
  readonly extraRepos?: readonly string[];
  readonly turnTimeoutMs: number;
  readonly clock: Clock;
  readonly log: Log;
  readonly apiBase?: string;
  readonly timeoutMs?: number;
}

interface InstallationResponse {
  id?: number;
  app_slug?: string;
}

interface TokenResponse {
  token?: string;
  expires_at?: string;
}

interface UserResponse {
  id?: number;
}

function base64url(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

export class GithubApp {
  private readonly key: KeyObject;
  private readonly apiBase: string;
  private readonly timeoutMs: number;
  private readonly reuseFloorMs: number;
  private installationId: number | null = null;
  private slug: string | null = null;
  private botUserId: number | null = null;
  private held: InstallationToken | null = null;
  private readonly repoInstallations = new Map<
    string,
    { installationId: number; repoName: string }
  >();
  private discoveredRepos: {
    items: readonly DiscoveredRepo[];
    expiresAt: number;
  } | null = null;

  constructor(private readonly options: GithubAppOptions) {
    try {
      this.key = createPrivateKey(options.privateKey);
    } catch {
      throw new GithubAppError(0, 'github app private key does not parse');
    }
    this.apiBase = (options.apiBase ?? GITHUB_API).replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
    this.reuseFloorMs = options.turnTimeoutMs + REUSE_SLACK_MS;
  }

  get repositoryUrl(): string {
    return `https://github.com/${this.options.owner}/${this.options.repo}`;
  }

  get login(): string {
    return this.slug ? `${this.slug}[bot]` : 'unknown[bot]';
  }

  get botLogin(): string | null {
    return this.slug ? `${this.slug}[bot]` : null;
  }

  get author(): GitAuthor | null {
    if (!this.slug) return null;
    const name = `${this.slug}[bot]`;
    const email =
      this.botUserId !== null
        ? `${this.botUserId}+${name}@users.noreply.github.com`
        : `${name}@users.noreply.github.com`;
    return { name, email };
  }

  async token(): Promise<InstallationToken> {
    return await this.mint();
  }

  async repositoryToken(
    names: readonly string[],
    access: RepositoryAccess,
  ): Promise<InstallationToken> {
    const { owner, repo, extraRepos = [] } = this.options;
    const allowed = new Map(
      [repo, ...extraRepos].map((name) => [
        `${owner}/${name}`.toLowerCase(),
        name,
      ]),
    );
    const repositories = names.flatMap((name) => allowed.get(name) ?? []);
    if (!names.length || repositories.length !== names.length) {
      throw new GithubAppError(
        0,
        'repository scope is outside the configured GitHub App',
      );
    }
    return this.mint({
      repositories,
      permissions: access === 'read' ? { contents: 'read' } : TOKEN_PERMISSIONS,
    });
  }

  async scopedToken(
    repoFullName: string,
    permissions: Readonly<Record<string, string>>,
  ): Promise<InstallationToken> {
    const normalized = repoFullName.trim().toLowerCase();
    const slash = normalized.indexOf('/');
    if (
      !/^[a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+$/.test(normalized) ||
      ['.', '..'].includes(normalized.slice(slash + 1))
    ) {
      throw new GithubAppError(0, `invalid repository name: ${repoFullName}`);
    }
    const owner = normalized.slice(0, slash);
    const repo = normalized.slice(slash + 1);
    const cached = this.repoInstallations.get(normalized);
    let id = cached?.installationId;
    if (id === undefined) {
      const resp = await this.call(
        `/repos/${owner}/${repo}/installation`,
        this.jwt(),
      );
      if (!resp.ok) {
        throw await this.failure(resp, `find installation for ${normalized}`);
      }
      const payload = (await resp.json()) as InstallationResponse;
      if (typeof payload.id !== 'number') {
        throw new GithubAppError(
          resp.status,
          `find installation for ${normalized}: answer has no id`,
        );
      }
      id = payload.id;
      this.repoInstallations.set(normalized, {
        installationId: id,
        repoName: repo,
      });
    }
    const filtered: Record<string, 'read' | 'write' | 'admin'> =
      Object.create(null);
    if (!Object.keys(permissions).length)
      throw new GithubAppError(0, 'permissions must be scoped');
    for (const [k, v] of Object.entries(permissions)) {
      if (v !== 'read' && v !== 'write' && v !== 'admin')
        throw new GithubAppError(0, 'invalid permission level');
      filtered[k] = v;
    }
    try {
      return await this.mintOn(id, {
        repositories: [cached?.repoName ?? repo],
        permissions: filtered,
      });
    } catch (error) {
      if (error instanceof GithubAppError && error.status === 404) {
        this.repoInstallations.delete(normalized);
      }
      throw error;
    }
  }

  async withRepositorySession<T>(
    repo: string,
    permissions: Readonly<Record<string, 'read' | 'write'>>,
    use: (session: GithubRepositorySession) => Promise<T>,
  ): Promise<T> {
    const repository = repo.trim().toLowerCase();
    const { token } = await this.scopedToken(repository, permissions);
    const prefix = `/repos/${repository}`;
    try {
      return await use({
        request: async (path, requestedMethod, body) => {
          const method = requestedMethod ?? 'GET';
          if (
            path !== '' &&
            (!path.startsWith('/') ||
              path.includes('\\') ||
              path.startsWith('//') ||
              path.includes('#') ||
              !new URL(prefix + path, this.apiBase).pathname.startsWith(
                `${prefix}/`,
              ))
          ) {
            throw new GithubAppError(0, 'invalid repository endpoint');
          }
          const response = await this.call(prefix + path, token, {
            method,
            body: body === undefined ? undefined : JSON.stringify(body),
          });
          if (!response.ok)
            throw await this.failure(response, `repository ${method}`);
          const text = await response.text();
          return text ? (JSON.parse(text) as unknown) : null;
        },
        gitAuthorization: () =>
          `Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
      });
    } finally {
      await this.revoke(token).catch(() =>
        this.options.log.warn('could not revoke GitHub broker token'),
      );
    }
  }

  async listRepositories(
    options: { readonly refresh?: boolean } = {},
  ): Promise<readonly DiscoveredRepo[]> {
    const now = this.options.clock.now();
    if (
      !options.refresh &&
      this.discoveredRepos &&
      this.discoveredRepos.expiresAt > now
    ) {
      return this.discoveredRepos.items;
    }
    const instResp = await this.call(
      '/app/installations?per_page=100',
      this.jwt(),
    );
    if (!instResp.ok) {
      throw await this.failure(instResp, 'list app installations');
    }
    const installations = (await instResp.json()) as Array<{
      id?: number;
      app_slug?: string;
    }>;
    const repos: DiscoveredRepo[] = [];
    for (const inst of installations) {
      if (typeof inst.id !== 'number') continue;
      if (inst.app_slug && !this.slug) this.slug = inst.app_slug;
      const metaTokResp = await this.call(
        `/app/installations/${inst.id}/access_tokens`,
        this.jwt(),
        {
          method: 'POST',
          body: JSON.stringify({ permissions: { metadata: 'read' } }),
        },
      );
      if (!metaTokResp.ok) {
        throw await this.failure(
          metaTokResp,
          `mint discovery token for installation ${inst.id}`,
        );
      }
      const tokPayload = (await metaTokResp.json()) as TokenResponse;
      const tok = tokPayload.token;
      if (!tok) continue;
      try {
        let page = 1;
        for (;;) {
          const reposResp = await this.call(
            `/installation/repositories?per_page=100&page=${page}`,
            tok,
          );
          if (!reposResp.ok) {
            throw await this.failure(
              reposResp,
              'list installation repositories',
            );
          }
          const body = (await reposResp.json()) as {
            repositories?: Array<{
              full_name?: string;
              name?: string;
              private?: boolean;
              default_branch?: string;
              owner?: { login?: string };
            }>;
          };
          const batch = body.repositories ?? [];
          for (const item of batch) {
            const fullName = item.full_name?.trim().toLowerCase();
            const repoName = item.name?.trim();
            const ownerLogin = item.owner?.login?.trim();
            if (!fullName || !repoName || !ownerLogin) continue;
            this.repoInstallations.set(fullName, {
              installationId: inst.id,
              repoName,
            });
            repos.push({
              fullName,
              owner: ownerLogin,
              name: repoName,
              installationId: inst.id,
              private: Boolean(item.private),
              defaultBranch: item.default_branch?.trim() || 'main',
            });
          }
          if (batch.length < 100) break;
          page += 1;
        }
      } finally {
        await this.revoke(tok).catch(() => {});
      }
    }
    repos.sort((a, b) => a.fullName.localeCompare(b.fullName));
    this.discoveredRepos = { items: repos, expiresAt: now + 60_000 };
    return repos;
  }

  private async readToken(): Promise<InstallationToken> {
    const held = this.held;
    if (held && held.expiresAt - this.options.clock.now() > this.reuseFloorMs) {
      return held;
    }
    this.held = await this.mint({
      repositories: [this.options.repo],
      permissions: READ_PERMISSIONS,
    });
    return this.held;
  }

  async revoke(token: string): Promise<void> {
    if (this.held?.token === token) this.held = null;
    const response = await this.call('/installation/token', token, {
      method: 'DELETE',
    });
    if (!response.ok) throw await this.failure(response, 'revoke token');
    await response.text().catch(() => '');
  }

  async read<T>(path: string): Promise<T> {
    const { owner, repo } = this.options;
    const what = `read ${path.split('?')[0]}`;
    for (let attempt = 0; ; attempt += 1) {
      const { token } = await this.readToken();
      const response = await this.call(`/repos/${owner}/${repo}${path}`, token);
      if (response.ok) return (await response.json()) as T;
      if (response.status === 401 && attempt === 0) {
        if (this.held?.token === token) this.held = null;
        await response.text().catch(() => '');
        continue;
      }
      throw await this.failure(response, what);
    }
  }

  async preflight(): Promise<GithubAppStatus> {
    const minted = await this.readToken();
    this.held = minted;
    return {
      installationId: this.installationId ?? 0,
      login: this.login,
      expiresAt: minted.expiresAt,
    };
  }

  private async mint(
    scope: TokenScope = {
      repositories: [this.options.repo, ...(this.options.extraRepos ?? [])],
      permissions: TOKEN_PERMISSIONS,
    },
  ): Promise<InstallationToken> {
    const id = await this.installation();
    try {
      return await this.mintOn(id, scope);
    } catch (error) {
      if (!(error instanceof GithubAppError) || error.status !== 404)
        throw error;
      this.installationId = null;
      this.options.log.warn('github installation gone, rediscovering', {
        installationId: id,
      });
      return await this.mintOn(await this.installation(), scope);
    }
  }

  private async mintOn(
    id: number,
    scope: TokenScope,
  ): Promise<InstallationToken> {
    const response = await this.call(
      `/app/installations/${id}/access_tokens`,
      this.jwt(),
      {
        method: 'POST',
        body: JSON.stringify(scope),
      },
    );
    if (!response.ok) throw await this.failure(response, 'mint token');
    const payload = (await response.json()) as TokenResponse;
    const expiresAt = Date.parse(payload.expires_at ?? '');
    if (!payload.token || Number.isNaN(expiresAt)) {
      throw new GithubAppError(
        response.status,
        'mint token: answer has no token',
      );
    }
    if (this.slug !== null && this.botUserId === null) {
      await this.resolveBotUserId(payload.token);
    }
    this.options.log.info('github token minted', {
      installationId: id,
      login: this.login,
      expiresAt: new Date(expiresAt).toISOString(),
    });
    return { token: payload.token, expiresAt };
  }

  private async resolveBotUserId(token: string): Promise<void> {
    if (!this.slug) return;
    const login = `${this.slug}[bot]`;
    try {
      const response = await this.call(
        `/users/${encodeURIComponent(login)}`,
        token,
      );
      if (!response.ok) {
        const failure = await this.failure(response, `lookup ${login}`);
        this.options.log.warn('could not resolve github bot user id', {
          status: failure.status,
        });
        return;
      }
      const payload = (await response.json()) as UserResponse;
      if (
        typeof payload.id === 'number' &&
        Number.isInteger(payload.id) &&
        payload.id > 0
      ) {
        this.botUserId = payload.id;
      }
    } catch {
      this.options.log.warn('could not resolve github bot user id');
    }
  }

  private async installation(): Promise<number> {
    if (this.installationId !== null) return this.installationId;
    const { owner, repo } = this.options;
    const response = await this.call(
      `/repos/${owner}/${repo}/installation`,
      this.jwt(),
    );
    if (!response.ok) throw await this.failure(response, 'find installation');
    const payload = (await response.json()) as InstallationResponse;
    if (typeof payload.id !== 'number') {
      throw new GithubAppError(
        response.status,
        'find installation: answer has no id',
      );
    }
    this.installationId = payload.id;
    this.slug = payload.app_slug ?? null;
    this.options.log.info('github installation found', {
      installationId: payload.id,
      login: this.login,
      repository: `${owner}/${repo}`,
    });
    return payload.id;
  }

  private jwt(): string {
    const now = Math.floor(this.options.clock.now() / 1000);
    const header = base64url({ alg: 'RS256', typ: 'JWT' });
    const claims = base64url({
      iat: now - JWT_SKEW_SECONDS,
      exp: now + JWT_LIFETIME_SECONDS,
      iss: this.options.appId,
    });
    const signed = `${header}.${claims}`;
    const signer = createSign('RSA-SHA256');
    signer.update(signed);
    return `${signed}.${signer.sign(this.key, 'base64url')}`;
  }

  private async call(
    path: string,
    bearer: string,
    init: { method?: string; body?: string } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${bearer}`,
      'x-github-api-version': '2022-11-28',
    };
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    try {
      return await fetch(`${this.apiBase}${path}`, {
        method: init.method ?? 'GET',
        redirect: 'error',
        headers,
        body: init.body,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new GithubAppError(0, 'GitHub request failed.');
    }
  }

  private async failure(
    response: Response,
    what: string,
  ): Promise<GithubAppError> {
    const { status, headers } = response;
    const body: unknown = await response.json().catch(() => null);
    const message =
      body &&
      typeof body === 'object' &&
      'message' in body &&
      typeof body.message === 'string'
        ? body.message
        : '';
    const seconds = (header: string) => {
      const value = headers.get(header) ?? '';
      return /^\d{1,10}$/.test(value) ? Number(value) : 0;
    };
    const exhausted = headers.get('x-ratelimit-remaining') === '0';
    const throttled =
      status === 429 ||
      (status === 403 &&
        (exhausted ||
          headers.has('retry-after') ||
          /rate limit|abuse detection/i.test(message)));
    const denied =
      status === 401 ||
      status === 404 ||
      (status === 403 &&
        /^(?:resource not accessible by integration|installation (?:is )?suspended)\b/i.test(
          message,
        ));
    const requestId = headers.get('x-github-request-id') ?? '';
    const trailer =
      /^[0-9a-f]+(?::[0-9a-f]+){1,5}$/i.test(requestId) &&
      requestId.length <= 80
        ? ` (request ${requestId})`
        : '';
    return new GithubAppError(
      status,
      `${what}: github said ${status}${trailer}`,
      throttled ? 'rate-limit' : denied ? 'access' : 'other',
      throttled
        ? Math.max(
            seconds('retry-after'),
            exhausted
              ? seconds('x-ratelimit-reset') -
                  Math.floor(this.options.clock.now() / 1000)
              : 0,
          )
        : 0,
    );
  }
}
