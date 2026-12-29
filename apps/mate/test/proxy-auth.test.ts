import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readWebConfig } from '../src/config.ts';
import { OidcTokenVerifier } from '../src/oidc.ts';
import { parsePeople } from '../src/people.ts';
import { MemoryThreadStore } from '../src/store.ts';
import { Threads } from '../src/threads.ts';
import { WebChannel } from '../src/web.ts';
import {
  PROXY_AUTH_HEADER,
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

const servers: Bun.Server<unknown>[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop(true);
});

describe('mate projected SA proxy auth and /api/internal/people', () => {
  test('reads MATE_PROXY_* config with kthx-engine defaults', () => {
    const cfg = readWebConfig({
      MATE_PROXY_ISSUER: 'https://oidc.example.test/offsite/',
    });
    expect(cfg.proxyAuth).toEqual({
      issuer: 'https://oidc.example.test/offsite',
      audience: 'mate',
      subject: 'system:serviceaccount:kthx-engine:kthx-engine',
    });
  });

  test('requires a valid X-Mate-Proxy-Auth JWT and rejects raw login headers', async () => {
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
      proxyAuth: new OidcTokenVerifier(
        {
          issuer,
          audience: 'mate',
          subject: 'system:serviceaccount:kthx-engine:kthx-engine',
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
      sub: 'system:serviceaccount:kthx-engine:kthx-engine',
      exp: now / 1000 + 300,
    });

    const me = await fetch(new URL('/api/me', server.url), {
      headers: {
        [PROXY_AUTH_HEADER]: `Bearer ${token}`,
        [PROXY_PERSON_HEADER]: 'kid',
        [PROXY_LOGIN_HEADER]: 'kid@example.test',
      },
    });
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({
      person: { id: 'kid', name: 'Kid', profile: 'investigator', admin: false },
    });

    const forged = await fetch(new URL('/api/me', server.url), {
      headers: {
        [PROXY_AUTH_HEADER]: 'Bearer forged',
        [PROXY_PERSON_HEADER]: 'jo',
        'tailscale-user-login': 'jo@example.test',
      },
    });
    expect(forged.status).toBe(403);

    const rawTailscale = await fetch(new URL('/api/me', server.url), {
      headers: { 'tailscale-user-login': 'jo@example.test' },
    });
    expect(rawTailscale.status).toBe(403);

    const rawMateLogin = await fetch(new URL('/api/me', server.url), {
      headers: { [PROXY_LOGIN_HEADER]: 'jo@example.test' },
    });
    expect(rawMateLogin.status).toBe(403);

    const directPeople = await fetch(
      new URL('/api/internal/people', server.url),
      {
        headers: { 'tailscale-user-login': 'jo@example.test' },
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
        },
        {
          id: 'kid',
          name: 'Kid',
          logins: ['kid@example.test'],
          profile: 'investigator',
          admin: false,
        },
      ],
    });
  });

  test('falls back to offline jwksFile when OIDC discovery is unreachable', async () => {
    const { issuer, publicJwk, sign } = await makeSigningFixture();
    const now = 1_760_000_000_000;
    const dir = await mkdtemp(join(tmpdir(), 'mate-jwks-'));
    const jwksFile = join(dir, 'jwks.json');
    try {
      await writeFile(jwksFile, JSON.stringify({ keys: [publicJwk] }));
      const verifier = new OidcTokenVerifier(
        {
          issuer,
          audience: 'mate',
          subject: 'system:serviceaccount:kthx-engine:kthx-engine',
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
        aud: 'mate',
        sub: 'system:serviceaccount:kthx-engine:kthx-engine',
        exp: now / 1000 + 300,
      });
      expect(await verifier.verify(token)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
