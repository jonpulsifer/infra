import type { SQL } from 'bun';

const reportLimit = 500;
const dayMs = 86_400_000;

type Run = {
  id: string;
  name: string;
  version: number;
  status: string;
  startedAt: string;
};
export type AnalyticsAttempt = {
  node: string;
  kind: string;
  handler: string | null;
  model: string | null;
  number: number;
  startedAt: string;
  finishedAt: string | null;
  outcome: string | null;
  retryDelayMs: number | null;
  totalTokens: number | null;
  costUsd: number | null;
  apiEquivalentUsd: number | null;
  costEstimated: boolean | null;
};
type Event = {
  node: string;
  event: string;
  at: string;
  target: string | null;
  status: string | null;
};
export type RunSample = Run & { attempts: AnalyticsAttempt[]; events: Event[] };

async function samples(
  sql: SQL,
  owner: string,
  from: string,
  to: string,
  id?: string,
) {
  const rows = await sql<
    (Omit<RunSample, 'startedAt'> & { startedAt: Date })[]
  >`
    WITH selected AS MATERIALIZED (
      SELECT r.id, r.name, r.version, r.status, a.at
      FROM mate_workflow_runs r
      JOIN mate_workflow_audit a ON a.run_id = r.id AND a.event = 'started'
      WHERE r.owner = ${owner} AND ${
        id
          ? sql`r.id = ${id}::uuid`
          : sql`a.at >= ${from}::timestamptz AND a.at < ${to}::timestamptz`
      }
      ORDER BY a.at DESC, a.sequence DESC LIMIT ${id ? 1 : reportLimit + 1}
    )
    SELECT r.id, r.name, r.version, r.status, r.at AS "startedAt",
      coalesce(attempts.rows, '[]'::jsonb) AS attempts,
      coalesce(events.rows, '[]'::jsonb) AS events
    FROM selected r JOIN mate_workflow_versions v USING (name, version)
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object(
        'node', a.node, 'kind', n.data->>'kind', 'handler', n.data->>'handler',
        'model', a.model, 'number', a.number, 'startedAt', a.started_at,
        'finishedAt', a.finished_at, 'outcome', a.outcome,
        'retryDelayMs', a.retry_delay_ms, 'totalTokens', a.total_tokens,
        'apiEquivalentUsd', a.api_equivalent_usd,
        'costUsd', a.cost_usd, 'costEstimated', a.cost_estimated
      ) ORDER BY a.started_at, a.node, a.number) AS rows
      FROM mate_workflow_attempts a
      LEFT JOIN LATERAL (
        SELECT data FROM jsonb_array_elements(v.definition->'nodes') AS n(data)
        WHERE data->>'id' = a.node LIMIT 1
      ) n ON true
      WHERE a.run_id = r.id
    ) attempts ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object(
        'node', a.node, 'event', a.event, 'at', a.at,
        'target', CASE WHEN a.event = 'advanced' THEN a.details->>'target' END,
        'status', CASE WHEN a.event IN ('started', 'advanced') THEN a.details->>'status' END
      ) ORDER BY a.sequence) AS rows
      FROM mate_workflow_audit a WHERE a.run_id = r.id
        AND a.event IN ('started', 'claimed', 'retry_scheduled', 'failed', 'access_revoked', 'human_signal', 'advanced')
    ) events ON true
    ORDER BY r.at DESC, r.id`;
  return rows.map((row) => ({
    ...row,
    startedAt: row.startedAt.toISOString(),
  }));
}

function elapsed(from: string, to: string | null) {
  if (to === null) return null;
  const ms = Date.parse(to) - Date.parse(from);
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}

function distribution(values: (number | null)[]) {
  const known = values
    .filter((v): v is number => v !== null)
    .sort((a, b) => a - b);
  return {
    samples: known.length,
    p90Ms: known[Math.ceil(known.length * 0.9) - 1] ?? null,
  };
}

function total(values: (number | null)[]) {
  const known = values.filter(
    (v): v is number => v !== null && Number.isFinite(v) && v >= 0,
  );
  return {
    samples: known.length,
    value: known.length ? known.reduce((a, b) => a + b, 0) : null,
  };
}

function usage(attempts: AnalyticsAttempt[]) {
  return {
    attempts: attempts.length,
    tokens: total(attempts.map((a) => a.totalTokens)),
    reported: total(
      attempts.filter((a) => a.costEstimated === false).map((a) => a.costUsd),
    ),
    equivalent: total(attempts.map((a) => a.apiEquivalentUsd)),
    estimated: total(
      attempts.filter((a) => a.costEstimated === true).map((a) => a.costUsd),
    ),
  };
}

function approvals(run: RunSample, now: string) {
  const waits = new Map<string, string>();
  const results: {
    node: string;
    enteredAt: string;
    signaledAt: string | null;
    waitMs: number | null;
  }[] = [];
  for (const event of run.events) {
    if (event.status === 'human') {
      const node = event.event === 'started' ? event.node : event.target;
      if (node) waits.set(node, event.at);
    }
    if (event.event === 'human_signal') {
      const enteredAt = waits.get(event.node);
      if (enteredAt) {
        results.push({
          node: event.node,
          enteredAt,
          signaledAt: event.at,
          waitMs: elapsed(enteredAt, event.at),
        });
        waits.delete(event.node);
      }
    }
  }
  if (run.status === 'human') {
    for (const [node, enteredAt] of waits)
      results.push({
        node,
        enteredAt,
        signaledAt: null,
        waitMs: elapsed(enteredAt, now),
      });
  }
  return results;
}

