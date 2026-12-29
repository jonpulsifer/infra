import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  authenticateRequest,
  type GatewayDeps,
} from '../../src/auth/gateway.ts';
import {
  authenticateAgentProxyRequest,
  OidcProxyVerifier,
  PROXY_AUTH_HEADER,
  PROXY_ENGINE_APPS_HEADER,
  PROXY_ENGINE_COMMANDS_HEADER,
  PROXY_ENGINE_DISCOVERY_HEADER,
  PROXY_ENGINE_ROLE_HEADER,
  PROXY_OWNER_LOGIN_HEADER,
  PROXY_PERSON_ID_HEADER,
  PROXY_PERSON_LOGIN_HEADER,
  PROXY_PERSON_NAME_HEADER,
  PROXY_PRINCIPAL_KIND_HEADER,
  PROXY_ROLE_HEADER,
} from '../../src/auth/proxy.ts';
import { authPathFor, authRoutes } from '../../src/auth/routes.ts';
import {
  commandRegistry,
  isCommandAllowedForPrincipal,
} from '../../src/commands/registry.ts';
import type { Principal } from '../../src/commands/types.ts';
import type { Database } from '../../src/db/client.ts';
import { commandRoutes, pathFor } from '../../src/web/dispatch.ts';
import { scopeToHost } from '../../src/web/host-scope.ts';
import { handleUpload, UPLOAD_PATH } from '../../src/web/upload.ts';

async function makeSigningFixture(
  issuer = 'https://oidc.example.test/cluster-a',
  kid = 'k1',
) {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-384' },
    true,
    ['sign', 'verify'],
  );
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const publicJwk = { ...jwk, kid, alg: 'ES384', use: 'sig' };
  const jwksUri = `${issuer}/jwks`;

  const fetchMock = async (url: string) => {
    if (url === `${issuer}/.well-known/openid-configuration`) {
      return Response.json({ issuer, jwks_uri: jwksUri });
    }
    if (url === jwksUri) {
      return Response.json({ keys: [publicJwk] });
    }
    return new Response('not found', { status: 404 });
  };

  async function sign(claims: Record<string, unknown>): Promise<string> {
    const head = Buffer.from(
      JSON.stringify({ alg: 'ES384', typ: 'JWT', kid }),
    ).toString('base64url');
    const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
    const sig = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-384' },
      pair.privateKey,
      new TextEncoder().encode(`${head}.${body}`),
    );
    return `${head}.${body}.${Buffer.from(sig).toString('base64url')}`;
  }

  return { issuer, publicJwk, fetchMock, sign };
}

const dummyDb = new Proxy(
  {},
  {
    get: () => () => {
      throw new Error('unexpected db call');
    },
  },
) as unknown as Database;

