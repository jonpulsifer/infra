import type { SQL } from 'bun';
import { githubSha } from './github-action-policy.ts';
import { type JanitorBinding, janitorBinding } from './janitor.ts';
import type { DependencyDecision } from './workflow-review-contract.ts';

interface DecisionRecord {
  owner: string;
  runId: string;
  decision: DependencyDecision;
  sourceSha: string;
  subject?: AlternativeSubject;
  binding?: JanitorBinding;
}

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
    await tx`
    CREATE TABLE IF NOT EXISTS mate_dependency_decisions (
      owner text NOT NULL, run_id text NOT NULL, candidate_digest text NOT NULL,
      source_sha text NOT NULL, kind text NOT NULL, actor text NOT NULL,
      decision jsonb NOT NULL, binding jsonb, at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (owner, run_id, kind),
      FOREIGN KEY (owner, run_id, candidate_digest) REFERENCES mate_janitor_sources (owner, run_id, candidate_digest)
    )`;
  });
}

class KeepUnavailable extends Error {}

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

  async source(owner: string, runId: string, digest: string) {
    const [row] = await this.sql<{ source_sha: string }[]>`
      SELECT source_sha FROM mate_janitor_sources
      WHERE owner = ${owner} AND run_id = ${runId} AND candidate_digest = ${digest}`;
    return row?.source_sha ?? null;
  }

  async decisions(owner: string, runId: string, digest: string) {
    return this.sql<
      {
        decision: DependencyDecision;
        binding: JanitorBinding | null;
        actor: string;
        at: Date;
        sourceSha: string;
      }[]
    >`
      SELECT d.decision, d.binding, d.actor, d.at, d.source_sha AS "sourceSha"
      FROM mate_dependency_decisions d JOIN mate_janitor_sources s USING (owner, run_id, candidate_digest, source_sha)
      WHERE owner = ${owner} AND run_id = ${runId} AND candidate_digest = ${digest}
      ORDER BY d.at, d.kind`;
  }

  async janitorStarted(owner: string, runId: string) {
    const [row] = await this.sql`
      SELECT 1 FROM mate_workflow_attempts a
      JOIN mate_workflow_runs r ON r.id = a.run_id
      WHERE r.owner = ${owner} AND r.id = ${runId} AND a.node = 'janitor' LIMIT 1`;
    return Boolean(row);
  }

  async record({
    owner,
    runId,
    decision,
    sourceSha,
    subject,
    binding,
  }: DecisionRecord) {
    return this.sql
      .begin(async (tx) => {
        if (decision.kind === 'TRUSTED_PR') {
          const [run] = await tx`
            SELECT id FROM mate_workflow_runs
            WHERE owner = ${owner} AND id = ${runId} FOR UPDATE`;
          if (!run) return false;
          const [attempt] = await tx`
            SELECT 1 FROM mate_workflow_attempts
            WHERE run_id = ${runId} AND node = 'janitor' LIMIT 1`;
          if (attempt) return false;
        }
        const rows = await tx`
        INSERT INTO mate_dependency_decisions (owner, run_id, candidate_digest, source_sha, kind, actor, decision, binding)
        SELECT owner, run_id, candidate_digest, source_sha, ${decision.kind}, ${owner},
          ${JSON.stringify(decision)}::text::jsonb, ${binding ? JSON.stringify(binding) : null}::text::jsonb
        FROM mate_janitor_sources WHERE owner = ${owner} AND run_id = ${runId}
          AND candidate_digest = ${decision.candidateDigest} AND source_sha = ${sourceSha}
        ON CONFLICT DO NOTHING RETURNING kind`;
        if (rows.length !== 1) return false;
        if (subject) {
          const { repository, package: pkg, alternative } = subject;
          const kept = await tx`
          UPDATE mate_janitor_necessity SET kept_by = ${owner}, keep_reason = ${decision.reason}, kept_at = clock_timestamp()
          WHERE owner = ${owner} AND repository = ${repository} AND package = ${pkg}
            AND alternative = ${alternative} AND kept_at IS NULL
          RETURNING first_run`;
          if (kept.length !== 1) throw new KeepUnavailable();
        }
        return true;
      })
      .catch((error) => {
        if (error instanceof KeepUnavailable) return false;
        throw error;
      });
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
