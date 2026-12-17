import type { SQL } from 'bun';
import { githubSha } from './github-action-policy.ts';
import { type JanitorBinding, janitorBinding } from './janitor.ts';

export type DependencyAlternative = 'subtraction' | 'stdlib';
export interface AlternativeSubject {
  owner: string;
  repository: string;
  package: string;
  alternative: DependencyAlternative;
}

export async function migrateJanitorLedger(sql: SQL) {
  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(114624417, 2)`;
    await tx`
    CREATE TABLE IF NOT EXISTS mate_janitor_necessity (
      owner text NOT NULL, repository text NOT NULL, package text NOT NULL,
      alternative text NOT NULL CHECK (alternative IN ('subtraction', 'stdlib')),
      first_run text NOT NULL,
      kept_by text, keep_reason text, kept_at timestamptz,
      PRIMARY KEY (owner, repository, package, alternative)
    )`;
    await tx`
    CREATE TABLE IF NOT EXISTS mate_janitor_sources (
      owner text NOT NULL, run_id text NOT NULL, candidate_digest text NOT NULL,
      source_sha text NOT NULL, PRIMARY KEY (owner, run_id, candidate_digest)
    )`;
    await tx`
    CREATE TABLE IF NOT EXISTS mate_janitor_pr_bindings (
      owner text NOT NULL, run_id text NOT NULL, candidate_digest text NOT NULL,
      binding jsonb NOT NULL,
      PRIMARY KEY (owner, run_id, candidate_digest)
    )`;
  });
}

/** Server-owned store; never exposed to workflow inputs or to worker tools. */
export class PostgresJanitorLedger {
  constructor(private readonly sql: SQL) {}

  async observe(subject: AlternativeSubject, runId: string) {
    const { owner, repository, package: pkg, alternative } = subject;
    await this.sql`
      INSERT INTO mate_janitor_necessity (owner, repository, package, alternative, first_run)
      VALUES (${owner}, ${repository}, ${pkg}, ${alternative}, ${runId})
      ON CONFLICT DO NOTHING`;
    const [row] = await this.sql<
      { first_run: string; kept_by: string | null }[]
    >`
      SELECT first_run, kept_by FROM mate_janitor_necessity
      WHERE owner = ${owner} AND repository = ${repository} AND package = ${pkg}
        AND alternative = ${alternative}`;
    if (!row) throw new Error('Missing necessity ledger entry');
    return row.kept_by !== null
      ? 'KEEP_DEPENDENCY'
      : row.first_run === runId
        ? 'REPORT_ALTERNATIVE'
        : 'ALREADY_REPORTED';
  }

  /** Only a trusted operator path may call this. Acknowledging a run is not a keep decision. */
  async recordKeep(subject: AlternativeSubject, actor: string, reason: string) {
    if (!actor.trim() || !reason.trim() || reason.length > 2000)
      throw new Error('A keep decision needs an actor and a bounded rationale');
    const { owner, repository, package: pkg, alternative } = subject;
    const rows = await this.sql`
      UPDATE mate_janitor_necessity SET kept_by = ${actor}, keep_reason = ${reason}, kept_at = clock_timestamp()
      WHERE owner = ${owner} AND repository = ${repository} AND package = ${pkg}
        AND alternative = ${alternative} AND kept_at IS NULL
      RETURNING first_run`;
    return rows.length === 1;
  }

  async pinSource(
    owner: string,
    runId: string,
    digest: string,
    sourceSha: string,
  ) {
    await this.sql`
      INSERT INTO mate_janitor_sources (owner, run_id, candidate_digest, source_sha)
      VALUES (${owner}, ${runId}, ${digest}, ${githubSha.parse(sourceSha)})
      ON CONFLICT DO NOTHING`;
  }

  async binding(
    owner: string,
    runId: string,
    digest: string,
  ): Promise<unknown> {
    const [row] = await this.sql<{ binding: unknown }[]>`
      SELECT binding FROM mate_janitor_pr_bindings
      JOIN mate_janitor_sources USING (owner, run_id, candidate_digest)
      WHERE binding->>'sourceSha' = source_sha AND owner = ${owner} AND run_id = ${runId} AND candidate_digest = ${digest}`;
    return row?.binding ?? null;
  }

  /** Reserved for externally verified provenance, not GitHub author names or PR text. */
  async attest(
    owner: string,
    runId: string,
    digest: string,
    binding: JanitorBinding,
  ) {
    const rows = await this.sql`
      INSERT INTO mate_janitor_pr_bindings (owner, run_id, candidate_digest, binding)
      VALUES (${owner}, ${runId}, ${digest}, ${JSON.stringify(janitorBinding.parse(binding))}::text::jsonb)
      ON CONFLICT DO NOTHING RETURNING run_id`;
    return rows.length === 1;
  }
}