describe('proxy OIDC authentication and member role gating', () => {
  test('human console requests ignore X-Kthx-Proxy-Auth and require a session cookie', async () => {
    const { issuer, sign } = await makeSigningFixture();
    const now = 1_760_000_000_000;
    const token = await sign({
      iss: issuer,
      aud: ['kthx-engine'],
      sub: 'system:serviceaccount:kthx-engine:kthx-proxy',
      exp: now / 1000 + 300,
    });
    const deps: GatewayDeps = {
      db: dummyDb,
      clock: { now: () => new Date(now) },
      relyingParty: {
        id: 'crew.example.test',
        name: 'kthx',
        origin: 'https://crew.example.test',
      },
      gateway: null,
    };
    const req = new Request('https://crew.example.test/', {
      headers: {
        [PROXY_AUTH_HEADER]: `Bearer ${token}`,
        [PROXY_PERSON_ID_HEADER]: 'bob',
        [PROXY_PERSON_NAME_HEADER]: 'Bob',
        [PROXY_PERSON_LOGIN_HEADER]: 'bob@example.test',
        [PROXY_ROLE_HEADER]: 'admin',
      },
    });
    expect(await authenticateRequest(req, deps)).toEqual({ kind: 'anonymous' });
  });

  test('member principals may run read commands and are refused writes, uploads, and household admin', async () => {
    const member: Principal = {
      id: 'bob',
      displayName: 'Bob',
      kind: 'human',
      role: 'member',
    };
    const dispatched: string[] = [];
    const routes = commandRoutes({
      authenticate: async () => ({ kind: 'authenticated', principal: member }),
      context: () => {
        throw new Error('context should not run for forbidden commands');
      },
    });

    const writeRes = await routes[pathFor('deleteApp')]!(
      new Request('https://crew.example.test/internal/commands/deleteApp', {
        method: 'POST',
        body: JSON.stringify({ appId: 'app-1' }),
      }),
    );
    expect(writeRes.status).toBe(403);
    expect(await writeRes.json()).toMatchObject({
      ok: false,
      failure: { code: 'FORBIDDEN' },
    });

    const deployRes = await routes[pathFor('deployApp')]!(
      new Request('https://crew.example.test/internal/commands/deployApp', {
        method: 'POST',
        body: JSON.stringify({}),
      }),
    );
    expect(deployRes.status).toBe(403);

    const readRoutes = commandRoutes({
      authenticate: async () => ({ kind: 'authenticated', principal: member }),
      context: (principal) => {
        dispatched.push(principal.id);
        return {
          principal,
          clock: { now: () => new Date(0) },
          db: dummyDb,
          adapters: {} as never,
          manifest: {} as never,
        };
      },
    });
    const badInputRead = await readRoutes[pathFor('getSite')]!(
      new Request('https://crew.example.test/internal/commands/getSite', {
        method: 'POST',
        body: JSON.stringify({}),
      }),
    );
    expect(badInputRead.status).toBe(422);
    expect(dispatched).toEqual(['bob']);

    const uploadRes = await handleUpload(
      new Request(`https://crew.example.test${UPLOAD_PATH}`, {
        method: 'POST',
        body: new Uint8Array([1, 2, 3]),
      }),
      {
        authenticate: async () => ({
          kind: 'authenticated',
          principal: member,
        }),
        context: () => {
          throw new Error('upload context should not run for member');
        },
      },
    );
    expect(uploadRes.status).toBe(403);

    const inviteRoutes = authRoutes({
      db: dummyDb,
      clock: { now: () => new Date(0) },
      relyingParty: {
        id: 'crew.example.test',
        name: 'kthx',
        origin: 'https://crew.example.test',
      },
      enrolmentToken: null,
      gateway: null,
      authenticate: async () => ({ kind: 'authenticated', principal: member }),
    } as never);
    const inviteRes = await inviteRoutes[authPathFor('invites')]!(
      new Request(`https://crew.example.test${authPathFor('invites')}`),
    );
    expect(inviteRes.status).toBe(401);

    expect(isCommandAllowedForPrincipal('mintAgentToken', member)).toBe(false);
    expect(Object.keys(commandRegistry).length).toBeGreaterThan(0);
  });

  test('scopeToHost answers on controlPlane and rejects cf-connecting-ip', async () => {
    const scoped = scopeToHost(
      {
        '/': new Response('ok'),
        '/*': () => new Response('nope', { status: 404 }),
      },
      {
        controlPlane: 'crew.kthx.dev',
        public: null,
        inCluster: [],
      },
    );
    const root = scoped['/'] as unknown as (r: Request, s: unknown) => Response;
    const hit = await root(
      new Request('https://crew.kthx.dev/', {
        headers: { host: 'crew.kthx.dev' },
      }),
      null,
    );
    expect(hit.status).toBe(200);
    expect(await hit.text()).toBe('ok');

    const proxied = await root(
      new Request('https://crew.kthx.dev/', {
        headers: {
          host: 'crew.kthx.dev',
          'cf-connecting-ip': '203.0.113.9',
        },
      }),
      null,
    );
    expect(proxied.status).toBe(404);
  });

  test('authenticates multi-subject agent proxy requests and defaults omitted role to viewer', async () => {
    const { issuer, fetchMock, sign } = await makeSigningFixture();
    const now = 1_760_000_000_000;
    const verifier = new OidcProxyVerifier(
      {
        issuer,
        audience: 'kthx-engine',
        subject: ['system:serviceaccount:mate:mate'],
      },
      { fetch: fetchMock, now: () => now },
    );

    const token = await sign({
      iss: issuer,
      aud: 'kthx-engine',
      sub: 'system:serviceaccount:mate:mate',
      exp: now / 1000 + 300,
    });

    const defaultRoleReq = new Request('https://kthx.example.test/mcp', {
      headers: {
        [PROXY_AUTH_HEADER]: `Bearer ${token}`,
        [PROXY_PRINCIPAL_KIND_HEADER]: 'agent',
        [PROXY_OWNER_LOGIN_HEADER]: 'Investigator-Agent@kthx.dev',
      },
    });
    expect(
      await authenticateAgentProxyRequest(defaultRoleReq, verifier),
    ).toEqual({
      kind: 'authenticated',
      principal: {
        id: 'investigator-agent@kthx.dev',
        displayName: 'investigator-agent@kthx.dev',
        kind: 'agent',
        role: 'viewer',
        personLogin: 'investigator-agent@kthx.dev',
      },
    });

    const scopedReq = new Request('https://kthx.example.test/mcp', {
      headers: {
        [PROXY_AUTH_HEADER]: `Bearer ${token}`,
        [PROXY_PRINCIPAL_KIND_HEADER]: 'agent',
        [PROXY_OWNER_LOGIN_HEADER]: 'coder-agent@kthx.dev',
        [PROXY_ENGINE_ROLE_HEADER]: 'deployer',
        [PROXY_ENGINE_APPS_HEADER]: 'alpha, beta',
        [PROXY_ENGINE_COMMANDS_HEADER]: 'listApps, deployApp',
        [PROXY_ENGINE_DISCOVERY_HEADER]: '1',
      },
    });
    expect(await authenticateAgentProxyRequest(scopedReq, verifier)).toEqual({
      kind: 'authenticated',
      principal: {
        id: 'coder-agent@kthx.dev',
        displayName: 'coder-agent@kthx.dev',
        kind: 'agent',
        role: 'deployer',
        personLogin: 'coder-agent@kthx.dev',
        allowedApps: ['alpha', 'beta'],
        allowedCommands: ['listApps', 'deployApp'],
        discovery: true,
      },
    });

    const invalidRoleReq = new Request('https://kthx.example.test/mcp', {
      headers: {
        [PROXY_AUTH_HEADER]: `Bearer ${token}`,
        [PROXY_PRINCIPAL_KIND_HEADER]: 'agent',
        [PROXY_OWNER_LOGIN_HEADER]: 'coder-agent@kthx.dev',
        [PROXY_ENGINE_ROLE_HEADER]: 'superuser',
      },
    });
    expect(
      await authenticateAgentProxyRequest(invalidRoleReq, verifier),
    ).toMatchObject({
      kind: 'forbidden',
    });

    const humanKindReq = new Request('https://kthx.example.test/mcp', {
      headers: {
        [PROXY_AUTH_HEADER]: `Bearer ${token}`,
        [PROXY_PRINCIPAL_KIND_HEADER]: 'human',
        [PROXY_OWNER_LOGIN_HEADER]: 'coder-agent@kthx.dev',
      },
    });
    expect(
      await authenticateAgentProxyRequest(humanKindReq, verifier),
    ).toMatchObject({
      kind: 'forbidden',
    });
  });

  test('verifies agent proxy tokens from offline jwksFile when discovery is unreachable', async () => {
    const { issuer, publicJwk, sign } = await makeSigningFixture();
    const now = 1_760_000_000_000;
    const dir = await mkdtemp(join(tmpdir(), 'engine-jwks-'));
    const jwksFile = join(dir, 'jwks.json');
    try {
      await writeFile(jwksFile, JSON.stringify({ keys: [publicJwk] }));
      const verifier = new OidcProxyVerifier(
        {
          issuer,
          audience: 'kthx-engine',
          subject: ['system:serviceaccount:mate:mate'],
          jwksFile,
        },
        {
          fetch: async () => {
            throw new Error('network unreachable');
          },
          now: () => now,
        },
      );
      const token = await sign({
        iss: issuer,
        aud: 'kthx-engine',
        sub: 'system:serviceaccount:mate:mate',
        exp: now / 1000 + 300,
      });
      expect(await verifier.verify(token)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
