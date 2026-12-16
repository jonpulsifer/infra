import { crc32c } from '@repo/archive/crc32c';
import {
  deleteGcsPrefix,
  type GcsAuth,
  GcsError,
  type GcsObjectInfo,
  isPreconditionFailure,
  listGcsObjects,
  readGcsBytes,
  removeGcsObject,
  statGcsObject,
  writeGcsObject,
} from '@repo/archive/gcs';
import { contentType } from './mime.ts';

export const MARKER = '.kthx';
export const OWNER_KEY = 'kthx-owner';
export const DEPLOYED_KEY = 'kthx-deployed';
export const VISIBILITY_KEY = 'kthx-visibility';
export const ACCESS_EPOCH_KEY = 'kthx-access-epoch';

export type SiteVisibility = 'public' | 'unlisted' | 'household' | 'private';

export function parseVisibility(raw: string | undefined): SiteVisibility {
  const value = raw?.trim().toLowerCase();
  if (value === 'unlisted' || value === 'household' || value === 'private') {
    return value;
  }
  return 'public';
}

export function isPrivateStorage(visibility: SiteVisibility): boolean {
  return visibility === 'household' || visibility === 'private';
}

export const FILE_CACHE_CONTROL = 'no-cache';

const UPLOAD_WIDTH = 8;

export interface Bucket {
  readonly bucketName: string;
  readonly auth: GcsAuth;
}

export interface Marker {
  readonly name: string;
  readonly owner: string;
  readonly deployed: string | null;
  readonly written: string | null;
  readonly generation: string;
  readonly visibility: SiteVisibility;
  readonly accessEpoch: string;
}

export function ownsPrivateSite(
  marker: Marker,
  login: string | undefined,
): boolean {
  return Boolean(login) && marker.owner === login;
}

export const markerName = (name: string): string => `${name}/${MARKER}`;

export function markerOf(name: string, object: GcsObjectInfo): Marker {
  return {
    name,
    owner: (object.metadata[OWNER_KEY] ?? '').trim().toLowerCase(),
    deployed: object.metadata[DEPLOYED_KEY] ?? null,
    written: object.timeCreated ?? object.updated,
    generation: object.generation,
    visibility: parseVisibility(object.metadata[VISIBILITY_KEY]),
    accessEpoch:
      object.metadata[ACCESS_EPOCH_KEY] || `legacy:${object.generation}`,
  };
}

export async function readMarker(
  bucket: Bucket,
  name: string,
): Promise<Marker | null> {
  const object = await statGcsObject({
    bucketName: bucket.bucketName,
    objectName: markerName(name),
    auth: bucket.auth,
  });
  return object === null ? null : markerOf(name, object);
}

export async function listMarkers(bucket: Bucket): Promise<Marker[]> {
  const objects = await listGcsObjects({
    bucketName: bucket.bucketName,
    auth: bucket.auth,
    matchGlob: `*/${MARKER}`,
  });
  return objects.map((object) =>
    markerOf(object.name.slice(0, -MARKER.length - 1), object),
  );
}

export async function writeMarker(
  bucket: Bucket,
  name: string,
  owner: string,
  previous: Marker | null,
  deployed = new Date(),
  visibility: SiteVisibility = 'public',
): Promise<Marker> {
  const object = await writeGcsObject({
    bucketName: bucket.bucketName,
    objectName: markerName(name),
    auth: bucket.auth,
    bytes: new TextEncoder().encode('{}'),
    contentType: 'application/json',
    metadata: {
      [OWNER_KEY]: owner.trim().toLowerCase(),
      [DEPLOYED_KEY]: deployed.toISOString(),
      [ACCESS_EPOCH_KEY]:
        previous !== null &&
        previous.visibility === visibility &&
        (visibility !== 'private' ||
          previous.owner === owner.trim().toLowerCase())
          ? previous.accessEpoch
          : crypto.randomUUID(),
      ...(visibility !== 'public' ? { [VISIBILITY_KEY]: visibility } : {}),
    },
    ifGenerationMatch: previous?.generation ?? 0,
  });
  return markerOf(name, object);
}

export async function claimMarker(
  bucket: Bucket,
  name: string,
  owner: string,
  visibility: SiteVisibility = 'public',
): Promise<Marker | null> {
  try {
    return await writeMarker(bucket, name, owner, null, new Date(), visibility);
  } catch (cause) {
    if (isPreconditionFailure(cause)) return null;
    throw cause;
  }
}

