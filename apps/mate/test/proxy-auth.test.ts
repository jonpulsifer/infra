import { afterEach, describe, expect, test } from 'bun:test';
import { readWebConfig } from '../src/config.ts';
import { OidcTokenVerifier } from '../src/oidc.ts';
import { parsePeople } from '../src/people.ts';
import { MemoryThreadStore } from '../src/store.ts';
import { Threads } from '../src/threads.ts';
import { WebChannel } from '../src/web.ts';
import {
  LOGIN_HEADER,
  PROXY_AUTH_HEADER,
  PROXY_CREW_ROLE_HEADER,
  PROXY_LOGIN_HEADER,
  PROXY_PERSON_HEADER,
  WebApi,
} from '../src/web-api.ts';
import { MemoryWebStore } from '../src/web-store.ts';
import { FIXTURE_PROFILES as PROFILES } from './fixtures-profiles.ts';
import { StubBrain } from './stub-brain.ts';
import { FakeClock, RecordingInstruments, RecordingLog } from './support.ts';

async function makeSigningFixture(
  issuer = 'https://oidc.example.test/offsite',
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

const servers: Bun.Server<unknown>[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop(true);
});

describe('mate projected SA proxy auth and /api/internal/people', () => {
  test('reads MATE_PROXY_* config with defaults', () => {
    const cfg = readWebConfig({
      MATE_PROXY_ISSUER: 'https://oidc.lolwtf.ca/offsite/',
    });
    expect(cfg.proxyAuth).toEqual({
      issuer: 'https://oidc.lolwtf.ca/offsite',
      audience: 'mate',
      subject: 'system:serviceaccount:kthx-engine:kthx-proxy',
    });
  });

  test('accepts projected SA token + X-Mate-Person and blocks spoofed requests', async () => {
    const { issuer, fetchMock, sign } = await makeSigningFixture();
    const now = 1_760_000_000_000;
    const clock = new FakeClock();
    const log = new RecordingLog();
    const metrics = new RecordingInstruments();
    const people = parsePeople({
      people: [
        {
          id: 'jo',
          name: 'Jo',
          logins: ['jo@example.test'],
          profile: 'operator',
          voiceId: null,
          admin: true,
          dailyTurns: 50,
        },
        {
          id: 'kid',
          name: 'Kid',
          logins: ['kid@example.test'],
          profile: 'investigator',
          voiceId: null,
          admin: false,
          dailyTurns: 10,
        },
      ],
    });
    const rows = new MemoryThreadStore();
    const messages = new MemoryWebStore();
    const channel = new WebChannel({
      people,
      store: messages,
      clock,
      log,
      busy: () => false,
    });
    const threads = new Threads({
      defaultProfile: () => 'operator',
      profiles: PROFILES,
      channels: [],
      brain: new StubBrain(),
      store: rows,
      clock,
      log,
      config: {
        quietMs: 60_000,
        maxTurnsPerThread: 10,
        maxTurnsPerDay: 50,
        maxConcurrent: 2,
      },
      editCadenceMs: 1_000,
      runGraceMs: 100,
      metrics,
    });
    const api = new WebApi({
      profiles: PROFILES,
      threads,
      rows,
      messages,
      channel,
      people,
      trustedProxies: ['127.0.0.1/32', '::1'],
      crewProxyAuth: new OidcTokenVerifier(
        {
          issuer,
          audience: 'crew-mate',
          subject: 'system:serviceaccount:kthx:crew-proxy-native',
        },
        { fetch: fetchMock, now: () => now, singleAudience: true },
      ),
      proxyAuth: new OidcTokenVerifier(
        {
          issuer,
          audience: 'mate',
          subject: 'system:serviceaccount:kthx-engine:kthx-proxy',
        },
        { fetch: fetchMock, now: () => now },
      ),
      clock,
      log,
      metrics,
      fallback: () => false,
    });
    const server = Bun.serve({
      port: 0,
      fetch: (req, srv) => api.fetch(req, srv),
    });
    servers.push(server);

    const token = await sign({
      iss: issuer,
      aud: 'mate',
      sub: 'system:serviceaccount:kthx-engine:kthx-proxy',
      exp: now / 1000 + 300,
    });

    const me = await fetch(new URL('/api/me', server.url), {
      headers: {
        [PROXY_AUTH_HEADER]: `Bearer ${token}`,
        [PROXY_PERSON_HEADER]: 'kid',
      },
    });
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({
      person: { id: 'kid', name: 'Kid', profile: 'investigator' },
    });

    const memberHeaders = {
      [PROXY_AUTH_HEADER]: `Bearer ${token}`,
      [PROXY_PERSON_HEADER]: 'kid',
      [PROXY_LOGIN_HEADER]: 'kid@example.test',
      [PROXY_CREW_ROLE_HEADER]: 'member',
    };
    const crewMember = await fetch(new URL('/api/me', server.url), {
      headers: memberHeaders,
    });
    expect(crewMember.status).toBe(200);
    expect((await crewMember.json()).person).toMatchObject({
      id: 'kid',
      admin: false,
    });
    const refusedAdmin = await fetch(new URL('/api/me', server.url), {
      headers: { ...memberHeaders, [PROXY_CREW_ROLE_HEADER]: 'admin' },
    });
    expect(refusedAdmin.status).toBe(403);

    const crewClaims = {
      iss: issuer,
      aud: ['crew-mate'],
      sub: 'system:serviceaccount:kthx:crew-proxy-native',
      exp: now / 1000 + 300,
    };
    const crewToken = await sign(crewClaims);
    const crewCall = (path: string, origin = 'https://crew.kthx.dev') =>
      api.call(
        new Request(`https://crew.kthx.dev${path}`, {
          headers: {
            ...memberHeaders,
            [PROXY_AUTH_HEADER]: `Bearer ${crewToken}`,
            Origin: origin,
            Upgrade: 'websocket',
          },
        }),
        server,
        (person) => new Response(person.id),
      );
    expect((await crewCall('/talk/device'))?.status).toBe(403);
    expect((await crewCall('/talk', 'https://other.test'))?.status).toBe(403);
    const call = await crewCall('/talk');
    expect(call?.status).toBe(200);
    expect(await call?.text()).toBe('kid');

    const crewRequest = (
      path: string,
      options: {
        credential?: string;
        host?: string;
        role?: string;
        method?: string;
      } = {},
    ) =>
      api.fetch(
        new Request(`http://${options.host ?? 'crew.kthx.dev'}${path}`, {
          method: options.method,
          headers: {
            ...memberHeaders,
            [PROXY_AUTH_HEADER]: `Bearer ${options.credential ?? crewToken}`,
            [PROXY_CREW_ROLE_HEADER]: options.role ?? 'member',
          },
        }),
        server,
      );
    expect((await crewRequest('/api/me')).status).toBe(200);
    expect(
      (
        await crewRequest('/api/internal/people', {
          host: 'mate.mate.svc.cluster.local',
        })
      ).status,
    ).toBe(200);
    expect(
      (await crewRequest('/api/internal/crew-session', { method: 'POST' }))
        .status,
    ).toBe(503);
    expect((await crewRequest('/api/internal/crew-session')).status).toBe(403);
    expect((await crewRequest('/api/internal/people?extra=1')).status).toBe(
      403,
    );
    expect((await crewRequest('/api/impersonations')).status).toBe(403);
    expect(
      (await crewRequest('/api/me', { host: 'legacy.example.test' })).status,
    ).toBe(403);
    expect((await crewRequest('/api/me', { role: '' })).status).toBe(403);
    expect((await crewRequest('/api/me', { role: 'admin' })).status).toBe(403);
    for (const override of [
      { aud: ['crew-engine'] },
      { aud: ['crew-mate', 'mate'] },
      { sub: 'legacy' },
      { iss: `${issuer}/other` },
    ]) {
      expect(
        (
          await crewRequest('/api/me', {
            credential: await sign({ ...crewClaims, ...override }),
          })
        ).status,
      ).toBe(403);
    }

    const spoofed = await fetch(new URL('/api/me', server.url), {
      headers: {
        [PROXY_AUTH_HEADER]: 'Bearer forged',
        [PROXY_PERSON_HEADER]: 'jo',
        [LOGIN_HEADER]: 'jo@example.test',
      },
    });
    expect(spoofed.status).toBe(403);

    const sessions = new URL('/api/internal/crew-session', server.url);
    expect(
      (
        await fetch(sessions, {
          method: 'POST',
          headers: { [LOGIN_HEADER]: 'jo@example.test' },
        })
      ).status,
    ).toBe(403);
    expect(
      (await fetch(sessions, { method: 'POST', headers: memberHeaders }))
        .status,
    ).toBe(503);

    const directPeople = await fetch(
      new URL('/api/internal/people', server.url),
      {
        headers: { [LOGIN_HEADER]: 'jo@example.test' },
      },
    );
    expect(directPeople.status).toBe(403);

    const internalPeople = await fetch(
      new URL('/api/internal/people', server.url),
      {
        headers: { [PROXY_AUTH_HEADER]: `Bearer ${token}` },
      },
    );
    expect(internalPeople.status).toBe(200);
    expect(await internalPeople.json()).toEqual({
      people: [
        {
          id: 'jo',
          name: 'Jo',
          logins: ['jo@example.test'],
          profile: 'operator',
          admin: true,
          crewAdmin: true,
        },
        {
          id: 'kid',
          name: 'Kid',
          logins: ['kid@example.test'],
          profile: 'investigator',
          admin: false,
          crewAdmin: false,
        },
      ],
    });

    const directMe = await fetch(new URL('/api/me', server.url), {
      headers: { [LOGIN_HEADER]: 'jo@example.test' },
    });
    expect(directMe.status).toBe(200);
    expect(await directMe.json()).toMatchObject({
      person: { id: 'jo', name: 'Jo' },
    });
  });

  test('verifies primary and extra issuers independently', async () => {
    const primary = await makeSigningFixture(
      'https://oidc.example.test/offsite',
      'k-offsite',
    );
    const secondary = await makeSigningFixture(
      'https://oidc.example.test/folly',
      'k-folly',
    );
    const now = 1_760_000_000_000;
    const verifier = new OidcTokenVerifier(
      {
        issuer: primary.issuer,
        extraIssuers: [secondary.issuer],
        audience: 'mate',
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

    const cfg = readWebConfig({
      MATE_PROXY_ISSUER: primary.issuer,
      MATE_PROXY_EXTRA_ISSUERS: `${secondary.issuer}/, ${primary.issuer}`,
    });
    expect(cfg.proxyAuth).toEqual({
      issuer: primary.issuer,
      extraIssuers: [secondary.issuer],
      audience: 'mate',
      subject: 'system:serviceaccount:kthx-engine:kthx-proxy',
    });

    const pToken = await primary.sign({
      iss: primary.issuer,
      aud: 'mate',
      sub: 'system:serviceaccount:kthx-engine:kthx-proxy',
      exp: now / 1000 + 300,
    });
    const sToken = await secondary.sign({
      iss: secondary.issuer,
      aud: 'mate',
      sub: 'system:serviceaccount:kthx-engine:kthx-proxy',
      exp: now / 1000 + 300,
    });
    const unknownIssuer = await primary.sign({
      iss: 'https://oidc.example.test/other',
      aud: 'mate',
      sub: 'system:serviceaccount:kthx-engine:kthx-proxy',
      exp: now / 1000 + 300,
    });
    const crossSigned = await primary.sign({
      iss: secondary.issuer,
      aud: 'mate',
      sub: 'system:serviceaccount:kthx-engine:kthx-proxy',
      exp: now / 1000 + 300,
    });

    expect(await verifier.verify(pToken)).toBe(true);
    expect(await verifier.verify(sToken)).toBe(true);
    expect(await verifier.verify(unknownIssuer)).toBe(false);
    expect(await verifier.verify(crossSigned)).toBe(false);
  });
});
