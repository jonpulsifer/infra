import { type Bytes, base64urlDecode, equalBytes } from '@repo/archive/bytes';

export {
  type Bytes,
  base64urlDecode,
  base64urlEncode,
} from '@repo/archive/bytes';

export const ES384 = -35;
export const ES256 = -7;
export const RS256 = -257;

export type WebAuthnAlgorithm = typeof ES384 | typeof ES256 | typeof RS256;

export const SUPPORTED_ALGORITHMS: readonly WebAuthnAlgorithm[] = [
  ES384,
  ES256,
  RS256,
];

export type WebAuthnRejection =
  | 'CLIENT_DATA_MALFORMED'
  | 'CLIENT_DATA_WRONG_TYPE'
  | 'CHALLENGE_MISMATCH'
  | 'ORIGIN_MISMATCH'
  | 'AUTHENTICATOR_DATA_MALFORMED'
  | 'RELYING_PARTY_MISMATCH'
  | 'USER_NOT_PRESENT'
  | 'USER_NOT_VERIFIED'
  | 'UNSUPPORTED_ALGORITHM'
  | 'SIGNATURE_INVALID';

export type CeremonyResult =
  | { readonly ok: true; readonly signCount: number }
  | { readonly ok: false; readonly rejection: WebAuthnRejection };

type Checked =
  | { readonly ok: true }
  | { readonly ok: false; readonly rejection: WebAuthnRejection };

export type CeremonyType = 'webauthn.create' | 'webauthn.get';

export interface ClientDataExpectation {
  readonly clientDataJSON: Bytes;
  readonly type: CeremonyType;
  readonly challenge: string;
  readonly origin: string;
}

export function verifyClientData(expectation: ClientDataExpectation): Checked {
  let parsed: { type?: unknown; challenge?: unknown; origin?: unknown };
  try {
    parsed = JSON.parse(new TextDecoder().decode(expectation.clientDataJSON));
  } catch {
    return { ok: false, rejection: 'CLIENT_DATA_MALFORMED' };
  }

  if (typeof parsed !== 'object' || parsed === null) {
    return { ok: false, rejection: 'CLIENT_DATA_MALFORMED' };
  }
  if (parsed.type !== expectation.type) {
    return { ok: false, rejection: 'CLIENT_DATA_WRONG_TYPE' };
  }
  if (
    typeof parsed.challenge !== 'string' ||
    typeof parsed.origin !== 'string'
  ) {
    return { ok: false, rejection: 'CLIENT_DATA_MALFORMED' };
  }

  const offered = base64urlDecode(parsed.challenge);
  const issued = base64urlDecode(expectation.challenge);
  if (offered === null || issued === null || !equalBytes(offered, issued)) {
    return { ok: false, rejection: 'CHALLENGE_MISMATCH' };
  }
  if (parsed.origin !== expectation.origin) {
    return { ok: false, rejection: 'ORIGIN_MISMATCH' };
  }

  return { ok: true };
}

const AUTHENTICATOR_DATA_HEADER = 37;
const FLAG_USER_PRESENT = 0x01;
const FLAG_USER_VERIFIED = 0x04;

export interface AuthenticatorData {
  readonly rpIdHash: Bytes;
  readonly userPresent: boolean;
  readonly userVerified: boolean;
  readonly signCount: number;
}

export function parseAuthenticatorData(bytes: Bytes): AuthenticatorData | null {
  if (bytes.length < AUTHENTICATOR_DATA_HEADER) return null;
  const flags = bytes[32]!;
  return {
    rpIdHash: bytes.slice(0, 32),
    userPresent: (flags & FLAG_USER_PRESENT) !== 0,
    userVerified: (flags & FLAG_USER_VERIFIED) !== 0,
    signCount: new DataView(bytes.buffer, bytes.byteOffset + 33, 4).getUint32(
      0,
      false,
    ),
  };
}

export function isNewerSignCount(stored: number, offered: number): boolean {
  if (stored === 0 && offered === 0) return true;
  return offered > stored;
}

async function verifyCeremonyEnvelope(args: {
  readonly authenticatorData: string;
  readonly clientDataJSON: string;
  readonly type: CeremonyType;
  readonly expected: ExpectedCeremony;
}): Promise<
  | {
      readonly ok: true;
      readonly authData: Bytes;
      readonly clientBytes: Bytes;
      readonly parsed: AuthenticatorData;
    }
  | { readonly ok: false; readonly rejection: WebAuthnRejection }
> {
  const authData = base64urlDecode(args.authenticatorData);
  if (authData === null) {
    return { ok: false, rejection: 'AUTHENTICATOR_DATA_MALFORMED' };
  }
  const parsed = parseAuthenticatorData(authData);
  if (parsed === null) {
    return { ok: false, rejection: 'AUTHENTICATOR_DATA_MALFORMED' };
  }

  const clientBytes = base64urlDecode(args.clientDataJSON);
  if (clientBytes === null) {
    return { ok: false, rejection: 'CLIENT_DATA_MALFORMED' };
  }

  const client = verifyClientData({
    clientDataJSON: clientBytes,
    type: args.type,
    challenge: args.expected.challenge,
    origin: args.expected.origin,
  });
  if (!client.ok) return client;

  const rpIdHash = new Uint8Array(
    await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(args.expected.rpId),
    ),
  );
  if (!equalBytes(parsed.rpIdHash, rpIdHash)) {
    return { ok: false, rejection: 'RELYING_PARTY_MISMATCH' };
  }
  if (!parsed.userPresent) {
    return { ok: false, rejection: 'USER_NOT_PRESENT' };
  }
  if (!parsed.userVerified) {
    return { ok: false, rejection: 'USER_NOT_VERIFIED' };
  }

  return { ok: true, authData, clientBytes, parsed };
}

