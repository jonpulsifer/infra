import { blake3 } from '@noble/hashes/blake3.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { BundleFile } from '@repo/archive/bundle';
import { CloudHttp, type CloudResponse, type Fetcher } from '../cloud/http.ts';
import { missing, type Outcome } from '../cloud/verdict.ts';

const HASH_LENGTH = 32;

const BUCKET_BYTES = 40 * 1024 * 1024;
const BUCKET_FILES = 5_000;

const OFFER_LIMIT = 5_000;

export interface HashedFile {
  readonly path: string;
  readonly hash: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly contentType: string;
}

export type AssetManifest = Readonly<Record<string, string>>;

export function hashOf(file: BundleFile): string {
  const name = file.path.split('/').pop() ?? '';
  const dot = name.lastIndexOf('.');
  const extension = dot <= 0 ? '' : name.slice(dot + 1);
  const base64 = Buffer.from(file.bytes).toString('base64');
  return bytesToHex(blake3(new TextEncoder().encode(base64 + extension))).slice(
    0,
    HASH_LENGTH,
  );
}

export function contentTypeOf(path: string): string {
  return Bun.file(path).type || 'application/octet-stream';
}

export function hashFiles(files: readonly BundleFile[]): HashedFile[] {
  return files.map((file) => ({
    path: file.path,
    hash: hashOf(file),
    bytes: file.bytes,
    contentType: contentTypeOf(file.path),
  }));
}

export interface Envelope<Result> {
  readonly success?: boolean;
  readonly errors?: readonly { code?: number; message?: string }[];
  readonly result?: Result;
}

export function unwrap<Result>(
  response: CloudResponse<Envelope<Result> | undefined>,
): Outcome<Result | undefined> {
  if (!response.ok) return { ok: false, failure: response };
  const envelope = response.value;
  if (envelope?.success === false) {
    const said = (envelope.errors ?? [])
      .map((error) => `${error.code ?? '?'}: ${error.message ?? 'no message'}`)
      .join('; ');
    return {
      ok: false,
      failure: {
        ok: false,
        kind: 'transport',
        message: said === '' ? 'the API refused without saying why' : said,
      },
    };
  }
  return { ok: true, value: envelope?.result };
}

export interface UploadInput {
  readonly client: CloudHttp;
  readonly account: string;
  readonly endpoint: string;
  readonly fetch?: Fetcher;
  readonly project: string;
  readonly files: readonly HashedFile[];
  readonly onProgress?: (line: string) => void;
}

export async function uploadAssets(
  input: UploadInput,
): Promise<Outcome<AssetManifest>> {
  const minted = unwrap(
    await input.client.json<Envelope<{ jwt?: string }>>({
      method: 'GET',
      path: `/accounts/${encodeURIComponent(input.account)}/pages/projects/${encodeURIComponent(input.project)}/upload-token`,
    }),
  );
  if (!minted.ok) return minted;
  const jwt = minted.value?.jwt;
  if (jwt === undefined) {
    return { ok: false, failure: missing('the API minted no upload token') };
  }

  const store = new CloudHttp({
    baseUrl: input.endpoint,
    token: () => jwt,
    ...(input.fetch === undefined ? {} : { fetch: input.fetch }),
  });

  const absent = await missingHashes(store, input.files);
  if (!absent.ok) return absent;

  const wanted = input.files.filter((file) => absent.value.has(file.hash));
  input.onProgress?.(
    `${wanted.length} of ${input.files.length} files are new to this Target`,
  );

  for (const bucket of bucketsOf(wanted)) {
    const uploaded = unwrap(
      await store.json<Envelope<unknown>>({
        method: 'POST',
        path: '/pages/assets/upload',
        body: bucket.map((file) => ({
          key: file.hash,
          value: Buffer.from(file.bytes).toString('base64'),
          metadata: { contentType: file.contentType },
          base64: true,
        })),
      }),
    );
    if (!uploaded.ok) return uploaded;
    input.onProgress?.(`uploaded ${bucket.length} files`);
  }

  for (const chunk of chunksOf(input.files.map((file) => file.hash))) {
    await store.json<Envelope<unknown>>({
      method: 'POST',
      path: '/pages/assets/upsert-hashes',
      body: { hashes: chunk },
    });
  }

  return {
    ok: true,
    value: Object.fromEntries(
      input.files.map((file) => [file.path, file.hash]),
    ),
  };
}

async function missingHashes(
  store: CloudHttp,
  files: readonly HashedFile[],
): Promise<Outcome<Set<string>>> {
  const absent = new Set<string>();
  for (const chunk of chunksOf(files.map((file) => file.hash))) {
    const answered = unwrap(
      await store.json<Envelope<readonly string[]>>({
        method: 'POST',
        path: '/pages/assets/check-missing',
        body: { hashes: chunk },
      }),
    );
    if (!answered.ok) return answered;
    for (const hash of answered.value ?? chunk) absent.add(hash);
  }
  return { ok: true, value: absent };
}

function bucketsOf(files: readonly HashedFile[]): HashedFile[][] {
  const buckets: { files: HashedFile[]; remaining: number }[] = [];
  for (const file of [...files].sort(
    (left, right) => right.bytes.length - left.bytes.length,
  )) {
    const cost = Math.ceil(file.bytes.length / 3) * 4;
    const fits = buckets.find(
      (bucket) =>
        bucket.remaining >= cost && bucket.files.length < BUCKET_FILES,
    );
    if (fits === undefined) {
      buckets.push({ files: [file], remaining: BUCKET_BYTES - cost });
    } else {
      fits.files.push(file);
      fits.remaining -= cost;
    }
  }
  return buckets.map((bucket) => bucket.files);
}

function chunksOf(items: readonly string[]): string[][] {
  const chunks: string[][] = [];
  for (let at = 0; at < items.length; at += OFFER_LIMIT) {
    chunks.push(items.slice(at, at + OFFER_LIMIT));
  }
  return chunks;
}
