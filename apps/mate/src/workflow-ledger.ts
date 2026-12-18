import type { SQL } from 'bun';
import { z } from 'zod';
import { subscriptionEstimate } from './subscription-cost.ts';
import {
  type WorkflowAdapters,
  type WorkflowContracts,
  type WorkflowDefinition,
  type WorkflowExecutorNode,
  type WorkflowInvocation,
  type WorkflowJson,
  type WorkflowNode,
  type WorkflowResult,
  workflowDigest,
  workflowResultSchema,
  workflowSnapshot,
} from './workflow.ts';

export async function migrateWorkflowLedger(sql: SQL): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(114624417, 1)`;
    await tx`CREATE TABLE IF NOT EXISTS mate_workflow_versions (
      name text NOT NULL, version integer NOT NULL, digest text NOT NULL,
      definition jsonb NOT NULL, schemas jsonb NOT NULL, PRIMARY KEY (name, version)
    )`;
    await tx`CREATE TABLE IF NOT EXISTS mate_workflow_runs (
      id uuid PRIMARY KEY, owner text NOT NULL, request_key text NOT NULL,
      name text NOT NULL, version integer NOT NULL, request_digest text NOT NULL,
      node text NOT NULL, handoff jsonb NOT NULL, attempt integer NOT NULL DEFAULT 0,
      status text NOT NULL CHECK (status IN ('ready','running','timer','human','completed','failed')),
      due_at timestamptz,
      UNIQUE (owner, request_key),
      FOREIGN KEY (name, version) REFERENCES mate_workflow_versions(name, version)
    )`;
    await tx`CREATE INDEX IF NOT EXISTS mate_workflow_due ON mate_workflow_runs(owner, due_at, id)
      WHERE status IN ('ready','timer','running')`;
    await tx`CREATE TABLE IF NOT EXISTS mate_workflow_attempts (
      run_id uuid NOT NULL REFERENCES mate_workflow_runs(id), node text NOT NULL,
      number integer NOT NULL, started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      finished_at timestamptz, outcome text,
      PRIMARY KEY (run_id, node, number)
    )`;
    await tx`ALTER TABLE mate_workflow_attempts
      ADD COLUMN IF NOT EXISTS total_tokens double precision,
      ADD COLUMN IF NOT EXISTS cost_usd double precision,
      ADD COLUMN IF NOT EXISTS cost_estimated boolean,
      ADD COLUMN IF NOT EXISTS retry_delay_ms double precision,
      ADD COLUMN IF NOT EXISTS api_equivalent_usd double precision,
      ADD COLUMN IF NOT EXISTS model text`;
    await tx`CREATE TABLE IF NOT EXISTS mate_workflow_evidence (
      run_id uuid NOT NULL REFERENCES mate_workflow_runs(id), node text NOT NULL,
      key text NOT NULL, data jsonb NOT NULL, digest text NOT NULL,
      PRIMARY KEY (run_id, node, key)
    )`;
    await tx`CREATE TABLE IF NOT EXISTS mate_workflow_audit (
      sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      run_id uuid NOT NULL REFERENCES mate_workflow_runs(id), node text NOT NULL,
      event text NOT NULL, details jsonb NOT NULL, at timestamptz NOT NULL DEFAULT clock_timestamp()
    )`;
    await tx`CREATE INDEX IF NOT EXISTS mate_workflow_audit_run ON mate_workflow_audit(run_id, sequence)`;
    await tx`CREATE TABLE IF NOT EXISTS mate_workflow_handoffs (
      run_id uuid NOT NULL REFERENCES mate_workflow_runs(id), node text NOT NULL,
      phase text NOT NULL CHECK (phase IN ('input','output')), contract text NOT NULL,
      data jsonb NOT NULL, digest text NOT NULL, PRIMARY KEY (run_id, node, phase)
    )`;
    await tx`CREATE TABLE IF NOT EXISTS mate_workflow_signals (
      run_id uuid NOT NULL REFERENCES mate_workflow_runs(id), node text NOT NULL,
      request_key text NOT NULL, digest text NOT NULL,
      PRIMARY KEY (run_id, node)
    )`;
  });
}

export type WorkflowStatus =
  | 'ready'
  | 'running'
  | 'timer'
  | 'human'
  | 'completed'
  | 'failed';
export interface WorkflowRun {
  id: string;
  owner: string;
  name: string;
  version: number;
  node: string;
  handoff: WorkflowJson;
  attempt: number;
  status: WorkflowStatus;
  due_at: Date | null;
}
interface LockedRun extends WorkflowRun {
  definition: WorkflowDefinition;
  digest: string;
  due: boolean | null;
}
type Tx = SQL;
type Claim = { run: LockedRun; node: WorkflowExecutorNode; attempt: number };
type AttemptUsage = {
  apiEquivalentUsd: number | null;
  model: string | null;
  totalTokens: number | null;
  costUsd: number | null;
  costEstimated: boolean | null;
};

function recordAttemptUsage(
  prior: AttemptUsage | undefined,
  usage: Parameters<NonNullable<WorkflowInvocation['recordUsage']>>[0],
  model: string | undefined,
): AttemptUsage {
  const tokens =
    (prior ? (prior.totalTokens ?? Number.NaN) : 0) +
    (usage.totalTokens ?? Number.NaN);
  const equivalent = model ? subscriptionEstimate(model, usage) : undefined;
  const reportedCost =
    equivalent === undefined ? usage.cost?.total : Number.NaN;
  const cost =
    (prior ? (prior.costUsd ?? Number.NaN) : 0) + (reportedCost ?? Number.NaN);
  const billed = usage.cost?.totalFromProvider === true;
  const knownCost =
    Number.isFinite(cost) &&
    Number.isFinite(reportedCost) &&
    reportedCost >= 0 &&
    (reportedCost !== 0 || billed);
  return {
    apiEquivalentUsd:
      equivalent == null || prior?.apiEquivalentUsd === null
        ? null
        : (prior?.apiEquivalentUsd ?? 0) + equivalent,
    model: model && (!prior || model === prior.model) ? model : null,
    totalTokens:
      Number.isSafeInteger(tokens) &&
      Number.isSafeInteger(usage.totalTokens) &&
      usage.totalTokens >= 0
        ? tokens
        : null,
    costUsd: knownCost ? cost : null,
    costEstimated: knownCost ? Boolean(prior?.costEstimated || !billed) : null,
  };
}

const identity = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => !value.includes('\0'));

function arrival(node: WorkflowNode): [WorkflowStatus, number | null] {
  if (node.kind === 'human') return ['human', null];
  if (node.kind === 'timer') return ['timer', node.delayMs];
  return ['ready', 0];
}
function nodeById(def: WorkflowDefinition, id: string): WorkflowNode {
  const node = def.nodes.find((n) => n.id === id);
  if (!node) throw new Error('Workflow ledger has an invalid node cursor');
  return node;
}
async function audit(
  tx: Tx,
  run: WorkflowRun,
  event: string,
  details: WorkflowJson,
) {
  await tx`INSERT INTO mate_workflow_audit (run_id, node, event, details)
    VALUES (${run.id}, ${run.node}, ${event}, ${JSON.stringify(details)}::text::jsonb)`;
}

export class PostgresWorkflowEngine {
  constructor(
    private readonly sql: SQL,
    private readonly contracts: WorkflowContracts,
    private readonly adapters: WorkflowAdapters,
    private readonly authorized: (owner: string) => boolean = () => true,
  ) {}

  async publish(raw: unknown) {
    const snapshot = workflowSnapshot(raw, this.contracts);
    const { definition: def, schemas, digest } = snapshot;
    await this.sql.begin(async (tx) => {
      await tx`INSERT INTO mate_workflow_versions (name, version, definition, schemas, digest)
        VALUES (${def.name}, ${def.version}, ${JSON.stringify(def)}::text::jsonb, ${JSON.stringify(schemas)}::text::jsonb, ${digest})
        ON CONFLICT (name, version) DO NOTHING`;
      const [stored] =
        await tx`SELECT digest FROM mate_workflow_versions WHERE name = ${def.name} AND version = ${def.version}`;
      if (stored?.digest !== digest)
        throw new Error(
          'Workflow version already published with different content',
        );
    });
    return snapshot;
  }

  async version(name: string, version: number) {
    const [stored] = await this.sql<
      {
        definition: WorkflowDefinition;
        schemas: Record<string, WorkflowJson>;
        digest: string;
      }[]
    >`SELECT definition, schemas, digest FROM mate_workflow_versions WHERE name = ${name} AND version = ${version}`;
    return stored ?? null;
  }

  async start(
    args: {
      owner: string;
      requestKey: string;
      observation?: WorkflowJson;
      name: string;
      version: number;
      input: unknown;
    },
    transaction?: Tx,
  ): Promise<WorkflowRun> {
    const { owner, requestKey, name, version, input } = args;
    identity.parse(owner);
    identity.parse(requestKey);
    const insert = async (tx: Tx) => {
      const [stored] =
        await tx`SELECT definition, digest FROM mate_workflow_versions WHERE name = ${name} AND version = ${version}`;
      if (!stored) throw new Error('Workflow version not published');
      const def = this.#check(stored.definition, stored.digest);
      const node = nodeById(def, def.entry);
      const handoff = this.contracts.parse(node.input, input);
      const observation = args.observation;
      const digest = workflowDigest(
        observation === undefined
          ? { name, version, handoff }
          : { name, version, handoff, observation },
      );
      const [status, delay] = arrival(node);
      const id = crypto.randomUUID();
      const [inserted] = await tx<WorkflowRun[]>`INSERT INTO mate_workflow_runs
        (id, owner, request_key, name, version, request_digest, node, handoff, status, due_at)
        VALUES (${id}, ${owner}, ${requestKey}, ${name}, ${version}, ${digest}, ${node.id},
          ${JSON.stringify(handoff)}::text::jsonb, ${status}, clock_timestamp() + ${delay}::bigint * interval '1 millisecond')
        ON CONFLICT (owner, request_key) DO NOTHING RETURNING id, owner, name, version, node, handoff, attempt, status, due_at`;
      if (inserted) {
        await handoffRecord(tx, inserted, 'input', node.input, handoff);
        if (observation !== undefined) {
          await tx`INSERT INTO mate_workflow_evidence (run_id,node,key,data,digest)
            VALUES (${id},${node.id},'source-observation',${JSON.stringify(observation)}::text::jsonb,${workflowDigest(observation)})`;
        }
        await audit(tx, inserted, 'started', {
          requestDigest: digest,
          versionDigest: stored.digest,
          status,
        });
        return inserted;
      }
      const [existing] = await tx<
        (WorkflowRun & { request_digest: string })[]
      >`SELECT id, owner, name, version,
        node, handoff, attempt, status, due_at, request_digest FROM mate_workflow_runs
        WHERE owner = ${owner} AND request_key = ${requestKey}`;
      if (!existing || existing.request_digest !== digest)
        throw new Error('Workflow request key reused with different input');
      const { request_digest: _, ...run } = existing;
      return run;
    };
    return transaction ? insert(transaction) : this.sql.begin(insert);
  }

  async get(owner: string, runId: string): Promise<WorkflowRun | null> {
    const [run] = await this.sql<
      WorkflowRun[]
    >`SELECT id, owner, name, version, node, handoff, attempt, status, due_at
      FROM mate_workflow_runs WHERE owner = ${owner} AND id = ${runId}`;
    return run ?? null;
  }

  async due(owner: string, limit = 50): Promise<string[]> {
    const size = z.number().int().min(1).max(200).parse(limit);
    const rows = await this.sql<
      { id: string }[]
    >`SELECT id FROM mate_workflow_runs WHERE owner = ${owner}
      AND status IN ('ready','timer','running') AND due_at <= clock_timestamp() ORDER BY due_at, id LIMIT ${size}`;
    return rows.map((row) => row.id);
  }

  async history(owner: string, runId: string, after = '0', limit = 100) {
    const cursor = z
      .string()
      .regex(/^(0|[1-9][0-9]{0,18})$/)
      .parse(after);
    const size = z.number().int().min(1).max(200).parse(limit);
    return this.sql<
      {
        sequence: string;
        node: string;
        event: string;
        details: WorkflowJson;
        at: Date;
      }[]
    >`
      SELECT a.sequence::text, a.node, a.event, a.details, a.at FROM mate_workflow_audit a
      JOIN mate_workflow_runs r ON r.id = a.run_id WHERE r.owner = ${owner} AND r.id = ${runId}
      AND a.sequence > ${cursor}::bigint ORDER BY a.sequence LIMIT ${size}`;
  }

  async handoffs(owner: string, runId: string) {
    return this.sql<
      {
        node: string;
        phase: 'input' | 'output';
        contract: string;
        data: WorkflowJson;
        digest: string;
      }[]
    >`
      SELECT h.node, h.phase, h.contract, h.data, h.digest FROM mate_workflow_handoffs h
      JOIN mate_workflow_runs r ON r.id = h.run_id WHERE r.owner = ${owner} AND r.id = ${runId}
      ORDER BY h.node, h.phase`;
  }

  async evidence(owner: string, runId: string) {
    return this.sql<
      { node: string; key: string; data: WorkflowJson; digest: string }[]
    >`
      SELECT e.node, e.key, e.data, e.digest FROM mate_workflow_evidence e
      JOIN mate_workflow_runs r ON r.id = e.run_id WHERE r.owner = ${owner} AND r.id = ${runId}
      ORDER BY e.node, e.key`;
  }

  async attempts(owner: string, runId: string) {
    return this.sql<
      {
        node: string;
        number: number;
        started_at: Date;
        finished_at: Date | null;
        outcome: string | null;
        latencyMs: number | null;
        retryDelayMs: number | null;
        totalTokens: number | null;
        costUsd: number | null;
        costEstimated: boolean | null;
      }[]
    >`
      SELECT a.node, a.number, a.started_at, a.finished_at, a.outcome,
        CASE WHEN a.finished_at IS NOT NULL THEN
          greatest(0, extract(epoch FROM (a.finished_at - a.started_at)) * 1000)::double precision
        END AS "latencyMs",
        a.retry_delay_ms AS "retryDelayMs", a.total_tokens AS "totalTokens",
        a.cost_usd AS "costUsd", a.cost_estimated AS "costEstimated"
      FROM mate_workflow_attempts a
      JOIN mate_workflow_runs r ON r.id = a.run_id WHERE r.owner = ${owner} AND r.id = ${runId}
      ORDER BY a.started_at, a.node, a.number`;
  }

  async trace(owner: string, runId: string) {
    return this.sql<
      {
        sequence: string;
        node: string;
        event: string;
        at: Date;
        attempt: number | null;
      }[]
    >`
      SELECT a.sequence::text, a.node, a.event, a.at,
        nullif((a.details->>'attempt')::integer, 0) AS attempt
      FROM mate_workflow_audit a JOIN mate_workflow_runs r ON r.id = a.run_id
      WHERE r.owner = ${owner} AND r.id = ${runId}
        AND a.event IN ('started', 'claimed', 'retry_scheduled', 'failed', 'access_revoked', 'human_signal', 'advanced')
      ORDER BY a.sequence`;
  }

  async signal(args: {
    owner: string;
    runId: string;
    node: string;
    requestKey: string;
    actor: string;
    output: unknown;
  }): Promise<void> {
    const { owner, runId, node: nodeId, requestKey, actor } = args;
    identity.parse(actor);
    identity.parse(requestKey);
    await this.sql.begin(async (tx) => {
      const run = await this.#lock(tx, owner, runId);
      if (!run) throw new Error('Workflow run not found');
      if (!this.authorized(owner)) throw new Error('Workflow access revoked');
      const node = nodeById(this.#check(run.definition, run.digest), nodeId);
      if (node.kind !== 'human') throw new Error('Not a human node');
      const response = this.contracts.parse(
        node.signal ?? node.output,
        args.output,
      );
      const digest = workflowDigest({ actor, response });
      const [prior] =
        await tx`SELECT request_key, digest FROM mate_workflow_signals WHERE run_id = ${runId} AND node = ${nodeId}`;
      if (prior) {
        if (prior.request_key === requestKey && prior.digest === digest) return;
        throw new Error('Workflow human node already resolved');
      }
      if (run.status !== 'human' || run.node !== nodeId)
        throw new Error('Workflow is not waiting at that human node');
      await tx`INSERT INTO mate_workflow_signals (run_id, node, request_key, digest) VALUES (${runId}, ${nodeId}, ${requestKey}, ${digest})`;
      await audit(tx, run, 'human_signal', { actor, digest });
      await this.#advance(tx, run, node, {
        output: node.signal
          ? this.contracts.parse(node.output, run.handoff)
          : response,
        route: node.edges[0]!.route,
        evidence: [{ key: 'human-response', data: { actor, response } }],
      });
    });
  }

  async #block(tx: Tx, run: LockedRun, usage?: AttemptUsage) {
    if (run.status === 'running')
      await this.#finishAttempt(tx, run, 'access_revoked', usage);
    await tx`UPDATE mate_workflow_runs SET status='failed', due_at=NULL WHERE id=${run.id}`;
    await audit(tx, run, 'access_revoked', {});
  }

  async blockRevoked(owner: string, id: string) {
    if (this.authorized(owner)) return false;
    return this.sql.begin(async (tx) => {
      const run = await this.#lock(tx, owner, id);
      if (!run || this.authorized(owner)) return false;
      if (run.status !== 'completed' && run.status !== 'failed')
        await this.#block(tx, run);
      return true;
    });
  }

  async tick(owner: string, runId: string): Promise<WorkflowRun | null> {
    const claim = await this.sql.begin(async (tx): Promise<Claim | null> => {
      const run = await this.#lock(tx, owner, runId);
      if (!run?.due) return null;
      if (!this.authorized(owner)) {
        await this.#block(tx, run);
        return null;
      }
      const node = nodeById(this.#check(run.definition, run.digest), run.node);
      if (node.kind === 'timer' && run.status === 'timer') {
        await this.#advance(tx, run, node, {
          output: this.contracts.parse(node.output, run.handoff),
          route: node.edges[0]!.route,
        });
        return null;
      }
      if (node.kind !== 'task' && node.kind !== 'agent') return null;
      if (run.status === 'running') {
        await this.#failure(tx, run, node, 'lease_expired');
        return null;
      }
      if (run.status !== 'ready') return null;
      if (!this.#adapter(node))
        throw new Error(`Workflow adapter unavailable: ${node.handler}`);
      const attempt = run.attempt + 1;
      await tx`UPDATE mate_workflow_runs SET status = 'running', attempt = ${attempt},
        due_at = clock_timestamp() + ${node.leaseMs}::bigint * interval '1 millisecond' WHERE id = ${runId}`;
      await tx`INSERT INTO mate_workflow_attempts (run_id, node, number) VALUES (${runId}, ${node.id}, ${attempt})`;
      await audit(tx, run, 'claimed', { attempt });
      return { run, node, attempt };
    });
    if (claim) await this.#execute(claim);
    return this.get(owner, runId);
  }

  #adapter(node: WorkflowExecutorNode) {
    return node.kind === 'agent'
      ? this.adapters.agent
      : this.adapters.tasks.get(node.handler);
  }

  #check(def: WorkflowDefinition, digest: string) {
    const snapshot = workflowSnapshot(def, this.contracts);
    if (snapshot.digest !== digest)
      throw new Error('Workflow contracts differ from the published version');
    return snapshot.definition;
  }

  async #lock(tx: Tx, owner: string, id: string): Promise<LockedRun | null> {
    const [run] = await tx<LockedRun[]>`SELECT r.*, v.definition, v.digest
      FROM mate_workflow_runs r JOIN mate_workflow_versions v USING (name, version)
      WHERE r.owner = ${owner} AND r.id = ${id} FOR UPDATE OF r`;
    if (!run) return null;
    const [clock] = await tx<
      { due: boolean | null }[]
    >`SELECT due_at <= clock_timestamp() AS due FROM mate_workflow_runs WHERE id = ${id}`;
    return { ...run, due: clock!.due };
  }

  async #execute({ run, node, attempt }: Claim) {
    let result: WorkflowResult | undefined;
    let failure = 'adapter_failed';
    let usage: AttemptUsage | undefined;
    let collecting = true;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (!this.authorized(run.owner))
        throw new Error('Workflow access revoked');
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          failure = 'lease_expired';
          controller.abort();
          reject(new Error('Workflow adapter deadline'));
        }, node.leaseMs);
      });
      const raw = await Promise.race([
        deadline,
        this.#adapter(node)!({
          owner: run.owner,
          runId: run.id,
          node: node.id,
          handler: node.handler,
          attempt,
          idempotencyKey: `${run.id}:${node.id}`,
          input: this.contracts.parse(node.input, run.handoff),
          inputSchema: this.contracts.schema(node.input),
          outputSchema: this.contracts.schema(node.output),
          routes: node.edges.map((edge) => edge.route),
          signal: controller.signal,
          recordUsage: (reported, model) => {
            if (collecting && !controller.signal.aborted)
              usage = recordAttemptUsage(usage, reported, model);
          },
        }),
      ]);
      failure = 'invalid_result';
      const parsed = workflowResultSchema.parse(raw);
      if (!node.edges.some(({ route }) => route === parsed.route))
        throw new Error('Unknown route');
      if (
        new Set(parsed.evidence?.map(({ key }) => key)).size !==
        (parsed.evidence?.length ?? 0)
      )
        throw new Error('Duplicate evidence key');
      result = {
        ...parsed,
        output: this.contracts.parse(node.output, parsed.output),
      };
    } catch {
    } finally {
      collecting = false;
      clearTimeout(timer);
    }
    await this.sql.begin(async (tx) => {
      const current = await this.#lock(tx, run.owner, run.id);
      if (
        current?.status !== 'running' ||
        current.node !== node.id ||
        current.attempt !== attempt
      )
        return;
      if (!this.authorized(run.owner)) return this.#block(tx, current, usage);
      if (current.due || !result) {
        await this.#failure(
          tx,
          current,
          node,
          current.due ? 'lease_expired' : failure,
          usage,
        );
        return;
      }
      await this.#finishAttempt(tx, current, 'completed', usage);
      await this.#advance(tx, current, node, result);
    });
  }

  async #finishAttempt(
    tx: Tx,
    run: LockedRun,
    outcome: string,
    usage?: AttemptUsage,
    retryDelayMs: number | null = null,
  ) {
    await tx`UPDATE mate_workflow_attempts SET outcome = ${outcome}, finished_at = clock_timestamp(),
      total_tokens = ${usage?.totalTokens ?? null}, cost_usd = ${usage?.costUsd ?? null},
      api_equivalent_usd = ${usage?.apiEquivalentUsd ?? null},
      cost_estimated = ${usage?.costEstimated ?? null}, retry_delay_ms = ${retryDelayMs}, model = ${usage?.model ?? null}
      WHERE run_id = ${run.id} AND node = ${run.node} AND number = ${run.attempt}`;
  }

  async #failure(
    tx: Tx,
    run: LockedRun,
    node: WorkflowExecutorNode,
    reason: string,
    usage?: AttemptUsage,
  ) {
    const retry = run.attempt < node.attempts;
    await this.#finishAttempt(
      tx,
      run,
      reason,
      usage,
      retry ? node.retryMs : null,
    );
    await tx`UPDATE mate_workflow_runs SET status = ${retry ? 'ready' : 'failed'},
      due_at = clock_timestamp() + ${retry ? node.retryMs : null}::bigint * interval '1 millisecond' WHERE id = ${run.id}`;
    await audit(tx, run, retry ? 'retry_scheduled' : 'failed', {
      reason,
      attempt: run.attempt,
    });
  }

  async #advance(
    tx: Tx,
    run: LockedRun,
    node: WorkflowNode,
    result: WorkflowResult,
  ) {
    const target = node.edges.find(({ route }) => route === result.route)!.to;
    const [status, delay] =
      target === null
        ? ['completed', null]
        : arrival(nodeById(run.definition, target));
    const digests: Record<string, string> = {};
    for (const { key, data } of result.evidence ?? []) {
      const digest = workflowDigest(data);
      await tx`INSERT INTO mate_workflow_evidence (run_id, node, key, data, digest)
        VALUES (${run.id}, ${node.id}, ${key}, ${JSON.stringify(data)}::text::jsonb, ${digest})`;
      digests[key] = digest;
    }
    const outputDigest = await handoffRecord(
      tx,
      run,
      'output',
      node.output,
      result.output,
    );
    await tx`UPDATE mate_workflow_runs SET node = ${target ?? node.id}, handoff = ${JSON.stringify(result.output)}::text::jsonb,
      status = ${status}, due_at = clock_timestamp() + ${delay}::bigint * interval '1 millisecond', attempt = 0 WHERE id = ${run.id}`;
    await audit(tx, run, 'advanced', {
      route: result.route,
      target,
      status,
      attempt: run.attempt,
      outputDigest,
      evidence: digests,
    });
  }
}

async function handoffRecord(
  tx: Tx,
  run: WorkflowRun,
  phase: 'input' | 'output',
  contract: string,
  data: WorkflowJson,
) {
  const digest = workflowDigest(data);
  await tx`INSERT INTO mate_workflow_handoffs (run_id, node, phase, contract, data, digest)
    VALUES (${run.id}, ${run.node}, ${phase}, ${contract}, ${JSON.stringify(data)}::text::jsonb, ${digest})`;
  return digest;
}
