import type { SQL } from 'bun';

type Scope = 'configuration' | 'memory';
type Row = { id: string; value: string };

export class TeamStore {
  private readonly local = {
    configuration: new Map<string, string>(),
    memory: new Map<string, string>(),
  };

  constructor(private readonly sql: SQL | null) {}

  async initialize(): Promise<void> {
    if (!this.sql) return;
    await this.sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext('mate_team_state'))`;
      await tx`CREATE TABLE IF NOT EXISTS mate_team_state (
        scope text NOT NULL CHECK (scope IN ('configuration', 'memory')),
        id text COLLATE "C" NOT NULL,
        value text NOT NULL,
        PRIMARY KEY (scope, id)
      )`;
    });
  }

  async configurations(): Promise<Row[]> {
    if (!this.sql)
      return Array.from(this.local.configuration, ([id, value]) => ({
        id,
        value,
      }));
    return this.sql<
      Row[]
    >`SELECT id, value FROM mate_team_state WHERE scope = 'configuration'`;
  }

  async memory(id: string): Promise<string | undefined> {
    if (!this.sql) return this.local.memory.get(id);
    const [row] = await this.sql<{ value: string }[]>`
      SELECT value FROM mate_team_state WHERE scope = 'memory' AND id = ${id}`;
    return row?.value;
  }

  async change<T>(
    scope: Scope,
    id: string,
    update: (value: string | undefined) => T,
  ): Promise<T> {
    if (!this.sql) {
      const next = update(this.local[scope].get(id));
      this.local[scope].set(id, JSON.stringify(next));
      return next;
    }
    return this.sql.begin(async (tx) => {
      await tx`SET TRANSACTION ISOLATION LEVEL READ COMMITTED`;
      await tx`SELECT pg_advisory_xact_lock(hashtext('mate_team_state'), hashtext(${`${scope}:${id}`}))`;
      const [row] = await tx<{ value: string }[]>`
        SELECT value FROM mate_team_state WHERE scope = ${scope} AND id = ${id}`;
      const next = update(row?.value);
      await tx`INSERT INTO mate_team_state (scope, id, value)
        VALUES (${scope}, ${id}, ${JSON.stringify(next)})
        ON CONFLICT (scope, id) DO UPDATE SET value = EXCLUDED.value`;
      return next;
    });
  }
}
