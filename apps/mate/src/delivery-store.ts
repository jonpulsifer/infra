import { isDeepStrictEqual } from 'node:util';
import type { SQL } from 'bun';
import { z } from 'zod';
import { type Clock, systemClock } from './clock.ts';
import {
  Delivery,
  type DeliveryScope,
  type DeliveryUpdate,
  deliveryUpdate,
  type Receipt,
} from './delivery.ts';
import { matchesPull, workflowRun } from './delivery-check.ts';
import { DeliveryFollows, lockDelivery } from './delivery-follow.ts';
import type { GithubApp } from './github-app.ts';
import { workflowDigest } from './workflow.ts';

export type DeliverySource = Pick<GithubApp, 'withRepositorySession'>;
const mergedPull = z.object({
  merged: z.literal(true),
  head: z.object({ sha: z.string() }),
  merge_commit_sha: z.string(),
});
const comparison = z.object({
  status: z.string(),
  merge_base_commit: z.object({ sha: z.string() }),
});

async function verifyRelease(
  source: DeliverySource,
  checkout: string,
  change: Delivery,
  { event, revision }: DeliveryUpdate,
) {
  if (event.kind === 'ci') {
    const run = await source.withRepositorySession(
      checkout,
      { actions: 'read' },
      async (api) =>
        workflowRun.parse(await api.request(`/actions/runs/${event.run}`)),
    );
    if (
      run.id !== event.run ||
      !change.pull ||
      run.run_number !== event.runNumber ||
      run.run_attempt !== event.attempt ||
      (event.result === 'pass' &&
        (run.status !== 'completed' || run.conclusion !== 'success')) ||
      run.head_sha !== revision ||
      run.path !== `.github/workflows/${event.check}` ||
      !(await matchesPull(run, change.pull, (path) =>
        source.withRepositorySession(
          checkout,
          { pull_requests: 'read' },
          (api) => api.request(path),
        ),
      ))
    )
      throw Error('Run does not match check and revision');
  }
  if (event.kind === 'merge' && change.pull) {
    const pull = await source.withRepositorySession(
      checkout,
      { pull_requests: 'read' },
      async (api) =>
        mergedPull.parse(await api.request(`/pulls/${change.pull}`)),
    );
    if (pull.head.sha !== revision || pull.merge_commit_sha !== event.commit)
      throw Error('Merge does not match the reviewed change');
  }
  if (
    event.kind !== 'rollout' ||
    !change.merged ||
    change.merged === event.deployed
  )
    return false;
  try {
    const diff = await source.withRepositorySession(
      checkout,
      { contents: 'read' },
      async (api) =>
        comparison.parse(
          await api.request(
            `/compare/${change.merged}...${event.deployed}?per_page=1`,
          ),
        ),
    );
    return (
      diff.status === 'ahead' && diff.merge_base_commit.sha === change.merged
    );
  } catch {
    return null;
  }
}

export class DeliveryRecords {
  readonly follows: DeliveryFollows;
  constructor(
    private readonly sql: SQL,
    private readonly source: DeliverySource,
    private readonly clock: Clock = systemClock,
  ) {
    this.follows = new DeliveryFollows(
      sql,
      source,
      (scope) => this.lookup(scope),
      clock,
    );
  }
  private async rows({ owner, checkout, repository, issue }: DeliveryScope) {
    return this.sql<(Receipt & { requestKey: string })[]>`
   SELECT version, writer, request_key::text AS "requestKey", observed AS at, revision, event, workflow, successor
   FROM mate_delivery_events WHERE owner=${owner} AND checkout=${checkout} AND repository=${repository} AND issue=${issue}
   ORDER BY version`;
  }
  async lookup(scope: DeliveryScope, before?: number) {
    return new Delivery(await this.rows(scope)).view(scope.checkout, before);
  }
  async inspect(scope: DeliveryScope, before?: number) {
    const record = await this.lookup(scope, before);
    return record && { ...record, follow: await this.follows.get(scope) };
  }
  private async checkWorkflow(owner: string, link: DeliveryUpdate['workflow']) {
    if (!link) return;
    const { run, evidence } = link;
    const rows = evidence
      ? await this
          .sql`SELECT 1 FROM mate_workflow_runs r JOIN mate_workflow_evidence e ON e.run_id=r.id
    WHERE r.owner=${owner} AND r.id=${run} AND e.node=${evidence.node} AND e.key=${evidence.key} AND e.digest=${evidence.digest}`
      : await this
          .sql`SELECT 1 FROM mate_workflow_runs WHERE owner=${owner} AND id=${run}`;
    if (!rows.length) throw Error('Workflow evidence unavailable');
  }
  async record(
    scope: DeliveryScope,
    thread: string,
    input: DeliveryUpdate,
    authorized: (tx?: SQL) => boolean | Promise<boolean>,
  ): Promise<ReturnType<Delivery['view']>> {
    const update = deliveryUpdate.parse(input);
    const { issue, repository, checkout, owner } = scope;
    const { at, event, revision, workflow, requestKey, expectedVersion } =
      update;
    if (
      !thread ||
      issue !== update.issue ||
      repository !== update.repository ||
      Date.parse(at) > Date.now() ||
      !(await authorized())
    )
      throw Error('Invalid delivery evidence');
    const writer = workflowDigest({ thread, owner });
    const rows = await this.rows(scope);
    const change = new Delivery(rows);
    const version = expectedVersion + 1;
    const replay = rows.find((r) => r.requestKey === requestKey);
    if (replay) {
      if (
        replay.writer !== writer ||
        replay.version !== version ||
        replay.revision !== revision ||
        replay.at !== at ||
        !isDeepStrictEqual(replay.event, event) ||
        !isDeepStrictEqual(replay.workflow ?? null, workflow ?? null)
      )
        throw Error('Conflicting replay');
      return change.view(checkout);
    }
    if (
      change.version !== expectedVersion ||
      (event.kind !== 'revision' && revision !== change.revision)
    )
      throw Error('Reload the change');
    await this.checkWorkflow(owner, workflow);
    const successor = await verifyRelease(
      this.source,
      checkout,
      change,
      update,
    );
    change.apply({ version, at, event, revision, workflow, writer, successor });
    if (!(await authorized())) throw Error('Access revoked');
    const inserted = await this.sql.begin(async (tx) => {
      await lockDelivery(tx, scope);
      const rows = await tx`INSERT INTO mate_delivery_events
    (owner,checkout,repository,issue,version,request_key,writer,observed,revision,event,workflow,successor)
    VALUES (${owner},${checkout},${repository},${issue},${version},${requestKey},${writer},${at},${revision},
      ${JSON.stringify(event)}::text::jsonb,${JSON.stringify(workflow) ?? null}::text::jsonb,${successor})
    ON CONFLICT DO NOTHING RETURNING version`;
      if (rows.length) {
        const replaced = event.kind === 'revision';
        await tx`UPDATE mate_delivery_follows SET version=${version}, step=${replaced ? 'replaced' : 'queued'},due_at=${replaced ? null : this.clock.now()},lease=NULL,attempts=0,failures=0
          WHERE owner=${owner} AND checkout=${checkout} AND repository=${repository} AND issue=${issue} AND step NOT IN ('cancelled','replaced','suspended')`;
      }
      if (!(await authorized(tx))) throw Error('Access revoked');
      return rows;
    });
    if (!inserted.length) return this.record(scope, thread, update, authorized);
    return change.view(checkout);
  }
}
