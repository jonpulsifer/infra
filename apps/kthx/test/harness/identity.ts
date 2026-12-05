import { base64urlEncode } from '@repo/archive/bytes';

export const AUDIENCE = 'https://kthx.dev';
export const GCLOUD_AUDIENCE = '32555940559.apps.googleusercontent.com';
export const ISSUER = 'https://accounts.google.com';
const KID = 'kthx-test-key';

const ALGORITHM = {
  name: 'RSASSA-PKCS1-v1_5',
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: 'SHA-256',
} as const;

const EC_ALGORITHM = {
  name: 'ECDSA',
  namedCurve: 'P-384',
} as const;

async function keypair(): Promise<CryptoKeyPair> {
  return (await crypto.subtle.generateKey(ALGORITHM, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
}

const signing = await keypair();
const stray = await keypair();
const ecSigning = (await crypto.subtle.generateKey(EC_ALGORITHM, true, [
  'sign',
  'verify',
])) as CryptoKeyPair;

const jwk = (await crypto.subtle.exportKey('jwk', signing.publicKey)) as Record<
  string,
  unknown
>;
const ecJwk = (await crypto.subtle.exportKey(
  'jwk',
  ecSigning.publicKey,
)) as Record<string, unknown>;

export const JWKS_URL = `data:application/json,${encodeURIComponent(
  JSON.stringify({
    keys: [
      { ...jwk, kid: KID, alg: 'RS256', use: 'sig' },
      { ...ecJwk, kid: `${KID}-es384`, alg: 'ES384', use: 'sig' },
    ],
  }),
)}`;

const segment = (value: unknown): string =>
  base64urlEncode(new TextEncoder().encode(JSON.stringify(value)));

export interface Minted {
  readonly claims?: Record<string, unknown>;
  readonly unpublished?: boolean;
  readonly alg?: 'RS256' | 'ES384';
}

export async function idToken(
  email = 'owner@example.com',
  options: Minted = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const claims: Record<string, unknown> = {
    iss: ISSUER,
    aud: AUDIENCE,
    azp: 'test',
    sub: `sub-${email}`,
    email,
    email_verified: true,
    iat: now,
    exp: now + 3600,
    ...options.claims,
  };
  for (const [key, value] of Object.entries(claims)) {
    if (value === undefined) delete claims[key];
  }
  const alg = options.alg ?? 'RS256';
  const kid = alg === 'ES384' ? `${KID}-es384` : KID;
  const head = segment({ alg, kid, typ: 'JWT' });
  const body = segment(claims);
  const pair =
    options.unpublished === true
      ? stray
      : alg === 'ES384'
        ? ecSigning
        : signing;
  const signature = await crypto.subtle.sign(
    alg === 'ES384' ? { name: 'ECDSA', hash: 'SHA-384' } : ALGORITHM.name,
    pair.privateKey,
    new TextEncoder().encode(`${head}.${body}`),
  );
  return `${head}.${body}.${base64urlEncode(signature)}`;
}
