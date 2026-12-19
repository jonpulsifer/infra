import type { SQL } from 'bun';
import type { SnapshotS3Config } from './config.ts';

export type SnapshotKind = 'cold' | 'checkpoint';
export type SnapshotTrigger =
  | 'quiet'
  | 'preempted'
  | 'suspend-expired'
  | 'manual'
  | 'no-pvc';
export type SnapshotCodec = 'tar.zst' | 'tar.gz';

export interface SnapshotRecord {
  readonly id: string;
  readonly threadKey: string;
  readonly kind: SnapshotKind;
  readonly trigger: SnapshotTrigger;
  readonly label: string | null;
  readonly sandboxName: string | null;
  readonly teamBinding?: string;
  readonly s3Key: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly codec: SnapshotCodec;
  readonly gitBranch: string | null;
  readonly gitSha: string | null;
  readonly gitDirty: boolean | null;
  readonly shapeKey: string | null;
  readonly createdAt: number;
  readonly expiresAt: number | null;
}

export interface SnapshotStats {
  readonly count: number;
  readonly totalBytes: number;
}

export interface SnapshotStore {
  insert(record: SnapshotRecord): Promise<void>;
  get(id: string): Promise<SnapshotRecord | undefined>;
  listForThread(threadKey: string): Promise<SnapshotRecord[]>;
  latestForThread(threadKey: string): Promise<SnapshotRecord | undefined>;
  delete(id: string): Promise<SnapshotRecord | undefined>;
  deleteForThread(threadKey: string): Promise<SnapshotRecord[]>;
  expiredBefore(now: number, limit: number): Promise<SnapshotRecord[]>;
  excessForThread(
    threadKey: string,
    keepCold: number,
  ): Promise<SnapshotRecord[]>;
  listThreadKeys(): Promise<string[]>;
  stats(): Promise<SnapshotStats>;
}

export interface SnapshotObjectStore {
  put(key: string, data: Uint8Array, contentType?: string): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}

interface SnapshotRow {
  id: string;
  thread_key: string;
  kind: string;
  trigger: string;
  label: string | null;
  sandbox_name: string | null;
  team_binding: string | null;
  s3_key: string;
  size_bytes: string | number;
  sha256: string;
  codec: string;
  git_branch: string | null;
  git_sha: string | null;
  git_dirty: boolean | null;
  shape_key: string | null;
  created_at: string | number;
  expires_at: string | number | null;
}

function int(value: string | number, name: string): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`snapshot column ${name} is not numeric`);
  }
  return parsed;
}

function toSnapshot(row: SnapshotRow): SnapshotRecord {
  return {
    id: row.id,
    threadKey: row.thread_key,
    kind: row.kind === 'checkpoint' ? 'checkpoint' : 'cold',
    trigger: row.trigger as SnapshotTrigger,
    label: row.label,
    sandboxName: row.sandbox_name,
    teamBinding: row.team_binding ?? undefined,
    s3Key: row.s3_key,
    sizeBytes: int(row.size_bytes, 'size_bytes'),
    sha256: row.sha256,
    codec: row.codec === 'tar.gz' ? 'tar.gz' : 'tar.zst',
    gitBranch: row.git_branch,
    gitSha: row.git_sha,
    gitDirty: row.git_dirty,
    shapeKey: row.shape_key,
    createdAt: int(row.created_at, 'created_at'),
    expiresAt:
      row.expires_at === null ? null : int(row.expires_at, 'expires_at'),
  };
}

export class PostgresSnapshotStore implements SnapshotStore {
  constructor(private readonly sql: SQL) {}

  async insert(record: SnapshotRecord): Promise<void> {
    await this.sql`
      INSERT INTO mate_snapshots (
        id, thread_key, kind, trigger, label, sandbox_name, s3_key,
        size_bytes, sha256, codec, git_branch, git_sha, git_dirty,
        shape_key, created_at, expires_at, team_binding
      )
      VALUES (
        ${record.id}, ${record.threadKey}, ${record.kind}, ${record.trigger},
        ${record.label}, ${record.sandboxName}, ${record.s3Key},
        ${record.sizeBytes}, ${record.sha256}, ${record.codec},
        ${record.gitBranch}, ${record.gitSha}, ${record.gitDirty},
        ${record.shapeKey}, ${record.createdAt}, ${record.expiresAt},
        ${record.teamBinding ?? null}
      )
    `;
  }

  async get(id: string): Promise<SnapshotRecord | undefined> {
    const [row]: SnapshotRow[] = await this.sql`
      SELECT * FROM mate_snapshots WHERE id = ${id}
    `;
    return row ? toSnapshot(row) : undefined;
  }

  async listForThread(threadKey: string): Promise<SnapshotRecord[]> {
    const rows: SnapshotRow[] = await this.sql`
      SELECT * FROM mate_snapshots
      WHERE thread_key = ${threadKey}
      ORDER BY created_at DESC, id DESC
    `;
    return rows.map(toSnapshot);
  }

  async latestForThread(
    threadKey: string,
  ): Promise<SnapshotRecord | undefined> {
    const [row]: SnapshotRow[] = await this.sql`
      SELECT * FROM mate_snapshots
      WHERE thread_key = ${threadKey}
      ORDER BY created_at DESC, id DESC
      LIMIT 1
    `;
    return row ? toSnapshot(row) : undefined;
  }

  async delete(id: string): Promise<SnapshotRecord | undefined> {
    const [row]: SnapshotRow[] = await this.sql`
      DELETE FROM mate_snapshots WHERE id = ${id} RETURNING *
    `;
    return row ? toSnapshot(row) : undefined;
  }

