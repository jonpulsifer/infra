import { describe, expect, test } from 'bun:test';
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
      principal: { id: 'bob', role: 'admin', installationOwner: false },
    });
    const delegated = await authenticateRequest(req, named);
    if (delegated.kind !== 'authenticated') throw Error('admin expected');
    expect(isCommandAllowedForPrincipal('listApps', delegated.principal)).toBe(
      true,
    );
    for (const name of [
      'mintAgentToken',
      'listAgentTokens',
      'revokeAgentToken',
    ] as const)
      expect(isCommandAllowedForPrincipal(name, delegated.principal)).toBe(
        false,
      );
    const credentials = authRoutes({ ...named, enrolmentToken: null })[
      authPathFor('credentials')
    ]!;
    expect((await credentials(req)).status).toBe(403);
    req.headers.set(PROXY_PERSON_LOGIN_HEADER, 'owner@example.test');
    expect(await authenticateRequest(req, named)).toMatchObject({
      kind: 'authenticated',
      principal: {
        id: 'existing-account',
        installationOwner: true,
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

  test('verifies tokens from multiple OIDC proxy issuers with isolated keys', async () => {
    const primary = await makeSigningFixture(
      'https://oidc.example.test/primary',
      'k-primary',
    );
    const secondary = await makeSigningFixture(
      'https://oidc.example.test/secondary',
      'k-secondary',
    );
    const now = 1_760_000_000_000;
    const verifier = new OidcProxyVerifier(
      {
        issuer: [primary.issuer, `${secondary.issuer}/`],
        audience: 'kthx-engine',
        subject: 'system:serviceaccount:kthx-engine:kthx-proxy',
      },
      {
        fetch: async (url) => {
          const r1 = await primary.fetchMock(url);
          if (r1.ok) return r1;
          return secondary.fetchMock(url);
        },
        now: () => now,
      },
    );

    const pToken = await primary.sign({
      iss: primary.issuer,
      aud: ['kthx-engine'],
      sub: 'system:serviceaccount:kthx-engine:kthx-proxy',
      exp: now / 1000 + 300,
    });
    const sToken = await secondary.sign({
      iss: secondary.issuer,
      aud: ['kthx-engine'],
      sub: 'system:serviceaccount:kthx-engine:kthx-proxy',
      exp: now / 1000 + 300,
    });
    const unknownIssuer = await primary.sign({
      iss: 'https://oidc.example.test/unknown',
      aud: ['kthx-engine'],
      sub: 'system:serviceaccount:kthx-engine:kthx-proxy',
      exp: now / 1000 + 300,
    });
    const crossSigned = await primary.sign({
      iss: secondary.issuer,
      aud: ['kthx-engine'],
      sub: 'system:serviceaccount:kthx-engine:kthx-proxy',
      exp: now / 1000 + 300,
    });

    expect(await verifier.verify(pToken)).toBe(true);
    expect(await verifier.verify(sToken)).toBe(true);
    expect(await verifier.verify(unknownIssuer)).toBe(false);
    expect(await verifier.verify(crossSigned)).toBe(false);
  });

  test('scopeToHost answers on multiple tailnet hostnames', async () => {
    const routes = scopeToHost(
      {
        '/': new Response('ok'),
        '/*': () => new Response('no', { status: 404 }),
      },
      {
        controlPlane: 'kthx.example.test',
        tailnet: ['kthx.tail.example.test', 'kthx-edge.tail.example.test'],
        public: null,
        inCluster: [],
      },
    );
    const root = routes['/'] as unknown as (
      r: Request,
      s: unknown,
    ) => Promise<Response>;
    expect(
      (
        await root(
          new Request('https://kthx.tail.example.test/', {
            headers: { host: 'kthx.tail.example.test' },
          }),
          null,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await root(
          new Request('https://kthx-edge.tail.example.test/', {
            headers: { host: 'kthx-edge.tail.example.test' },
          }),
          null,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await root(
          new Request('https://other.tail.example.test/', {
            headers: { host: 'other.tail.example.test' },
          }),
          null,
        )
      ).status,
    ).toBe(404);
  });
});

test('the dedicated Crew workload authenticates only human Crew console requests', async () => {
  const { issuer, fetchMock, sign } = await makeSigningFixture();
  const now = 1_760_000_000_000;
  const subject = 'system:serviceaccount:kthx:crew-proxy-native';
  const options = { fetch: fetchMock, now: () => now };
  const deps: GatewayDeps = {
    db: dummyDb,
    clock: { now: () => new Date(now) },
    relyingParty: {
      id: 'crew.kthx.dev',
      name: 'Crew',
      origin: 'https://crew.kthx.dev',
    },
    gateway: null,
    proxy: new OidcProxyVerifier(
      { issuer, audience: 'kthx-engine', subject: 'legacy' },
      options,
    ),
    crewProxy: new OidcProxyVerifier(
      { issuer, audience: 'crew-engine', subject },
      { ...options, singleAudience: true },
    ),
  };
  const claims = {
    iss: issuer,
    aud: ['crew-engine'],
    sub: subject,
    exp: now / 1000 + 300,
  };
  const token = await sign(claims);
  const request = (
    credential: string,
    {
      path = '/internal/auth/session',
      host = 'crew.kthx.dev',
      method = 'GET',
      crew = '1',
      kind = '',
      role = 'member',
    } = {},
  ) =>
    new Request(`https://${host}${path}`, {
      method,
      headers: {
        [PROXY_AUTH_HEADER]: `Bearer ${credential}`,
        [PROXY_PERSON_ID_HEADER]: 'crew-member',
        [PROXY_PERSON_NAME_HEADER]: 'Crew member',
        [PROXY_PERSON_LOGIN_HEADER]: 'member@example.test',
        [PROXY_ROLE_HEADER]: role,
        'x-kthx-crew-session': crew,
        ...(kind ? { [PROXY_PRINCIPAL_KIND_HEADER]: kind } : {}),
      },
    });
  expect(await authenticateRequest(request(token), deps)).toMatchObject({
    kind: 'authenticated',
    principal: { kind: 'human', role: 'member', installationOwner: false },
  });
  expect(
    (
      await authenticateRequest(
        request(token, { path: pathFor('listApps'), method: 'POST' }),
        deps,
      )
    ).kind,
  ).toBe('authenticated');
  const admin = await authenticateRequest(
    request(token, { role: 'admin' }),
    deps,
  );
  if (admin.kind !== 'authenticated') throw new Error('Crew admin was refused');
  expect(isCommandAllowedForPrincipal('mintAgentToken', admin.principal)).toBe(
    false,
  );
  expect(
    (await authenticateRequest(request(token), { ...deps, crewProxy: null }))
      .kind,
  ).toBe('forbidden');
  for (const override of [
    { crew: '' },
    { host: 'legacy.example.test' },
    { path: '/mcp', method: 'POST' },
    { path: '/internal/auth/credentials' },
    { kind: 'agent' },
  ]) {
    expect(
      (await authenticateRequest(request(token, override), deps)).kind,
    ).toBe('forbidden');
  }
  for (const override of [
    { aud: ['crew-mate'] },
    { aud: ['crew-engine', 'kthx-engine'] },
    { sub: 'legacy' },
    { iss: `${issuer}/other` },
  ]) {
    expect(
      (
        await authenticateRequest(
          request(await sign({ ...claims, ...override })),
          deps,
        )
      ).kind,
    ).toBe('forbidden');
  }
  const legacy = await sign({ ...claims, aud: 'kthx-engine', sub: 'legacy' });
  expect(
    (
      await authenticateRequest(
        request(legacy, { crew: '', host: 'legacy.example.test' }),
        deps,
      )
    ).kind,
  ).toBe('authenticated');
});
