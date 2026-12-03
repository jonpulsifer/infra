import {
  FederationError,
  type FederationOptions,
  workloadIdentityToken,
} from '@repo/archive/federation';
import { type GcsObject, parseGcsLocation } from '@repo/archive/gcs';

export { type GcsObject, parseGcsLocation };

const STORAGE_HOST = 'storage.googleapis.com';

const ALGORITHM = 'GOOG4-RSA-SHA256';

const SCOPE_SUFFIX = 'auto/storage/goog4_request';

export const SIGNED_URL_TTL_SECONDS = 900;

export interface SignedUrlInput {
  readonly location: string;
  readonly federation: FederationOptions;
  readonly ttlSeconds?: number;
  readonly now?: () => Date;
}

export async function fetchableBundleUrl(
  location: string,
  federation: FederationOptions | null | undefined,
  fetch?: FederationOptions['fetch'],
): Promise<string> {
  if (parseGcsLocation(location) === null) return location;
  if (federation === null || federation === undefined) {
    throw new FederationError(
      'no cloud federation is configured, so nothing can be signed to fetch it with',
    );
  }
  return signedObjectUrl({
    location,
    federation: fetch === undefined ? federation : { ...federation, fetch },
  });
}

export async function signedObjectUrl({
  location,
  federation,
  ttlSeconds = SIGNED_URL_TTL_SECONDS,
  now = () => new Date(),
}: SignedUrlInput): Promise<string> {
  const target = parseGcsLocation(location);
  if (target === null) {
    throw new FederationError(
      `${location} is not a gs:// object address, so no signed URL can be minted for it`,
    );
  }

  const signer = signingServiceAccount(federation);
  const at = now();
  const timestamp = basicIso(at);
  const datestamp = timestamp.slice(0, 8);
  const scope = `${datestamp}/${SCOPE_SUFFIX}`;

  const query = canonicalQuery({
    'X-Goog-Algorithm': ALGORITHM,
    'X-Goog-Credential': `${signer}/${scope}`,
    'X-Goog-Date': timestamp,
    'X-Goog-Expires': String(ttlSeconds),
    'X-Goog-SignedHeaders': 'host',
  });

  const path = `/${encodePath(target.bucket)}/${encodePath(target.object)}`;
  const canonicalRequest = [
    'GET',
    path,
    query,
    `host:${STORAGE_HOST}`,
    '',
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const stringToSign = [
    ALGORITHM,
    timestamp,
    scope,
    await sha256Hex(canonicalRequest),
  ].join('\n');

  const signature = await signBlob(federation, signer, stringToSign);
  return `https://${STORAGE_HOST}${path}?${query}&X-Goog-Signature=${signature}`;
}

function signingServiceAccount(federation: FederationOptions): string {
  const url = federation.impersonationUrl;
  if (url === null) {
    throw new FederationError(
      'this installation federates without impersonating a service account, ' +
        'so it has no identity to sign a storage URL as. A hosted build route ' +
        'needs `cloud.federation.impersonationUrl` set to the controller service account.',
    );
  }
  const match = /\/serviceAccounts\/([^/:]+):/.exec(url);
  if (match === null) {
    throw new FederationError(
      `could not read a service account out of the impersonation URL ${url}`,
    );
  }
  return decodeURIComponent(match[1]!);
}

async function signBlob(
  federation: FederationOptions,
  serviceAccount: string,
  payload: string,
): Promise<string> {
  const getToken = workloadIdentityToken({
    ...federation,
    impersonationUrl: null,
  });
  const token = await getToken();

  const url = `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${encodeURIComponent(serviceAccount)}:signBlob`;
  const send = federation.fetch ?? ((request: Request) => fetch(request));
  const response = await send(
    new Request(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        payload: base64(new TextEncoder().encode(payload)),
      }),
    }),
  );
  if (!response.ok) {
    throw new FederationError(
      `signing a storage URL as ${serviceAccount} was refused with ${response.status}: ${await response.text()}`,
    );
  }

  const body = (await response.json()) as { signedBlob?: string };
  if (typeof body.signedBlob !== 'string') {
    throw new FederationError(
      `signing a storage URL as ${serviceAccount} returned no signature`,
    );
  }
  return hex(bytesOfBase64(body.signedBlob));
}

function canonicalQuery(params: Record<string, string>): string {
  const encoded = new Map(
    Object.entries(params).map(
      ([key, value]) => [encodeComponent(key), encodeComponent(value)] as const,
    ),
  );
  return [...encoded.keys()]
    .sort()
    .map((key) => `${key}=${encoded.get(key)}`)
    .join('&');
}

function encodeComponent(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function encodePath(value: string): string {
  return value.split('/').map(encodeComponent).join('/');
}

function basicIso(at: Date): string {
  return `${at.toISOString().replace(/[-:]/g, '').split('.')[0]}Z`;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(value),
  );
  return hex(new Uint8Array(digest));
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  );
}

function base64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function bytesOfBase64(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
