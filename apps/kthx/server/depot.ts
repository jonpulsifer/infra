import { link, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { loadDeploymentFederation } from '@repo/archive/federation-credential';
import {
  deleteGcsObject,
  deleteGcsPrefix,
  federatedAuth,
  isPreconditionFailure,
  listGcsObjects,
  readGcsObject,
  uploadToGcsBucket,
  writeGcsObject,
} from '@repo/archive/gcs';
import { type Bucket, FILE_CACHE_CONTROL } from './bucket.ts';
import { contentType } from './mime.ts';

const PUT_TIMEOUT_MS = 60_000;

export async function createGcsFile(
  bucket: Bucket,
  objectName: string,
  bytes: Uint8Array,
): Promise<boolean> {
  try {
    await writeGcsObject({
      ...bucket,
      objectName,
      bytes,
      contentType: contentType(objectName),
      cacheControl: FILE_CACHE_CONTROL,
      ifGenerationMatch: 0,
    });
    return true;
  } catch (cause) {
    if (isPreconditionFailure(cause)) return false;
    throw cause;
  }
}

export interface Depot {
  create(objectName: string, bytes: Uint8Array): Promise<boolean>;
  put(objectName: string, bytes: Uint8Array): Promise<void>;
  open(
    objectName: string,
    maxBytes: number,
  ): Promise<ReadableStream<Uint8Array> | null>;
  delete(objectName: string): Promise<void>;
  list?(prefix: string): Promise<{ name: string; size: number }[]>;
  removePrefix?(prefix: string): Promise<void>;
}

export function bucketDepot(
  bucket: string,
  env: Record<string, string | undefined> = Bun.env,
): Depot {
  const federationOf = async () => {
    const federation = await loadDeploymentFederation(env);
    if (federation === null) {
      throw new Error(
        'KTHX_BUCKET is set but this deployment mounts no cloud credential',
      );
    }
    return federation;
  };

  return {
    async create(objectName, bytes) {
      return createGcsFile(
        { bucketName: bucket, auth: federatedAuth(await federationOf()) },
        objectName,
        bytes,
      );
    },
    async put(objectName, bytes) {
      await uploadToGcsBucket({
        bucketName: bucket,
        objectName,
        bytes,
        federation: await federationOf(),
        timeoutMs: PUT_TIMEOUT_MS,
      });
    },
    async open(objectName, maxBytes) {
      return readGcsObject({
        bucketName: bucket,
        objectName,
        federation: await federationOf(),
        maxBytes,
      });
    },
    async delete(objectName) {
      await deleteGcsObject({
        bucketName: bucket,
        objectName,
        federation: await federationOf(),
      });
    },
    async list(prefix) {
      const federation = await federationOf();
      const objects = await listGcsObjects({
        bucketName: bucket,
        auth: federatedAuth(federation),
        prefix,
      });
      return objects.map(({ name, size }) => ({ name, size }));
    },
    async removePrefix(prefix) {
      const federation = await federationOf();
      await deleteGcsPrefix({
        bucketName: bucket,
        auth: federatedAuth(federation),
        prefix,
      });
    },
  };
}

export function diskDepot(root: string): Depot {
  return {
    async create(objectName, bytes) {
      const path = join(root, objectName);
      await mkdir(dirname(path), { recursive: true });
      const stage = await mkdtemp(join(root, '.import-'));
      try {
        const file = join(stage, 'file');
        await writeFile(file, bytes, { flag: 'wx' });
        await link(file, path);
        return true;
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === 'EEXIST') return false;
        throw cause;
      } finally {
        await rm(stage, { recursive: true });
      }
    },
    async put(objectName, bytes) {
      const path = join(root, objectName);
      await mkdir(dirname(path), { recursive: true });
      await Bun.write(path, bytes);
    },
    async open(objectName, maxBytes) {
      const file = Bun.file(join(root, objectName));
      if (!(await file.exists())) return null;
      if (file.size > maxBytes) {
        throw new Error(`${objectName} is larger than ${maxBytes} bytes`);
      }
      return file.stream();
    },
    delete: (objectName) =>
      rm(join(root, objectName), { force: true }).catch(() => {}),
    async list(prefix) {
      const base = join(root, prefix);
      const entries = await readdir(base, {
        withFileTypes: true,
        recursive: true,
      }).catch(() => null);
      if (entries === null) return [];
      const found: { name: string; size: number }[] = [];
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const full = join(entry.parentPath, entry.name);
        found.push({
          name: full.slice(join(root, '/').length),
          size: Bun.file(full).size,
        });
      }
      return found;
    },
    removePrefix: (prefix) =>
      rm(join(root, prefix), { recursive: true, force: true }).catch(() => {}),
  };
}
