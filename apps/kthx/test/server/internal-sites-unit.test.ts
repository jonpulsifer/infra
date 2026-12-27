import { afterAll, describe, expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import { base64urlEncode } from '@repo/archive/bytes';
import { fakeGcs } from '@repo/archive/fake-gcs';
import {
  ACCESS_EPOCH_KEY,
  parseVisibility,
  VISIBILITY_KEY,
  writeMarker,
} from '../../server/bucket.ts';
import { EngineKeys } from '../../server/engine.ts';
import {
  internalSitesApi,
  verifyInternalCaller,
} from '../../server/internal-sites.ts';
import { Sites } from '../../server/markers.ts';
import {
  HOUSEHOLD_COOKIE,
  householdCookie,
  householdPersonOf,
  mintHandoffToken,
  verifyHandoffToken,
} from '../../server/me.ts';
import type { Ctx } from '../../server/sites.ts';

const KEY = 'test-signing-key-one';
const PREV = 'test-signing-key-zero';
const EPOCH = 'site-access-epoch';

describe('site visibility parsing', () => {
  test('defaults missing or unknown metadata to public', () => {
    expect(parseVisibility(undefined)).toBe('public');
    expect(parseVisibility('')).toBe('public');
    expect(parseVisibility('weird')).toBe('public');
    expect(parseVisibility('PUBLIC')).toBe('public');
  });

  test('recognizes unlisted and household values', () => {
    expect(parseVisibility('unlisted')).toBe('unlisted');
    expect(parseVisibility(' household ')).toBe('household');
  });
});

describe('household handoff tokens and cookies', () => {
  test('mints and verifies a site-scoped handoff token', () => {
    const now = 1_700_000_000_000;
    const token = mintHandoffToken(
      KEY,
      'alpha',
      EPOCH,
      { id: 'jon@example.test', name: 'Jon' },
      now,
      60,
    );
    expect(
      verifyHandoffToken(KEY, 'alpha', EPOCH, token, now + 30_000),
    ).toEqual({
      id: 'jon@example.test',
      name: 'Jon',
    });
    expect(
      verifyHandoffToken(KEY, 'beta', EPOCH, token, now + 30_000),
    ).toBeNull();
    expect(
      verifyHandoffToken(KEY, 'alpha', EPOCH, token, now + 61_000),
    ).toBeNull();
    expect(
      verifyHandoffToken('wrong-key', 'alpha', EPOCH, token, now),
    ).toBeNull();
  });

  test('rejects credentials issued before epochs and safely adopts legacy markers', async () => {
    const gcs = fakeGcs();
    try {
      const bucketName = 'legacy-markers';
      const sites = new Sites({
        bucketName,
        auth: { endpoint: gcs.url, token: () => 'test' },
      });
      gcs.put(bucketName, 'legacy/.kthx', '{}', {
        metadata: { [VISIBILITY_KEY]: 'household' },
      });
      const legacy = await sites.marker('legacy');
      if (!legacy) throw new Error('missing legacy marker');
      expect(legacy.accessEpoch).toBe(`legacy:${legacy.generation}`);
      const now = 1_700_000_000_000;
      const person = { id: 'alice-id', name: 'Alice' };
      const payload = Buffer.from(
        JSON.stringify({
          s: 'legacy',
          id: person.id,
          n: person.name,
          e: now / 1000 + 60,
        }),
      ).toString('base64url');
      const oldCredential = (scope: string) =>
        `${payload}.${createHmac('sha256', KEY).update(`${scope}:${payload}`).digest('base64url')}`;
      const request = new Request('https://legacy.kthx.test/', {
        headers: { cookie: `${HOUSEHOLD_COOKIE}=${oldCredential('hh')}` },
      });
      expect(
        verifyHandoffToken(
          KEY,
          'legacy',
          legacy.accessEpoch,
          oldCredential('handoff'),
          now,
        ),
      ).toBeNull();
      expect(
        householdPersonOf(
          request,
          'legacy',
          legacy.accessEpoch,
          KEY,
          null,
          now,
        ),
      ).toBeNull();

      const bound = mintHandoffToken(
        KEY,
        'legacy',
        legacy.accessEpoch,
        person,
        now,
      );
      const updated = await writeMarker(
        sites.bucket,
        legacy.name,
        'alice@example.test',
        legacy,
        new Date(),
        legacy.visibility,
      );
      expect(updated.generation).not.toBe(legacy.generation);
      expect(
        gcs.get(bucketName, 'legacy/.kthx')?.metadata[ACCESS_EPOCH_KEY],
      ).toBe(legacy.accessEpoch);
      expect(
        verifyHandoffToken(KEY, 'legacy', updated.accessEpoch, bound, now),
      ).toEqual(person);
    } finally {
      gcs.stop();
    }
  });

  test('verifies household cookies including key rotation via previous key', () => {
    const now = 1_700_000_000_000;
    const setCookie = householdCookie(
      PREV,
      'alpha',
      EPOCH,
      { id: 'sarah@example.test', name: 'Sarah' },
      now,
    );
    expect(setCookie).toContain(`${HOUSEHOLD_COOKIE}=`);
    expect(setCookie).toContain('HttpOnly; Secure; SameSite=None');
    const pair = setCookie.split(';')[0] ?? '';

    const request = new Request('https://alpha.kthx.test/api/me', {
      headers: { cookie: pair },
    });
    expect(householdPersonOf(request, 'alpha', EPOCH, KEY, PREV, now)).toEqual({
      id: 'sarah@example.test',
      name: 'Sarah',
    });
    expect(
      householdPersonOf(request, 'alpha', EPOCH, KEY, null, now),
    ).toBeNull();
    expect(
      householdPersonOf(request, 'beta', EPOCH, KEY, PREV, now),
    ).toBeNull();
  });
});

const INTERNAL_KID = 'internal-signer';
const INTERNAL_PAIR = (await crypto.subtle.generateKey(
  {
    name: 'RSASSA-PKCS1-v1_5',
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: 'SHA-256',
  },
  true,
  ['sign', 'verify'],
)) as CryptoKeyPair;
const INTERNAL_JWK = {
  ...(await crypto.subtle.exportKey('jwk', INTERNAL_PAIR.publicKey)),
  kid: INTERNAL_KID,
  use: 'sig',
  alg: 'RS256',
};

describe('EngineKeys multiple internalSubjects', () => {
  const kid = INTERNAL_KID;
  const pair = INTERNAL_PAIR;
  const jwk = INTERNAL_JWK;

  let issuer = '';
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === '/.well-known/openid-configuration') {
        return Response.json({
          issuer,
          jwks_uri: `${issuer}/jwks`,
        });
      }
      if (path === '/jwks') {
        return Response.json({ keys: [jwk] });
      }
      return new Response('missing', { status: 404 });
    },
  });
  issuer = `http://127.0.0.1:${server.port}`;

  afterAll(() => {
    server.stop(true);
  });

  async function signSubject(sub: string, aud = ['kthx']): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const enc = (value: unknown) =>
      base64urlEncode(new TextEncoder().encode(JSON.stringify(value)));
    const head = enc({ alg: 'RS256', kid, typ: 'JWT' });
    const body = enc({
      iss: issuer,
      aud,
      sub,
      iat: now,
      exp: now + 300,
    });
    const sig = await crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5',
      pair.privateKey,
      new TextEncoder().encode(`${head}.${body}`),
    );
    return `${head}.${body}.${base64urlEncode(sig)}`;
  }

  test('Crew tokens authenticate only human console site and grants requests', async () => {
    const sub = 'system:serviceaccount:kthx:crew-proxy-native';
    const engine = new EngineKeys({
      issuer,
      audience: 'kthx',
      subject: 'engine',
    });
    const token = await signSubject(sub, ['crew-kthx']);
    const ctx = {
      engine,
      config: {
        internalSubjects: ['engine'],
        adminLogins: ['admin@example.test'],
      },
    } as unknown as Ctx;
    const makeRequest = (
      path: string,
      extra: Record<string, string> = {},
      jwt = token,
    ) => {
      return new Request(`http://localhost${path}`, {
        headers: {
          'x-kthx-proxy-auth': `Bearer ${jwt}`,
          'x-kthx-principal-kind': 'human',
          'x-kthx-crew-session': '1',
          'x-kthx-role': 'member',
          'x-kthx-owner-login': 'admin@example.test',
          ...extra,
        },
      });
    };
    const check = (
      path: string,
      extra?: Record<string, string>,
      jwt?: string,
    ) => {
      return verifyInternalCaller(
        makeRequest(path, extra, jwt),
        ctx,
        path.split('/'),
      );
    };
    const sites = '/api/internal/sites';
    expect(await check(sites)).toBe(true);
    expect(await check(sites, { 'x-kthx-crew-session': '' })).toBe(false);
    expect(await check(sites, { 'x-kthx-role': '' })).toBe(false);
    const list = await internalSitesApi(
      makeRequest(`${sites}?scope=all`),
      ctx,
      sites.split('/'),
    );
    expect(list.status).toBe(403);
    expect(await check(`${sites}/demo/files`)).toBe(true);
    expect(await check('/api/internal/grants')).toBe(true);
    expect(await check('/api/internal/tokens')).toBe(false);
    expect(await check('/api/cli/sites')).toBe(false);
    expect(await check(`${sites}/demo/preview-files`)).toBe(false);
    expect(await check(sites, { 'x-kthx-private-preview': '-' })).toBe(false);
    expect(await check(sites, { 'x-kthx-principal-kind': 'agent' })).toBe(
      false,
    );
    expect((await engine.verify(token)).ok).toBe(false);
    for (const aud of [['kthx'], ['crew-engine'], ['crew-kthx', 'kthx']]) {
      expect(await check(sites, {}, await signSubject(sub, aud))).toBe(false);
    }
    expect(
      await check(sites, {}, await signSubject('engine', ['crew-kthx'])),
    ).toBe(false);
    const peer = new EngineKeys({
      issuer: 'https://primary.invalid',
      extraIssuers: [issuer],
      audience: 'kthx',
      subject: 'engine',
    });
    expect((await peer.verify(token, [], true)).ok).toBe(false);
  });

  test('accepts any configured allowedSubjects override while default stays strict', async () => {
    const keys = new EngineKeys({
      issuer,
      audience: 'kthx',
      subject: 'system:serviceaccount:kthx-engine:kthx-engine',
    });
    const mateToken = await signSubject('system:serviceaccount:mate:mate');
    const proxyToken = await signSubject(
      'system:serviceaccount:kthx-engine:kthx-proxy',
    );
    const strangerToken = await signSubject(
      'system:serviceaccount:default:rogue',
    );

    expect((await keys.verify(mateToken)).ok).toBe(false);
    expect(
      (
        await keys.verify(mateToken, [
          'system:serviceaccount:kthx-engine:kthx-engine',
          'system:serviceaccount:mate:mate',
          'system:serviceaccount:kthx-engine:kthx-proxy',
        ])
      ).ok,
    ).toBe(true);
    expect(
      (
        await keys.verify(proxyToken, [
          'system:serviceaccount:kthx-engine:kthx-engine',
          'system:serviceaccount:mate:mate',
          'system:serviceaccount:kthx-engine:kthx-proxy',
        ])
      ).ok,
    ).toBe(true);
    expect(
      (
        await keys.verify(strangerToken, [
          'system:serviceaccount:kthx-engine:kthx-engine',
          'system:serviceaccount:mate:mate',
          'system:serviceaccount:kthx-engine:kthx-proxy',
        ])
      ).ok,
    ).toBe(false);
  });
});
