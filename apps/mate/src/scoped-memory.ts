import type { SQL } from 'bun';

export const SCOPED_MEMORY_MAX = 16_000;
export const WORKFLOW_MEMORY_LIMIT = 4_000;
export type ScopedMemoryKey = Readonly<{
  scope: 'user' | 'agent' | 'workflow';
  id: string;
}>;

export type ScopedMemorySnapshot = {
  text: string;
  revision: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
};

type MemoryRow = Omit<ScopedMemorySnapshot, 'revision' | 'updatedAt'> & {
  revision: string;
  updatedAt: Date | null;
};

function snapshot(row?: MemoryRow): ScopedMemorySnapshot {
  return {
    text: row?.text ?? '',
    revision: row?.revision ?? null,
    updatedAt: row?.updatedAt?.toISOString() ?? null,
    updatedBy: row?.updatedBy ?? null,
  };
}

export interface ScopedMemoryReader {
  read(key: ScopedMemoryKey): Promise<string>;
}

export interface ScopedMemoryStore extends ScopedMemoryReader {
  write(key: ScopedMemoryKey, text: string, personId: string): Promise<void>;
  inspect(key: ScopedMemoryKey): Promise<ScopedMemorySnapshot>;
  compareAndWrite(
    key: ScopedMemoryKey,
    text: string,
    expectedRevision: string | null,
    personId: string,
  ): Promise<ScopedMemorySnapshot | null>;
}

export class PostgresScopedMemory implements ScopedMemoryStore {
  private migration?: Promise<void>;

  constructor(
    private readonly sql: SQL,
    private readonly ready: () => boolean = () => true,
  ) {}

  private async ensureTable(): Promise<void> {
    if (!this.ready()) throw new Error('Scoped memory store unavailable');
    this.migration ??= this.sql
      .begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtext('mate_scoped_memory'))`;
        await tx`CREATE TABLE IF NOT EXISTS mate_scoped_memory (
        scope text NOT NULL CHECK (scope IN ('user', 'agent', 'workflow')),
        subject text COLLATE "C" NOT NULL,
        text text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 16000),
        PRIMARY KEY (scope, subject)
      )`;
        await tx`ALTER TABLE mate_scoped_memory
          ADD COLUMN IF NOT EXISTS revision uuid NOT NULL DEFAULT gen_random_uuid(),
          ADD COLUMN IF NOT EXISTS updated_at timestamptz,
          ADD COLUMN IF NOT EXISTS updated_by text`;
      })
      .catch((error) => {
        this.migration = undefined;
        throw error;
      });
    await this.migration;
  }

  async read({ scope, id }: ScopedMemoryKey): Promise<string> {
    await this.ensureTable();
    const [row] = await this.sql<{ text: string }[]>`
      SELECT text FROM mate_scoped_memory WHERE scope = ${scope} AND subject = ${id}
    `;
    return row?.text ?? '';
  }

  async inspect({ scope, id }: ScopedMemoryKey): Promise<ScopedMemorySnapshot> {
    await this.ensureTable();
    const [row] = await this.sql<MemoryRow[]>`
      SELECT text, revision, updated_at AS "updatedAt", updated_by AS "updatedBy"
      FROM mate_scoped_memory WHERE scope = ${scope} AND subject = ${id}
    `;
    return snapshot(row);
  }

  async write(
    key: ScopedMemoryKey,
    text: string,
    personId?: string,
  ): Promise<void> {
    await this.mutate(key, text, personId ?? null, undefined);
  }

  async compareAndWrite(
    key: ScopedMemoryKey,
    text: string,
    expectedRevision: string | null,
    personId: string,
  ): Promise<ScopedMemorySnapshot | null> {
    return this.mutate(key, text, personId, expectedRevision);
  }

  private async mutate(
    { scope, id }: ScopedMemoryKey,
    text: string,
    personId: string | null,
    expectedRevision: string | null | undefined,
  ): Promise<ScopedMemorySnapshot | null> {
    await this.ensureTable();
    return this.sql.begin(async (tx) => {
      await tx`SET TRANSACTION ISOLATION LEVEL READ COMMITTED`;
      await tx`SELECT pg_advisory_xact_lock(hashtext(${scope}), hashtext(${id}))`;
      if (expectedRevision !== undefined) {
        const [row] = await tx<{ revision: string }[]>`
          SELECT revision FROM mate_scoped_memory WHERE scope = ${scope} AND subject = ${id}
        `;
        if ((row?.revision ?? null) !== expectedRevision) return null;
      }
      if (text === '') {
        await tx`DELETE FROM mate_scoped_memory WHERE scope = ${scope} AND subject = ${id}`;
        return snapshot();
      }
      const [row] = await tx<MemoryRow[]>`
        INSERT INTO mate_scoped_memory (scope, subject, text, updated_at, updated_by)
        VALUES (${scope}, ${id}, ${text}, clock_timestamp(), ${personId})
        ON CONFLICT (scope, subject) DO UPDATE SET
          text = EXCLUDED.text, revision = EXCLUDED.revision,
          updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by
        RETURNING text, revision, updated_at AS "updatedAt", updated_by AS "updatedBy"
      `;
      return snapshot(row);
    });
  }
}

export type TurnMemoryIdentity = Readonly<{
  personId?: string;
  agentId?: string;
  workflowName?: string;
}>;

export async function readTurnMemory(
  store: ScopedMemoryReader,
  { personId, agentId, workflowName }: TurnMemoryIdentity,
) {
  const [privateUser, agent, workflow] = await Promise.all([
    personId ? store.read({ scope: 'user', id: personId }) : '',
    agentId ? store.read({ scope: 'agent', id: agentId }) : '',
    workflowName ? store.read({ scope: 'workflow', id: workflowName }) : '',
  ]);
  return { privateUser, agent, workflow };
}

export async function readMemoryPreview(
  store: ScopedMemoryReader,
  identity: Omit<TurnMemoryIdentity, 'personId'>,
) {
  const { agent, workflow } = await readTurnMemory(store, {
    agentId: identity.agentId,
    workflowName: identity.workflowName,
  });
  return { agent, workflow };
}
