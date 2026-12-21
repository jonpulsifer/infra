import { beforeAll, describe, expect, test } from 'bun:test';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import type { Server } from 'bun';
import {
  GIT_HTTPS_USERNAME,
  GithubApp,
  GithubAppError,
  type GithubAppOptions,
} from '../src/github-app.ts';
import { FakeClock, RecordingLog } from './support.ts';

const HOUR_MS = 60 * 60_000;
const TURN_TIMEOUT_MS = 45 * 60_000;

let privateKey = '';
let publicKey = '';

beforeAll(() => {
  const pair = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  privateKey = pair.privateKey;
  publicKey = pair.publicKey;
});

interface Call {
  method: string;
  path: string;
  bearer: string;
  body: string;
}

class FakeGitHub {
  readonly calls: Call[] = [];
  private readonly server: Server<never>;
  installationIds = [42];
  readonly gone = new Set<number>();
  slug = 'jonpulsifer';
  botUserId: number | null = 332275392;
  userStatus: number | null = null;
  minted = 0;
  revoked: string[] = [];
  hang = false;
  denyWith: number | null = null;
  denialMessage = 'Bad credentials';
  denialHeaders: Record<string, string> = {};

  constructor(private readonly clock: FakeClock) {
    const fake = this;
    this.server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      idleTimeout: 60,
      async fetch(request) {
        const url = new URL(request.url);
        fake.calls.push({
          method: request.method,
          path: url.pathname,
          bearer: (request.headers.get('authorization') ?? '').replace(
            /^Bearer /,
            '',
          ),
          body: await request.text(),
        });
        if (fake.hang) return new Promise<Response>(() => {});
        return fake.answer(request.method, url.pathname);
      },
    });
  }

  private answer(method: string, path: string): Response {
    if (this.denyWith !== null) {
      return Response.json(
        { message: this.denialMessage },
        {
          status: this.denyWith,
          headers: {
            'x-github-request-id': 'ABCD:1234',
            ...this.denialHeaders,
          },
        },
      );
    }
    if (path.endsWith('/installation') && method === 'GET') {
      const id =
        this.installationIds.length > 1
          ? (this.installationIds.shift() as number)
          : (this.installationIds[0] as number);
      return Response.json({ id, app_slug: this.slug });
    }
    const mint = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(path);
    if (mint && method === 'POST') {
      const id = Number(mint[1]);
      if (this.gone.has(id)) {
        return Response.json({ message: 'Not Found' }, { status: 404 });
      }
      this.minted += 1;
      return Response.json({
        token: `ghs_token_${this.minted}`,
        expires_at: new Date(this.clock.now() + HOUR_MS).toISOString(),
      });
    }
    if (path === '/installation/token' && method === 'DELETE') {
      this.revoked.push(this.calls[this.calls.length - 1]?.bearer ?? '');
      return new Response(null, { status: 204 });
    }
    if (path === '/repos/jonpulsifer/infra/pulls/1' && method === 'GET') {
      return Response.json({ number: 1 });
    }
    if (path === '/app/installations' && method === 'GET') {
      return Response.json([{ id: 42, app_slug: this.slug }]);
    }
    if (path === '/installation/repositories' && method === 'GET') {
      return Response.json({
        repositories: [
          {
            full_name: 'jonpulsifer/infra',
            name: 'infra',
            private: true,
            default_branch: 'main',
            owner: { login: 'jonpulsifer' },
          },
          {
            full_name: 'jonpulsifer/wishlist',
            name: 'wishlist',
            private: false,
            default_branch: 'main',
            owner: { login: 'jonpulsifer' },
          },
        ],
      });
    }
    if (
      method === 'GET' &&
      path === `/users/${encodeURIComponent(`${this.slug}[bot]`)}`
    ) {
      if (this.userStatus !== null) {
        return Response.json({ message: 'error' }, { status: this.userStatus });
      }
      if (this.botUserId === null) {
        return Response.json({ message: 'Not Found' }, { status: 404 });
      }
      return Response.json({ id: this.botUserId, login: `${this.slug}[bot]` });
    }
    return Response.json({ message: 'nope' }, { status: 418 });
  }

  get base(): string {
    return `http://127.0.0.1:${this.server.port}`;
  }

  of(path: string): Call[] {
    return this.calls.filter((call) => call.path === path);
  }

  stop(): void {
    this.server.stop(true);
  }
}

