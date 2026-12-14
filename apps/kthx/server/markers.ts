import { listGcsObjects, openGcsObject } from '@repo/archive/gcs';
import {
  type Bucket,
  claimMarker,
  listMarkers,
  MARKER,
  type Marker,
  readMarker,
  removeSite,
  type SiteFile,
  type SiteVisibility,
  type Synced,
  syncSite,
} from './bucket.ts';
import { parseSitePreview, type SitePreview } from './preview.ts';

const PREVIEW_MAX_BYTES = 32_768;
const EMPTY_PREVIEW: SitePreview = { title: null, description: null };

interface HeldPreview {
  readonly generation: string;
  readonly value: Promise<SitePreview>;
}

export class Sites {
  readonly #previews = new Map<string, HeldPreview>();
  readonly rows = new Set<string>();
  readonly databases = new Set<string>();

  constructor(readonly bucket: Bucket) {}

  marker(name: string): Promise<Marker | null> {
    // Point lookups authorize requests; do not cache marker state.
    return readMarker(this.bucket, name);
  }

  all(): Promise<Marker[]> {
    return listMarkers(this.bucket);
  }

  forget(name: string): void {
    this.#previews.delete(name);
  }

  preview(marker: Marker): Promise<SitePreview> {
    const held = this.#previews.get(marker.name);
    if (held !== undefined && held.generation === marker.generation) {
      return held.value;
    }
    const value = this.#readPreview(marker.name).catch(() => {
      const latest = this.#previews.get(marker.name);
      if (latest?.value === value) this.#previews.delete(marker.name);
      return EMPTY_PREVIEW;
    });
    if (this.#previews.size > 10_000) this.#previews.clear();
    this.#previews.set(marker.name, { generation: marker.generation, value });
    return value;
  }

  async #readPreview(name: string): Promise<SitePreview> {
    const stream = await openGcsObject({
      bucketName: this.bucket.bucketName,
      objectName: `${name}/index.html`,
      auth: this.bucket.auth,
    });
    if (stream === null) return EMPTY_PREVIEW;
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const remaining = PREVIEW_MAX_BYTES - total;
        if (value.byteLength >= remaining) {
          chunks.push(value.subarray(0, remaining));
          total += remaining;
          await reader.cancel().catch(() => undefined);
          break;
        }
        chunks.push(value);
        total += value.byteLength;
      }
    } finally {
      reader.releaseLock();
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return parseSitePreview(new TextDecoder().decode(bytes));
  }

  dropped(name: string): void {
    this.forget(name);
    this.rows.delete(name);
    this.databases.delete(name);
  }

  async claim(
    name: string,
    owner: string,
    visibility: SiteVisibility = 'public',
  ): Promise<Marker | null> {
    try {
      return await claimMarker(this.bucket, name, owner, visibility);
    } finally {
      this.forget(name);
    }
  }

  async publish(
    name: string,
    files: readonly SiteFile[],
    owner: string,
    generation: string,
    visibility: SiteVisibility = 'public',
  ): Promise<Synced> {
    try {
      return await syncSite(
        this.bucket,
        name,
        files,
        owner,
        generation,
        undefined,
        visibility,
      );
    } finally {
      this.forget(name);
    }
  }

  async paths(name: string): Promise<string[]> {
    const prefix = `${name}/`;
    const objects = await listGcsObjects({
      bucketName: this.bucket.bucketName,
      auth: this.bucket.auth,
      prefix,
    });
    return objects
      .map((object) => object.name.slice(prefix.length))
      .filter((path) => path !== MARKER);
  }

  async remove(name: string): Promise<number> {
    try {
      return await removeSite(this.bucket, name);
    } finally {
      this.forget(name);
    }
  }
}