function summarize(runs: RunSample[]) {
  const completed = runs.filter((r) => r.status === 'completed').length;
  const failed = runs.filter((r) => r.status === 'failed').length;
  const attempts = runs.flatMap((r) => r.attempts);
  const cost = usage(attempts);
  return {
    runIds: runs.map((r) => r.id),
    runs: runs.length,
    completed,
    failed,
    terminalCompletionRate:
      completed + failed > 0 ? completed / (completed + failed) : null,
    open: runs.length - completed - failed,
    retries: attempts.filter((a) => a.number > 1).length,
    duration: distribution(
      runs.map((r) => {
        if (r.status !== 'completed' && r.status !== 'failed') return null;
        const end = [...r.events]
          .reverse()
          .find(
            (e) =>
              e.status === 'completed' ||
              e.event === 'failed' ||
              e.event === 'access_revoked',
          );
        return elapsed(r.startedAt, end?.at ?? null);
      }),
    ),
    ...cost,
    reportedPerCompletion:
      completed && cost.reported.value !== null
        ? cost.reported.value / completed
        : null,
    equivalentPerCompletion:
      completed && cost.equivalent.value !== null
        ? cost.equivalent.value / completed
        : null,
    estimatedPerCompletion:
      completed && cost.estimated.value !== null
        ? cost.estimated.value / completed
        : null,
  };
}

function groups<T>(rows: T[], key: (row: T) => string) {
  const by = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    const group = by.get(k);
    if (group) group.push(row);
    else by.set(k, [row]);
  }
  return [...by];
}

export function workflowReport(samples: RunSample[], from: string, to: string) {
  const runs = samples.slice(0, reportLimit);
  const waits = runs.flatMap((r) => approvals(r, to));
  const completedWaits = waits.filter((w) => w.signaledAt !== null);
  const attempts = runs.flatMap((r) =>
    r.attempts.map((a) => ({
      ...a,
      workflow: r.name,
      version: r.version,
      runId: r.id,
    })),
  );
  return {
    from,
    to,
    limit: reportLimit,
    truncated: samples.length > reportLimit,
    overview: summarize(runs),
    trends: groups(runs, (r) =>
      new Date(r.startedAt).toISOString().slice(0, 10),
    ).map(([day, rows]) => ({ day, ...summarize(rows) })),
    workflows: groups(runs, (r) => `${r.name} v${r.version}`).map(
      ([workflow, rows]) => ({ workflow, ...summarize(rows) }),
    ),
    steps: groups(attempts, (a) => `${a.workflow} v${a.version} / ${a.node}`)
      .map(([step, rows]) => ({
        step,
        runIds: [...new Set(rows.map((a) => a.runId))],
        kind: rows[0]!.kind,
        ...usage(rows),
        retries: rows.filter((a) => a.number > 1).length,
        failed: rows.filter(
          (a) => a.outcome !== null && a.outcome !== 'completed',
        ).length,
        latency: distribution(
          rows.map((a) => elapsed(a.startedAt, a.finishedAt)),
        ),
        retryDelay: total(rows.map((a) => a.retryDelayMs)),
      }))
      .sort((a, b) => (b.latency.p90Ms ?? -1) - (a.latency.p90Ms ?? -1)),
    attribution: groups(
      attempts.filter((a) => a.kind === 'agent'),
      (a) => JSON.stringify([a.workflow, a.version, a.handler, a.model]),
    ).map(([, rows]) => ({
      runIds: [...new Set(rows.map((a) => a.runId))],
      workflow: `${rows[0]!.workflow} v${rows[0]!.version}`,
      handler: rows[0]!.handler,
      model: rows[0]!.model,
      ...usage(rows),
    })),
    approvals: {
      runIds: runs
        .filter(
          (r) =>
            r.status === 'human' ||
            r.events.some((e) => e.event === 'human_signal'),
        )
        .map((r) => r.id),
      signals: runs.reduce(
        (n, r) => n + r.events.filter((e) => e.event === 'human_signal').length,
        0,
      ),
      pending: runs.filter((r) => r.status === 'human').length,
      resolved: distribution(completedWaits.map((w) => w.waitMs)),
      oldestPendingMs: waits
        .filter((w) => w.signaledAt === null)
        .reduce<number | null>(
          (max, w) => (w.waitMs === null ? max : Math.max(max ?? 0, w.waitMs)),
          null,
        ),
      rejections: null,
    },
    runs: runs.map(({ id, name, version, startedAt, status }) => ({
      id,
      name,
      version,
      startedAt,
      status,
    })),
  };
}

export async function readWorkflowAnalytics(
  sql: SQL,
  owner: string,
  days: number,
) {
  const now = Date.now();
  const from = new Date(now - days * dayMs).toISOString();
  const to = new Date(now).toISOString();
  return workflowReport(await samples(sql, owner, from, to), from, to);
}

export async function readWorkflowAnalyticsTrace(
  sql: SQL,
  owner: string,
  id: string,
) {
  const [run] = await samples(sql, owner, '', '', id);
  return run
    ? { ...run, waits: approvals(run, new Date().toISOString()) }
    : null;
}
