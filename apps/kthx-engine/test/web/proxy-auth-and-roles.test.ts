import { describe, expect, test } from 'bun:test';
import {
  authenticateRequest,
  type GatewayDeps,
} from '../../src/auth/gateway.ts';
import {
  OidcProxyVerifier,
  PROXY_AUTH_HEADER,
  PROXY_PERSON_ID_HEADER,
  PROXY_PERSON_LOGIN_HEADER,
  PROXY_PERSON_NAME_HEADER,
  PROXY_ROLE_HEADER,
} from '../../src/auth/proxy.ts';
import { authPathFor, authRoutes } from '../../src/auth/routes.ts';
import { commandRegistry } from '../../src/commands/registry.ts';
import type { Principal } from '../../src/commands/types.ts';
import type { Database } from '../../src/db/client.ts';
import { commandRoutes, pathFor } from '../../src/web/dispatch.ts';
import { scopeToHost } from '../../src/web/host-scope.ts';
import { handleUpload, UPLOAD_PATH } from '../../src/web/upload.ts';

async function makeSigningFixture() {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-384' },
    true,
    ['sign', 'verify'],
  );
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const kid = 'k1';
  const issuer = 'https://oidc.example.test/offsite';
  const jwksUri = `${issuer}/jwks`;

  const fetchMock = async (url: string) => {
    if (url === `${issuer}/.well-known/openid-configuration`) {
      return Response.json({ issuer, jwks_uri: jwksUri });
    }
    if (url === jwksUri) {
      return Response.json({
        keys: [{ ...jwk, kid, alg: 'ES384', use: 'sig' }],
      });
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

  return { issuer, fetchMock, sign };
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
  test('verifies ES384 token and resolves admin and member principals', async () => {
    const { issuer, fetchMock, sign } = await makeSigningFixture();
    const now = 1_760_000_000_000;
    const verifier = new OidcProxyVerifier(
      {
        issuer,
        audience: 'kthx-engine',
        subject: 'system:serviceaccount:kthx-engine:kthx-proxy',
      },
      { fetch: fetchMock, now: () => now },
    );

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
        id: 'kthx.example.test',
        name: 'kthx',
        origin: 'https://kthx.example.test',
      },
      gateway: null,
      proxy: verifier,
    };

    const req = new Request('https://kthx.example.test/', {
      headers: {
        [PROXY_AUTH_HEADER]: `Bearer ${token}`,
        [PROXY_PERSON_ID_HEADER]: 'bob',
        [PROXY_PERSON_NAME_HEADER]: 'Bob',
        [PROXY_PERSON_LOGIN_HEADER]: 'bob@example.test',
        [PROXY_ROLE_HEADER]: 'member',
      },
    });
    const auth = await authenticateRequest(req, deps);
    expect(auth).toEqual({
      kind: 'authenticated',
      principal: {
        id: 'bob',
        displayName: 'Bob',
        kind: 'human',
        role: 'member',
        personId: 'bob',
        personLogin: 'bob@example.test',
      },
    });

    const named = {
      ...deps,
      owner: { id: 'existing-account', login: 'owner@example.test' },
    };
    req.headers.set(PROXY_ROLE_HEADER, 'admin');
    expect(await authenticateRequest(req, named)).toMatchObject({
      kind: 'authenticated',
      principal: { id: 'bob', role: 'admin' },
    });
    req.headers.set(PROXY_PERSON_LOGIN_HEADER, 'owner@example.test');
    expect(await authenticateRequest(req, named)).toMatchObject({
      kind: 'authenticated',
      principal: {
        id: 'existing-account',
        personId: 'bob',
        personLogin: 'owner@example.test',
        role: 'admin',
      },
    });
    req.headers.set(PROXY_ROLE_HEADER, 'member');
    expect(await authenticateRequest(req, named)).toMatchObject({
      kind: 'authenticated',
      principal: { id: 'bob', role: 'member' },
    });

    const wrongAud = await sign({
      iss: issuer,
      aud: 'mate',
      sub: 'system:serviceaccount:kthx-engine:kthx-proxy',
      exp: now / 1000 + 300,
    });
    const badReq = new Request('https://kthx.example.test/', {
      headers: {
        [PROXY_AUTH_HEADER]: `Bearer ${wrongAud}`,
        [PROXY_PERSON_ID_HEADER]: 'bob',
        [PROXY_PERSON_NAME_HEADER]: 'Bob',
        [PROXY_PERSON_LOGIN_HEADER]: 'owner@example.test',
        [PROXY_ROLE_HEADER]: 'admin',
      },
    });
    expect(await authenticateRequest(badReq, named)).toMatchObject({
      kind: 'forbidden',
    });
  });

  test('member principals may run read commands and are refused writes, uploads, and credential admin', async () => {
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
      new Request('https://kthx.example.test/internal/commands/deleteApp', {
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
      new Request('https://kthx.example.test/internal/commands/deployApp', {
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
      new Request('https://kthx.example.test/internal/commands/getSite', {
        method: 'POST',
        body: JSON.stringify({}),
      }),
    );
    expect(badInputRead.status).toBe(422);
    expect(dispatched).toEqual(['bob']);

    const uploadRes = await handleUpload(
      new Request(`https://kthx.example.test${UPLOAD_PATH}`, {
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

    const credRoutes = authRoutes({
      db: dummyDb,
      clock: { now: () => new Date(0) },
      relyingParty: {
        id: 'kthx.example.test',
        name: 'kthx',
        origin: 'https://kthx.example.test',
      },
      enrolmentToken: null,
      gateway: null,
      proxy: {
        verify: async () => true,
      },
    });
    const credRes = await credRoutes[authPathFor('credentials')]!(
      new Request(`https://kthx.example.test${authPathFor('credentials')}`, {
        headers: {
          [PROXY_AUTH_HEADER]: 'Bearer ok',
          [PROXY_PERSON_ID_HEADER]: 'bob',
          [PROXY_PERSON_NAME_HEADER]: 'Bob',
          [PROXY_ROLE_HEADER]: 'member',
        },
      }),
    );
    expect(credRes.status).toBe(403);

    expect(Object.keys(commandRegistry).length).toBeGreaterThan(0);
  });

  test('scopeToHost answers on optional tailnet hostname', async () => {
    const scoped = scopeToHost(
      {
        '/': new Response('ok'),
        '/internal/status': new Response('nope', { status: 404 }),
      },
      {
        controlPlane: 'kthx.lolwtf.ca',
        tailnet: 'kthx.pirate-musical.ts.net',
        public: null,
        inCluster: [],
      },
    );
    const hit = await (
      scoped['/'] as unknown as (r: Request, s: unknown) => Response
    )(
      new Request('http://kthx.pirate-musical.ts.net/', {
        headers: { host: 'kthx.pirate-musical.ts.net' },
      }),
      null,
    );
    expect(hit.status).toBe(200);
    expect(await hit.text()).toBe('ok');
  });
});
