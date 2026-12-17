import type { SQL } from 'bun';

export const SCOPED_MEMORY_MAX = 16_000;
export type ScopedMemoryKey = Readonly<{
  scope: 'user' | 'agent' | 'workflow';
  id: string;
}>;

export interface ScopedMemoryReader {
  read(key: ScopedMemoryKey): Promise<string>;
}

export interface ScopedMemoryStore extends ScopedMemoryReader {
  /** An empty value deletes the entry. There is no cross-scope copy or fallback. */
  write(key: ScopedMemoryKey, text: string): Promise<void>;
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

  async write({ scope, id }: ScopedMemoryKey, text: string): Promise<void> {
    await this.ensureTable();
    if (text === '') {
      await this
        .sql`DELETE FROM mate_scoped_memory WHERE scope = ${scope} AND subject = ${id}`;
    } else {
      await this.sql`
        INSERT INTO mate_scoped_memory (scope, subject, text) VALUES (${scope}, ${id}, ${text})
        ON CONFLICT (scope, subject) DO UPDATE SET text = EXCLUDED.text
      `;
    }
  }
}

export type TurnMemoryIdentity = Readonly<{
  /** Authenticated active speaker, never thread owner, last speaker, or run owner. */
  personId?: string;
  /** Resolved executing agent, not a tag or requested profile. */
  agentId: string;
  /** Trusted durable workflow definition name; omit for regular turns. */
  workflowName?: string;
}>;

/** Call per turn, never when building or caching a reusable profile/session prompt. */
export async function readTurnMemory(
  store: ScopedMemoryReader,
  { personId, agentId, workflowName }: TurnMemoryIdentity,
) {
  const [privateUser, agent, workflow] = await Promise.all([
    personId ? store.read({ scope: 'user', id: personId }) : '',
    store.read({ scope: 'agent', id: agentId }),
    workflowName ? store.read({ scope: 'workflow', id: workflowName }) : '',
  ]);
  return { privateUser, agent, workflow };
}

/** Preview must not read or show user memory, even for superadmins. */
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