  async deleteForThread(threadKey: string): Promise<SnapshotRecord[]> {
    const rows: SnapshotRow[] = await this.sql`
      DELETE FROM mate_snapshots WHERE thread_key = ${threadKey} RETURNING *
    `;
    return rows.map(toSnapshot);
  }

  async expiredBefore(now: number, limit: number): Promise<SnapshotRecord[]> {
    const rows: SnapshotRow[] = await this.sql`
      SELECT * FROM mate_snapshots
      WHERE expires_at IS NOT NULL AND expires_at <= ${now}
      AND NOT EXISTS (SELECT 1 FROM mate_threads t WHERE t.key = mate_snapshots.thread_key AND t.active_snapshot_id = mate_snapshots.id)
      ORDER BY expires_at ASC
      LIMIT ${limit}
    `;
    return rows.map(toSnapshot);
  }

  async excessForThread(
    threadKey: string,
    keepCold: number,
  ): Promise<SnapshotRecord[]> {
    const rows: SnapshotRow[] = await this.sql`
      SELECT * FROM mate_snapshots
      WHERE thread_key = ${threadKey} AND kind = 'cold'
      ORDER BY created_at DESC, id DESC
      OFFSET ${Math.max(0, keepCold)}
    `;
    return rows.map(toSnapshot);
  }

  async listThreadKeys(): Promise<string[]> {
    const rows: { thread_key: string }[] = await this.sql`
      SELECT DISTINCT thread_key FROM mate_snapshots
    `;
    return rows.map((row) => row.thread_key);
  }

  async stats(): Promise<SnapshotStats> {
    const [row]: { count: string | number; total_bytes: string | number }[] =
      await this.sql`
        SELECT COUNT(*) AS count, COALESCE(SUM(size_bytes), 0) AS total_bytes
        FROM mate_snapshots
      `;
    return {
      count: row ? int(row.count, 'count') : 0,
      totalBytes: row ? int(row.total_bytes, 'total_bytes') : 0,
    };
  }
}

export class MemorySnapshotStore implements SnapshotStore {
  private readonly records = new Map<string, SnapshotRecord>();

  async insert(record: SnapshotRecord): Promise<void> {
    this.records.set(record.id, record);
  }

  async get(id: string): Promise<SnapshotRecord | undefined> {
    return this.records.get(id);
  }

  async listForThread(threadKey: string): Promise<SnapshotRecord[]> {
    return [...this.records.values()]
      .filter((r) => r.threadKey === threadKey)
      .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
  }

  async latestForThread(
    threadKey: string,
  ): Promise<SnapshotRecord | undefined> {
    return (await this.listForThread(threadKey))[0];
  }

  async delete(id: string): Promise<SnapshotRecord | undefined> {
    const found = this.records.get(id);
    if (found) this.records.delete(id);
    return found;
  }

  async deleteForThread(threadKey: string): Promise<SnapshotRecord[]> {
    const found = await this.listForThread(threadKey);
    for (const item of found) this.records.delete(item.id);
    return found;
  }

  async expiredBefore(now: number, limit: number): Promise<SnapshotRecord[]> {
    return [...this.records.values()]
      .filter((r) => r.expiresAt !== null && r.expiresAt <= now)
      .sort((a, b) => (a.expiresAt ?? 0) - (b.expiresAt ?? 0))
      .slice(0, limit);
  }

  async excessForThread(
    threadKey: string,
    keepCold: number,
  ): Promise<SnapshotRecord[]> {
    return (await this.listForThread(threadKey))
      .filter((r) => r.kind === 'cold')
      .slice(Math.max(0, keepCold));
  }

  async listThreadKeys(): Promise<string[]> {
    return [...new Set([...this.records.values()].map((r) => r.threadKey))];
  }

  async stats(): Promise<SnapshotStats> {
    let totalBytes = 0;
    for (const item of this.records.values()) totalBytes += item.sizeBytes;
    return { count: this.records.size, totalBytes };
  }
}

export class S3SnapshotObjectStore implements SnapshotObjectStore {
  private readonly client: Bun.S3Client;

  constructor(config: SnapshotS3Config) {
    this.client = new Bun.S3Client({
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      bucket: config.bucket,
      endpoint: config.endpoint,
      region: config.region,
      virtualHostedStyle: false,
    });
  }

  async put(
    key: string,
    data: Uint8Array,
    contentType = 'application/octet-stream',
  ): Promise<void> {
    await this.client.write(key, data, { type: contentType });
  }

  async get(key: string): Promise<Uint8Array | null> {
    const file = this.client.file(key);
    try {
      if (!(await file.exists())) return null;
      return new Uint8Array(await file.bytes());
    } catch (error) {
      if (isNotFoundError(error)) return null;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    try {
      await this.client.delete(key);
    } catch (error) {
      if (!isNotFoundError(error)) throw error;
    }
  }

  async exists(key: string): Promise<boolean> {
    return this.client.exists(key);
  }
}

function isNotFoundError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as { code?: unknown; statusCode?: unknown }).code;
  const status = (error as { statusCode?: unknown }).statusCode;
  return (
    status === 404 ||
    code === 'NoSuchKey' ||
    code === 'ERR_S3_NOT_FOUND' ||
    error.message.includes('404') ||
    error.message.includes('NoSuchKey')
  );
}

export class MemorySnapshotObjectStore implements SnapshotObjectStore {
  private readonly objects = new Map<string, Uint8Array>();

  async put(key: string, data: Uint8Array): Promise<void> {
    this.objects.set(key, new Uint8Array(data));
  }

  async get(key: string): Promise<Uint8Array | null> {
    const found = this.objects.get(key);
    return found ? new Uint8Array(found) : null;
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }

  async exists(key: string): Promise<boolean> {
    return this.objects.has(key);
  }

  keys(): string[] {
    return [...this.objects.keys()];
  }
}
