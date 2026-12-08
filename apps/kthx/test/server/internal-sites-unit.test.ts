import { afterAll, describe, expect, test } from 'bun:test';
import { base64urlEncode } from '@repo/archive/bytes';
import { parseVisibility } from '../../server/bucket.ts';
import { EngineKeys } from '../../server/engine.ts';
import {
  HOUSEHOLD_COOKIE,
  householdCookie,
  householdPersonOf,
  mintHandoffToken,
  verifyHandoffToken,
} from '../../server/me.ts';

const KEY = 'test-signing-key-one';
const PREV = 'test-signing-key-zero';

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
      { id: 'jon@example.test', name: 'Jon' },
      now,
      60,
    );
    expect(verifyHandoffToken(KEY, 'alpha', token, now + 30_000)).toEqual({
      id: 'jon@example.test',
      name: 'Jon',
    });
    expect(verifyHandoffToken(KEY, 'beta', token, now + 30_000)).toBeNull();
    expect(verifyHandoffToken(KEY, 'alpha', token, now + 61_000)).toBeNull();
    expect(verifyHandoffToken('wrong-key', 'alpha', token, now)).toBeNull();
  });

  test('verifies household cookies including key rotation via previous key', () => {
    const now = 1_700_000_000_000;
    const setCookie = householdCookie(
      PREV,
      'alpha',
      { id: 'sarah@example.test', name: 'Sarah' },
      now,
    );
    expect(setCookie).toContain(`${HOUSEHOLD_COOKIE}=`);
    expect(setCookie).toContain('HttpOnly; Secure; SameSite=None');
    const pair = setCookie.split(';')[0] ?? '';

    const request = new Request('https://alpha.kthx.test/api/me', {
      headers: { cookie: pair },
    });
    expect(householdPersonOf(request, 'alpha', KEY, PREV, now)).toEqual({
      id: 'sarah@example.test',
      name: 'Sarah',
    });
    expect(householdPersonOf(request, 'alpha', KEY, null, now)).toBeNull();
    expect(householdPersonOf(request, 'beta', KEY, PREV, now)).toBeNull();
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

  async function signSubject(sub: string): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const enc = (value: unknown) =>
      base64urlEncode(new TextEncoder().encode(JSON.stringify(value)));
    const head = enc({ alg: 'RS256', kid, typ: 'JWT' });
    const body = enc({
      iss: issuer,
      aud: ['kthx'],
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
