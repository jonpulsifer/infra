import type { SQL } from 'bun';
import type { z } from 'zod';
import type { Clock } from './clock.ts';
import {
  type DeliveryScope,
  deliveryFollow,
  deliveryScope,
} from './delivery.ts';
import {
  checkDelivery,
  type Decision,
  type DeliveryView,
  followSteps,
  nextStep,
  type Step,
} from './delivery-check.ts';
import type { DeliverySource } from './delivery-store.ts';
import { contributes, type PersonalGithubView } from './personal-github.ts';
import { workflowDigest } from './workflow.ts';

type Summary = {
  control: string;
  step: Step;
  responsible: string;
  due_at: string | null;
  version: number;
  build: string | null;
};
type Claim = Summary &
  Omit<DeliveryScope, 'issue'> & {
    issue: string;
    id: string;
    thread: string;
    profile: string;
    lease: string;
    attempts: number;
    failures: number;
    grant_revision: string;
  };
type Access = (
  owner: string,
  profile: string,
) => PersonalGithubView | undefined;
function summary(row: Summary) {
  return {
    control: row.control,
    version: row.version,
    step: row.step,
    reason: followSteps[row.step],
    responsible: row.responsible,
    build: row.build,
    nextAt:
      row.due_at === null ? null : new Date(Number(row.due_at)).toISOString(),
  };
}
export async function lockDelivery(
  sql: SQL,
  { owner, checkout, repository, issue }: DeliveryScope,
) {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify([owner, checkout, repository, issue])}, 0))`;
}

async function privateThread(
  sql: SQL,
  thread: string,
  owner: string,
  profile: string,
) {
  const [row] =
    await sql`SELECT 1 FROM mate_threads t WHERE t.key=${thread} AND t.surface='web'
    AND t.person=${owner} AND t.profile=${profile} AND t.visibility='private' AND NOT t.archived
    AND t.space_id IS NULL AND t.automation_id IS NULL AND t.automation_origin IS NULL AND t.turn_coordinator_id IS NULL
    FOR UPDATE`;
  if (!row) return false;
  const [member] =
    await sql`SELECT 1 FROM mate_thread_members WHERE thread_key=${thread} AND person_id<>${owner} LIMIT 1`;
  return !member;
}

export class DeliveryFollows {
  private busy = false;
  constructor(
    private readonly sql: SQL,
    private readonly source: DeliverySource,
    private readonly read: (
      scope: DeliveryScope,
    ) => Promise<DeliveryView | null>,
    private readonly clock: Clock,
  ) {}

  async get({ owner, checkout, repository, issue }: DeliveryScope) {
    const [row] = await this.sql<
      Summary[]
    >`SELECT control,version,step,responsible,due_at,build FROM mate_delivery_follows
      WHERE owner=${owner} AND checkout=${checkout} AND repository=${repository} AND issue=${issue}`;
    return row ? summary(row) : null;
  }

  async list(owner: string, github: PersonalGithubView, after = 0) {
    const repos = github.repos.map((r) => r.repo);
    if (!repos.includes(github.checkout)) throw Error('Checkout unavailable');
    const rows = await this.sql<
      (Summary & { repository: string; issue: string; id: string })[]
    >`SELECT id,repository,issue,control,version,step,responsible,due_at,build FROM mate_delivery_follows
      WHERE owner=${owner} AND checkout=${github.checkout} AND repository IN ${this.sql(repos)} AND id>${after}
      AND step NOT IN ('verified','cancelled','replaced') ORDER BY id LIMIT 21`;
    return {
      items: rows.slice(0, 20).map((row) => ({
        repository: row.repository,
        issue: Number(row.issue),
        ...summary(row),
      })),
      ...(rows.length > 20 ? { after: Number(rows[19]!.id) } : {}),
    };
  }

  async set(
    scope: DeliveryScope,
    input: z.infer<typeof deliveryFollow>,
    thread: string,
    profile: string,
    grant: number,
    authorized: (tx?: SQL) => Promise<boolean>,
  ) {
    const { owner, checkout, repository, issue } = scope;
    const { action, expectedVersion, expectedControl, build } =
      deliveryFollow.parse(input);
    if (
      input.issue !== issue ||
      input.repository !== repository ||
      !(await authorized())
    )
      throw Error('Follow-up denied');
    return this.sql.begin(async (tx) => {
      await lockDelivery(tx, scope);
      const [last] =
        await tx`SELECT version FROM mate_delivery_events WHERE owner=${owner} AND checkout=${checkout} AND repository=${repository} AND issue=${issue} ORDER BY version DESC LIMIT 1`;
      const [old] =
        await tx`SELECT control FROM mate_delivery_follows WHERE owner=${owner} AND checkout=${checkout} AND repository=${repository} AND issue=${issue}`;
      if (
        last?.version !== expectedVersion ||
        (old?.control ?? null) !== expectedControl ||
        (!old && action === 'cancel')
      )
        throw Error('Reload the delivery');
      if (action === 'follow') {
        const [plan] =
          await tx`SELECT writer FROM mate_delivery_events WHERE owner=${owner} AND checkout=${checkout} AND repository=${repository} AND issue=${issue} AND event->>'kind'='revision' ORDER BY version DESC LIMIT 1`;
        if (plan?.writer !== workflowDigest({ thread, owner }))
          throw Error('Follow from the planning thread');
      }
      if (!(await privateThread(tx, thread, owner, profile)))
        throw Error('Follow-up denied');
      const step = action === 'follow' ? 'queued' : 'cancelled';
      const [row] = await tx<
        Summary[]
      >`INSERT INTO mate_delivery_follows(owner,checkout,repository,issue,thread,profile,grant_revision,control,version,step,responsible,due_at,build)
        VALUES (${owner},${checkout},${repository},${issue},${thread},${profile},${grant},${crypto.randomUUID()},${expectedVersion},${step},'owner',${action === 'follow' ? this.clock.now() : null},${build ?? null})
        ON CONFLICT(owner,checkout,repository,issue) DO UPDATE SET thread=excluded.thread,profile=excluded.profile,grant_revision=excluded.grant_revision,control=excluded.control,version=excluded.version,step=excluded.step,responsible=excluded.responsible,due_at=excluded.due_at,build=excluded.build,attempts=0,failures=0,lease=NULL RETURNING *`;
      if (!(await authorized(tx))) throw Error('Access revoked');
      return summary(row!);
    });
  }

  async notice(
    thread: string,
    owner: string,
    profile: string,
    github: PersonalGithubView,
  ) {
    if (!contributes(github.repos, github.checkout)) return null;
    const rows = await this.sql<
      { step: Step }[]
    >`SELECT f.step FROM mate_delivery_follows f
      JOIN mate_threads t ON t.key=f.thread
      WHERE f.thread=${thread} AND f.owner=${owner} AND f.profile=${profile}
      AND f.checkout=${github.checkout} AND f.grant_revision=${github.revision}
      AND f.repository IN ${this.sql(github.repos.map((r) => r.repo))}
      AND t.person=f.owner AND t.profile=f.profile AND t.surface='web' AND NOT t.archived
      AND t.visibility='private' AND t.space_id IS NULL AND t.automation_id IS NULL AND t.automation_origin IS NULL
      AND t.turn_coordinator_id IS NULL AND NOT EXISTS (SELECT 1 FROM mate_thread_members WHERE thread_key=t.key AND person_id<>t.person)
      AND f.step NOT IN ('queued','checks','build','rollout','retry','cancelled','replaced','suspended')
      ORDER BY f.id DESC LIMIT 2`;
    if (!rows.length) return null;
    const reason =
      rows.length > 1 ? 'Review delivery updates' : followSteps[rows[0]!.step];
    return `${reason}. See Inspector → Delivery.`;
  }

  async poll(access: Access) {
    if (this.busy) return;
    this.busy = true;
    try {
      for (let n = 0; n < 8; n++) {
        const now = this.clock.now();
        const [job] = await this.sql<
          Claim[]
        >`UPDATE mate_delivery_follows SET lease=${crypto.randomUUID()},due_at=${now + 120_000}
          WHERE id=(SELECT id FROM mate_delivery_follows WHERE due_at<=${now} ORDER BY due_at,id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`;
        if (!job) break;
        await this.process(job, access);
      }
    } finally {
      this.busy = false;
    }
  }

  private async process(job: Claim, access: Access) {
    const { owner, thread, profile, id, lease, checkout, repository } = job;
    const scope = { owner, checkout, repository, issue: Number(job.issue) };
    const granted = () => {
      const github = access(owner, profile);
      return (
        github?.checkout === checkout &&
        github.revision === Number(job.grant_revision) &&
        contributes(github.repos, checkout) &&
        !!deliveryScope(owner, github, scope)
      );
    };
    const current = async () =>
      granted() &&
      (await this.sql.begin((tx) =>
        privateThread(tx, thread, owner, profile),
      )) &&
      (
        await this
          .sql`SELECT 1 FROM mate_delivery_follows WHERE id=${id} AND lease=${lease}`
      ).length > 0 &&
      granted();
    let decision: Decision = { step: 'suspended', responsible: 'owner' };
    if (await current()) {
      const view = await this.read(scope);
      if (view?.version === job.version && (await current())) {
        try {
          decision = await checkDelivery(view, this.source, current, job.build);
        } catch {
          decision = { step: 'retry', responsible: 'owner' };
        }
      }
    }
    await this.sql.begin(async (tx) => {
      await lockDelivery(tx, scope);
      if (!(await privateThread(tx, thread, owner, profile)) || !granted())
        decision = { step: 'suspended', responsible: 'owner' };
      const { step, responsible, due } = nextStep(
        decision,
        job.attempts,
        job.failures,
        this.clock.now(),
      );
      await tx`UPDATE mate_delivery_follows SET step=${step}, responsible=${responsible}, due_at=${due},lease=NULL,attempts=attempts+1,
        failures=${step === 'retry' ? job.failures + 1 : 0} WHERE id=${id} AND lease=${lease}`;
      if (step !== 'suspended' && !granted()) throw Error('Access changed');
    });
  }
}
