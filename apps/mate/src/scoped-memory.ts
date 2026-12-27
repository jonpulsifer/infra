import type { SQL } from 'bun';
import { PrivateFacts } from './private-memory.ts';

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
  paused: boolean;
  lastIncludedAt: string | null;
};

type MemoryRow = Omit<
  ScopedMemorySnapshot,
  'revision' | 'updatedAt' | 'lastIncludedAt'
> & {
  revision: string;
  lastIncludedAt: Date | null;
  updatedAt: Date | null;
};

function snapshot(row?: MemoryRow): ScopedMemorySnapshot {
  return {
    paused: row?.paused ?? false,
    lastIncludedAt: row?.lastIncludedAt?.toISOString() ?? null,
    text: row?.text ?? '',
    revision: row?.revision ?? null,
    updatedAt: row?.updatedAt?.toISOString() ?? null,
    updatedBy: row?.updatedBy ?? null,
  };
}

type Capture = (record: () => Promise<void>) => void;

export interface ScopedMemoryReader {
  readonly facts?: PrivateFacts;
  read(key: ScopedMemoryKey, capture?: Capture): Promise<string>;
}

export interface ScopedMemoryStore extends ScopedMemoryReader {
  setPaused(
    personId: string,
    revision: string,
    paused: boolean,
  ): Promise<ScopedMemorySnapshot | null>;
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
  readonly facts: PrivateFacts;

  constructor(
    private readonly sql: SQL,
    private readonly ready: () => boolean = () => true,
  ) {
    this.facts = new PrivateFacts(sql, () => this.ensureTable());
  }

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
          ADD COLUMN IF NOT EXISTS updated_by text,
          ADD COLUMN IF NOT EXISTS paused boolean NOT NULL DEFAULT false,
          ADD COLUMN IF NOT EXISTS last_included_at timestamptz`;
        await tx`CREATE TABLE IF NOT EXISTS mate_private_facts(
          owner text COLLATE "C" NOT NULL,
          id uuid NOT NULL DEFAULT gen_random_uuid(),
          revision uuid NOT NULL DEFAULT gen_random_uuid(),
          text text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 16000),
          source text NOT NULL CHECK (source IN ('settings','chat')),
          pending boolean NOT NULL DEFAULT false,
          paused boolean NOT NULL DEFAULT false,
          created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
          updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
          last_included_at timestamptz,
          PRIMARY KEY (owner,id)
        )`;
      })
      .catch((error) => {
        this.migration = undefined;
        throw error;
      });
    await this.migration;
  }

  async read(
    { scope, id }: ScopedMemoryKey,
    capture?: Capture,
  ): Promise<string> {
    await this.ensureTable();
    const [row] = await this.sql<{ text: string; revision: string }[]>`
      SELECT text,revision FROM mate_scoped_memory WHERE NOT paused AND scope = ${scope} AND subject = ${id}
    `;
    const revision = row?.revision;
    if (revision)
      capture?.(async () => {
        await this
          .sql`UPDATE mate_scoped_memory SET last_included_at = GREATEST(last_included_at, statement_timestamp())
        WHERE scope = ${scope} AND subject = ${id} AND revision = ${revision} AND NOT paused`;
      });
    return row?.text ?? '';
  }

  async setPaused(personId: string, revision: string, paused: boolean) {
    await this.ensureTable();
    return this.sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext('user'), hashtext(${personId}))`;
      const [row] = await tx<
        MemoryRow[]
      >`UPDATE mate_scoped_memory SET paused = ${paused}, revision = gen_random_uuid()
        WHERE scope = 'user' AND subject = ${personId} AND revision::text = ${revision}
        RETURNING text, revision, updated_at AS "updatedAt", updated_by AS "updatedBy", paused, last_included_at AS "lastIncludedAt"`;
      return row ? snapshot(row) : null;
    });
  }

  async inspect({ scope, id }: ScopedMemoryKey): Promise<ScopedMemorySnapshot> {
    await this.ensureTable();
    const [row] = await this.sql<MemoryRow[]>`
      SELECT text, revision, updated_at AS "updatedAt", updated_by AS "updatedBy", paused, last_included_at AS "lastIncludedAt"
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
      if (scope === 'user' && text) {
        const facts = await tx<
          { text: string }[]
        >`SELECT text FROM mate_private_facts WHERE owner=${id}`;
        if (
          [text, ...facts.map((fact) => fact.text)].join('\n\n').length >
            SCOPED_MEMORY_MAX ||
          facts.length >= 100
        )
          throw new RangeError('Memory is full');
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
          last_included_at = NULL, updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by
        RETURNING text, revision, updated_at AS "updatedAt", updated_by AS "updatedBy", paused, last_included_at AS "lastIncludedAt"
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

async function readPrivate(
  store: ScopedMemoryReader,
  id: string,
  capture?: Capture,
) {
  const events: Array<() => Promise<void>> = [];
  const record: Capture = (fn) => events.push(fn);
  const note = await store.read({ scope: 'user', id }, record);
  const facts = await store.facts?.read(
    id,
    SCOPED_MEMORY_MAX - (note ? note.length + 2 : 0),
    record,
  );
  if (events.length)
    capture?.(async () => {
      await Promise.all(events.map((fn) => fn()));
    });
  return [note, facts].filter(Boolean).join('\n\n');
}

export async function readTurnMemory(
  store: ScopedMemoryReader,
  { personId, agentId, workflowName }: TurnMemoryIdentity,
  capture?: Capture,
) {
  const [privateUser, agent, workflow] = await Promise.all([
    personId ? readPrivate(store, personId, capture) : '',
    agentId ? store.read({ scope: 'agent', id: agentId }, capture) : '',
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