export interface ExpectedCeremony {
  readonly challenge: string;
  readonly origin: string;
  readonly rpId: string;
}

export interface RegistrationCeremony {
  readonly authenticatorData: string;
  readonly clientDataJSON: string;
  readonly expected: ExpectedCeremony;
}

export async function verifyRegistration(
  ceremony: RegistrationCeremony,
): Promise<CeremonyResult> {
  const envelope = await verifyCeremonyEnvelope({
    authenticatorData: ceremony.authenticatorData,
    clientDataJSON: ceremony.clientDataJSON,
    type: 'webauthn.create',
    expected: ceremony.expected,
  });
  if (!envelope.ok) return envelope;
  return { ok: true, signCount: envelope.parsed.signCount };
}

export interface StoredCredential {
  readonly publicKey: string;
  readonly algorithm: number;
}

export interface AssertionCeremony {
  readonly credential: StoredCredential;
  readonly authenticatorData: string;
  readonly clientDataJSON: string;
  readonly signature: string;
  readonly expected: ExpectedCeremony;
}

export async function verifyAssertion(
  ceremony: AssertionCeremony,
): Promise<CeremonyResult> {
  if (!isSupported(ceremony.credential.algorithm)) {
    return { ok: false, rejection: 'UNSUPPORTED_ALGORITHM' };
  }

  const envelope = await verifyCeremonyEnvelope({
    authenticatorData: ceremony.authenticatorData,
    clientDataJSON: ceremony.clientDataJSON,
    type: 'webauthn.get',
    expected: ceremony.expected,
  });
  if (!envelope.ok) return envelope;

  const signature = base64urlDecode(ceremony.signature);
  const spki = base64urlDecode(ceremony.credential.publicKey);
  if (signature === null || spki === null) {
    return { ok: false, rejection: 'SIGNATURE_INVALID' };
  }

  const clientHash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', envelope.clientBytes),
  );
  const signed = new Uint8Array(envelope.authData.length + clientHash.length);
  signed.set(envelope.authData, 0);
  signed.set(clientHash, envelope.authData.length);

  const verified = await verifySignature(
    ceremony.credential.algorithm,
    spki,
    signature,
    signed,
  );
  if (!verified) return { ok: false, rejection: 'SIGNATURE_INVALID' };

  return { ok: true, signCount: envelope.parsed.signCount };
}

function isSupported(algorithm: number): algorithm is WebAuthnAlgorithm {
  return SUPPORTED_ALGORITHMS.includes(algorithm as WebAuthnAlgorithm);
}

async function verifySignature(
  algorithm: WebAuthnAlgorithm,
  spki: Bytes,
  signature: Bytes,
  signed: Bytes,
): Promise<boolean> {
  try {
    if (algorithm === RS256) {
      const key = await crypto.subtle.importKey(
        'spki',
        spki,
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['verify'],
      );
      return await crypto.subtle.verify(
        'RSASSA-PKCS1-v1_5',
        key,
        signature,
        signed,
      );
    }

    const spec =
      algorithm === ES384
        ? ({ namedCurve: 'P-384', hash: 'SHA-384', coordinate: 48 } as const)
        : ({ namedCurve: 'P-256', hash: 'SHA-256', coordinate: 32 } as const);

    const raw = derToRawEcdsa(signature, spec.coordinate);
    if (raw === null) return false;

    const key = await crypto.subtle.importKey(
      'spki',
      spki,
      { name: 'ECDSA', namedCurve: spec.namedCurve },
      false,
      ['verify'],
    );
    return await crypto.subtle.verify(
      { name: 'ECDSA', hash: spec.hash },
      key,
      raw,
      signed,
    );
  } catch {
    return false;
  }
}

const P256_COORDINATE = 32;

export function derToRawEcdsa(
  der: Bytes,
  coordinateSize = P256_COORDINATE,
): Bytes | null {
  if (der.length < 8 || der[0] !== 0x30) return null;

  if (der[1]! !== der.length - 2) return null;

  const raw = new Uint8Array(coordinateSize * 2);
  let cursor = 2;

  for (const half of [0, 1]) {
    if (der[cursor] !== 0x02) return null;
    const length = der[cursor + 1]!;
    const start = cursor + 2;
    const end = start + length;
    if (end > der.length) return null;

    let value = der.slice(start, end);
    while (value.length > coordinateSize && value[0] === 0) {
      value = value.slice(1);
    }
    if (value.length === 0 || value.length > coordinateSize) return null;

    raw.set(value, half * coordinateSize + (coordinateSize - value.length));
    cursor = end;
  }

  return cursor === der.length ? raw : null;
}