export interface SiteFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

export interface Synced {
  readonly uploaded: readonly string[];
  readonly unchanged: number;
  readonly deleted: readonly string[];
  readonly marker: Marker;
}

export class SiteRaced extends Error {
  override readonly name = 'SiteRaced';
}

const isHtml = (path: string): boolean => /\.html?$/i.test(path);

export async function syncSite(
  bucket: Bucket,
  name: string,
  files: readonly SiteFile[],
  owner: string,
  generation: string,
  onUpload: (path: string) => void = () => {},
  visibility: SiteVisibility = 'public',
): Promise<Synced> {
  const prefix = `${name}/`;
  const remote = new Map<string, string | null>();
  for (const object of await listGcsObjects({
    bucketName: bucket.bucketName,
    auth: bucket.auth,
    prefix,
  })) {
    const path = object.name.slice(prefix.length);
    if (path !== MARKER) remote.set(path, object.crc32c);
  }

  const changed = files.filter(
    (file) => remote.get(file.path) !== crc32c(file.bytes),
  );
  const upload = async (batch: readonly SiteFile[]) => {
    for (let at = 0; at < batch.length; at += UPLOAD_WIDTH) {
      await Promise.all(
        batch.slice(at, at + UPLOAD_WIDTH).map(async (file) => {
          await writeGcsObject({
            bucketName: bucket.bucketName,
            objectName: `${prefix}${file.path}`,
            auth: bucket.auth,
            bytes: file.bytes,
            contentType: contentType(file.path),
            cacheControl: FILE_CACHE_CONTROL,
          });
          onUpload(file.path);
        }),
      );
    }
  };
  await upload(changed.filter((file) => !isHtml(file.path)));
  await upload(changed.filter((file) => isHtml(file.path)));

  const current = await readMarker(bucket, name);
  if (current?.generation !== generation) {
    throw new SiteRaced(
      `${name} was deployed by ${current?.owner || 'someone else'} while this deploy ran`,
    );
  }
  const wanted = new Set(files.map((file) => file.path));
  const extras = [...remote.keys()].filter((path) => !wanted.has(path));
  for (let at = 0; at < extras.length; at += UPLOAD_WIDTH) {
    await Promise.all(
      extras.slice(at, at + UPLOAD_WIDTH).map((path) =>
        removeGcsObject({
          bucketName: bucket.bucketName,
          objectName: `${prefix}${path}`,
          auth: bucket.auth,
        }),
      ),
    );
  }

  let marker: Marker;
  try {
    marker = await writeMarker(
      bucket,
      name,
      owner,
      current,
      new Date(),
      visibility,
    );
  } catch (cause) {
    if (isPreconditionFailure(cause)) {
      throw new SiteRaced(
        `${name} was deployed by someone else while this deploy ran`,
      );
    }
    throw cause;
  }
  return {
    uploaded: changed.map((file) => file.path),
    unchanged: files.length - changed.length,
    deleted: extras,
    marker,
  };
}

export function removeSite(bucket: Bucket, name: string): Promise<number> {
  return deleteGcsPrefix({
    bucketName: bucket.bucketName,
    auth: bucket.auth,
    prefix: `${name}/`,
    last: markerName(name),
  });
}

export async function readSiteObject(
  bucket: Bucket,
  name: string,
  path: string,
  maxBytes: number,
): Promise<Uint8Array | null> {
  return readGcsBytes({
    bucketName: bucket.bucketName,
    objectName: `${name}/${path}`,
    auth: bucket.auth,
    maxBytes,
  });
}

export async function clearSiteObjects(
  bucket: Bucket,
  name: string,
): Promise<void> {
  const prefix = `${name}/`;
  const objects = await listGcsObjects({
    bucketName: bucket.bucketName,
    auth: bucket.auth,
    prefix,
  });
  const targets = objects.filter((object) => object.name !== markerName(name));
  for (let at = 0; at < targets.length; at += UPLOAD_WIDTH) {
    await Promise.all(
      targets.slice(at, at + UPLOAD_WIDTH).map((object) =>
        removeGcsObject({
          bucketName: bucket.bucketName,
          objectName: object.name,
          auth: bucket.auth,
        }),
      ),
    );
  }
}

export { GcsError, isPreconditionFailure };