interface Harness {
  app: GithubApp;
  github: FakeGitHub;
  clock: FakeClock;
  log: RecordingLog;
}

function build(overrides: Partial<GithubAppOptions> = {}): Harness {
  const clock = new FakeClock();
  const log = new RecordingLog();
  const github = new FakeGitHub(clock);
  const app = new GithubApp({
    appId: '5027196',
    privateKey,
    owner: 'jonpulsifer',
    repo: 'infra',
    turnTimeoutMs: TURN_TIMEOUT_MS,
    clock,
    log,
    apiBase: github.base,
    ...overrides,
  });
  return { app, github, clock, log };
}

interface Jwt {
  header: { alg?: string; typ?: string };
  claims: { iat?: number; exp?: number; iss?: string };
  signed: string;
  signature: string;
}

function decodeJwt(value: string): Jwt {
  const [header = '', claims = '', signature = ''] = value.split('.');
  const json = (part: string) =>
    JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  return {
    header: json(header),
    claims: json(claims),
    signed: `${header}.${claims}`,
    signature,
  };
}

describe('the App JWT', () => {
  test('is RS256 over a PKCS#1 key, backdated a minute and good for nine', async () => {
    const { app, github, clock } = build();
    try {
      await app.token();
      const jwt = decodeJwt(
        github.of('/repos/jonpulsifer/infra/installation')[0]?.bearer as string,
      );
      expect(jwt.header.alg).toBe('RS256');
      expect(jwt.header.typ).toBe('JWT');
      const now = Math.floor(clock.now() / 1000);
      expect(jwt.claims.iat).toBe(now - 60);
      expect(jwt.claims.exp).toBe(now + 540);
      expect(jwt.claims.exp).toBeLessThan(now + 600);
      expect(jwt.claims.iss).toBe('5027196');
      const verifier = createVerify('RSA-SHA256');
      verifier.update(jwt.signed);
      expect(verifier.verify(publicKey, jwt.signature, 'base64url')).toBe(true);
    } finally {
      github.stop();
    }
  });

  test('a key that is not a key fails at construction, without quoting it', () => {
    const clock = new FakeClock();
    let thrown: unknown;
    try {
      new GithubApp({
        appId: '5027196',
        privateKey: '-----BEGIN RSA PRIVATE KEY-----\nnope\n',
        owner: 'jonpulsifer',
        repo: 'infra',
        turnTimeoutMs: TURN_TIMEOUT_MS,
        clock,
        log: new RecordingLog(),
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(GithubAppError);
    expect((thrown as GithubAppError).message).not.toContain('nope');
  });
});

describe('a mint', () => {
  test('narrows the token to this repo and these permissions every time', async () => {
    const { app, github } = build();
    try {
      await app.token();
      const [call] = github.of('/app/installations/42/access_tokens');
      expect(call?.method).toBe('POST');
      const body = JSON.parse(call?.body ?? '{}');
      expect(body).toEqual({
        repositories: ['infra'],
        permissions: {
          contents: 'write',
          pull_requests: 'write',
          actions: 'read',
        },
      });
    } finally {
      github.stop();
    }
  });

  test('discovery does not widen checkout tokens', async () => {
    const { app, github } = build();
    try {
      await app.listRepositories();
      await expect(
        app.repositoryToken(['jonpulsifer/wishlist'], 'read-write'),
      ).rejects.toThrow('outside');
      await app.token();
      const calls = github.of('/app/installations/42/access_tokens');
      expect(calls).toHaveLength(2);
      const body = JSON.parse(calls[1]?.body ?? '{}');
      expect(body.repositories).toEqual(['infra']);
      expect(body.permissions.contents).toBe('write');
    } finally {
      github.stop();
    }
  });

  test('discovers the installation once and reuses the id', async () => {
    const { app, github } = build();
    try {
      expect(app.botLogin).toBeNull();
      expect(app.author).toBeNull();
      await app.token();
      await app.preflight();
      expect(github.of('/repos/jonpulsifer/infra/installation')).toHaveLength(
        1,
      );
      expect(
        github.of(`/users/${encodeURIComponent('jonpulsifer[bot]')}`),
      ).toHaveLength(1);
      expect(github.minted).toBe(2);
      expect(app.login).toBe('jonpulsifer[bot]');
      expect(app.botLogin).toBe('jonpulsifer[bot]');
      expect(app.author).toEqual({
        name: 'jonpulsifer[bot]',
        email: '332275392+jonpulsifer[bot]@users.noreply.github.com',
      });
    } finally {
      github.stop();
    }
  });

  test('falls back to the unprefixed noreply address if the bot user lookup fails', async () => {
    const { app, github, log } = build();
    try {
      github.slug = 'other-bot';
      github.userStatus = 500;
      const token = await app.token();
      expect(token.token).toBe('ghs_token_1');
      expect(app.botLogin).toBe('other-bot[bot]');
      expect(app.author).toEqual({
        name: 'other-bot[bot]',
        email: 'other-bot[bot]@users.noreply.github.com',
      });
      expect(log.of('could not resolve github bot user id')).toHaveLength(1);
    } finally {
      github.stop();
    }
  });

  test('rediscovers once when the installation is gone, then gives up', async () => {
    const { app, github } = build();
    try {
      github.installationIds = [42, 43];
      github.gone.add(42);
      const token = await app.token();
      expect(token.token).toBe('ghs_token_1');
      expect(github.of('/repos/jonpulsifer/infra/installation')).toHaveLength(
        2,
      );
      expect(github.of('/app/installations/43/access_tokens')).toHaveLength(1);

      github.gone.add(43);
      await expect(app.preflight()).rejects.toMatchObject({
        name: 'GithubAppError',
        status: 404,
      });
    } finally {
      github.stop();
    }
  });
});

describe('turn tokens', () => {
  test('Crew keeps a separate token for its own reads', async () => {
    const { app, github } = build();
    try {
      const turn = await app.token();
      await app.read('/pulls/1');
      const firstRead = github.of('/repos/jonpulsifer/infra/pulls/1')[0];
      expect(firstRead?.bearer).not.toBe(turn.token);
      await app.revoke(turn.token);
      await app.read('/pulls/1');
      expect(github.of('/repos/jonpulsifer/infra/pulls/1')[1]?.bearer).toBe(
        firstRead?.bearer,
      );
      expect(github.minted).toBe(2);
    } finally {
      github.stop();
    }
  });

  test('concurrent turns have distinct tokens so one can revoke without breaking the other', async () => {
    const { app, github } = build();
    try {
      const [first, second] = await Promise.all([app.token(), app.token()]);
      expect(first.token).not.toBe(second.token);
      expect(github.minted).toBe(2);
      await app.revoke(first.token);
      expect(github.revoked).toEqual([first.token]);
      expect(github.revoked).not.toContain(second.token);
    } finally {
      github.stop();
    }
  });
});

describe('a revoke', () => {
  test('spends the token on its own deletion and drops it from the cache', async () => {
    const { app, github } = build();
    try {
      const token = await app.token();
      await app.revoke(token.token);
      expect(github.revoked).toEqual([token.token]);
      expect((await app.token()).token).not.toBe(token.token);
      expect(github.minted).toBe(2);
    } finally {
      github.stop();
    }
  });
});

describe('every call', () => {
  test('is bounded, so a GitHub that never answers fails a turn instead of holding it', async () => {
    const { app, github } = build({ timeoutMs: 100 });
    try {
      github.hang = true;
      await expect(app.token()).rejects.toMatchObject({
        name: 'GithubAppError',
        status: 0,
      });
    } finally {
      github.stop();
    }
  });

  test.each([
    [403, 'Forbidden', { 'x-ratelimit-remaining': '0' }, 'rate-limit', 0],
    [403, 'Forbidden', { 'retry-after': '120' }, 'rate-limit', 120],
    [403, 'You have exceeded a secondary rate limit.', {}, 'rate-limit', 0],
    [429, 'Too many requests', {}, 'rate-limit', 0],
    [403, 'Resource not accessible by integration', {}, 'access', 0],
    [403, 'Forbidden', {}, 'other', 0],
  ] as const)(
    'classifies GitHub %i (%s)',
    async (status, message, headers, kind, retryAfterSeconds) => {
      const { app, github } = build();
      try {
        github.denyWith = status;
        github.denialMessage = message;
        github.denialHeaders = { ...headers };
        await expect(app.token()).rejects.toMatchObject({
          status,
          kind,
          retryAfterSeconds,
        });
      } finally {
        github.stop();
      }
    },
  );

  test('carries the status and the request id, never the body', async () => {
    const { app, github } = build();
    try {
      github.denyWith = 401;
      const failure = await app.token().catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(GithubAppError);
      expect((failure as GithubAppError).status).toBe(401);
      expect((failure as GithubAppError).message).toContain('ABCD:1234');
      expect((failure as GithubAppError).message).not.toContain(
        'Bad credentials',
      );
    } finally {
      github.stop();
    }
  });
});

describe('the log', () => {
  test('never carries the token or the key', async () => {
    const { app, github, log } = build();
    try {
      const token = await app.token();
      await app.preflight();
      const written = JSON.stringify(log.entries);
      expect(written).not.toContain(token.token);
      expect(written).not.toContain('PRIVATE KEY');
    } finally {
      github.stop();
    }
  });

  test('a preflight reports its answer and says nothing itself', async () => {
    const { app, github, log } = build();
    try {
      const status = await app.preflight();
      expect(status.login).toBe('jonpulsifer[bot]');
      expect(status.installationId).toBe(42);
      expect(log.of('github app ready')).toHaveLength(0);
    } finally {
      github.stop();
    }
  });
});

test('git is handed the constant username an installation token wants', () => {
  expect(GIT_HTTPS_USERNAME).toBe('x-access-token');
});

test('custom repository scopes never fall back to the deployment token', async () => {
  const { app, github } = build();
  try {
    await expect(
      app.repositoryToken(['jonpulsifer/wishlist'], 'read'),
    ).rejects.toThrow('outside');
    await expect(
      app.repositoryToken(
        ['jonpulsifer/infra', 'jonpulsifer/wishlist'],
        'read-write',
      ),
    ).rejects.toThrow('outside');
    await app.repositoryToken(['jonpulsifer/infra'], 'read');
    await app.repositoryToken(['jonpulsifer/infra'], 'read-write');
    await expect(
      app.repositoryToken(['other/wishlist'], 'read'),
    ).rejects.toThrow('outside');
    await expect(app.repositoryToken([], 'read-write')).rejects.toThrow(
      'outside',
    );
    expect(
      github
        .of('/app/installations/42/access_tokens')
        .map(({ body }) => JSON.parse(body)),
    ).toEqual([
      { repositories: ['infra'], permissions: { contents: 'read' } },
      {
        repositories: ['infra'],
        permissions: {
          contents: 'write',
          pull_requests: 'write',
          actions: 'read',
        },
      },
    ]);
  } finally {
    github.stop();
  }
});

test('listRepositories discovers repos across installations and scopedToken scopes single repos', async () => {
  const { app, github } = build();
  try {
    const repos = await app.listRepositories();
    expect(repos.map((r) => r.fullName)).toEqual([
      'jonpulsifer/infra',
      'jonpulsifer/wishlist',
    ]);
    const tok = await app.scopedToken('jonpulsifer/wishlist', {
      contents: 'read',
      metadata: 'read',
    });
    expect(tok.token).toBe('ghs_token_2');
    const calls = github
      .of('/app/installations/42/access_tokens')
      .map(({ body }) => JSON.parse(body));
    expect(calls[1]).toEqual({
      repositories: ['wishlist'],
      permissions: { contents: 'read', metadata: 'read' },
    });
  } finally {
    github.stop();
  }
});

test('broker repository session scopes its token and revokes it on denial', async () => {
  const { app, github } = build();
  try {
    await expect(
      app.withRepositorySession(
        'jonpulsifer/infra',
        { pull_requests: 'read' },
        async (session) => {
          expect(await session.request('/pulls/1')).toEqual({ number: 1 });
          await session.request('/%2e%2e/../installation/repositories');
        },
      ),
    ).rejects.toThrow('invalid repository endpoint');
    expect(
      github
        .of('/app/installations/42/access_tokens')
        .map((c) => JSON.parse(c.body)),
    ).toEqual([
      { repositories: ['infra'], permissions: { pull_requests: 'read' } },
    ]);
    expect(github.revoked).toEqual(['ghs_token_1']);
  } finally {
    github.stop();
  }
});
