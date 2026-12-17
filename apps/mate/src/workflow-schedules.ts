import type { SQL } from 'bun';
import { z } from 'zod';
import {
  dependencyPackage,
  exactRelease,
} from './automation-console-source.ts';
import { GithubAppError } from './github-app.ts';
import type { WorkflowJson } from './workflow.ts';
import { GENERIC_RUN_PREFIX } from './workflow-dispatch.ts';

const utcTime = z.string().regex(/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/);
const target = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('workflow'),
    name: z.string().regex(/^[a-z][a-z0-9_-]{0,79}$/),
    version: z.number().int().min(1).max(2_147_483_647),
    input: z.json(),
  }),
  z.strictObject({
    kind: z.literal('dependency'),
    repository: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9][a-z0-9_.-]{0,99}$/),
    package: dependencyPackage,
    to: exactRelease,
  }),
]);
export const scheduleSpec = z.strictObject({ time: utcTime, target });
export const scheduleUpdate = z.union([
  scheduleSpec,
  z.strictObject({ paused: z.boolean() }),
]);
export type ScheduleSpec = z.infer<typeof scheduleSpec>;
export type ScheduleUpdate = z.infer<typeof scheduleUpdate>;
export type SchedulePin = {
  digest: string;
  input: WorkflowJson;
  commit?: string;
  observation?: WorkflowJson;
};

export const scheduleRevocation = {
  owner: 'The schedule owner no longer has permission to run schedules.',
  source: 'The pinned dependency source is no longer configured.',
  access: 'The GitHub source is missing or inaccessible.',
  candidate: 'The dependency no longer qualifies for a report.',
  workflow: 'The pinned workflow version is no longer runnable.',
} as const;

type Revocation = {
  revoke: (typeof scheduleRevocation)[keyof typeof scheduleRevocation];
};

type Schedule = ScheduleSpec & {
  id: string;
  owner: string;
  pin: SchedulePin;
  state: 'active' | 'paused' | 'revoked';
  expires_at: Date | null;
  next_at: Date;
  last_at: Date | null;
  last_run: string | null;
  last_failure: string | null;
};

const day = 86_400_000;
const prefix = 'schedule:';
export function scheduleKeys(id: string, slot: Date, generic: boolean) {
  return `${generic ? GENERIC_RUN_PREFIX : ''}${prefix}${id}:${slot.toISOString()}`;
}
export function dailySlots(now: Date, time: string) {
  const midnight = Date.parse(`${now.toISOString().slice(0, 10)}T${time}:00Z`);
  const latest = midnight > now.getTime() ? midnight - day : midnight;
  return { latest: new Date(latest), next: new Date(latest + day) };
}

export async function migrateWorkflowSchedules(sql: SQL) {
  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(114624417, 15)`;
    await tx`CREATE TABLE IF NOT EXISTS mate_workflow_schedules (
      id uuid PRIMARY KEY, owner text NOT NULL, time text NOT NULL,
      target jsonb NOT NULL, pin jsonb NOT NULL,
      state text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'paused', 'revoked')),
      next_at timestamptz NOT NULL, retry_at timestamptz, claim uuid, last_at timestamptz,
      last_run uuid REFERENCES mate_workflow_runs(id)
    )`;
    await tx`ALTER TABLE mate_workflow_schedules ADD COLUMN IF NOT EXISTS expires_at timestamptz`;
    await tx`ALTER TABLE mate_workflow_schedules ADD COLUMN IF NOT EXISTS last_failure text`;
    await tx`CREATE TABLE IF NOT EXISTS mate_workflow_trials (id text PRIMARY KEY, started timestamptz NOT NULL DEFAULT clock_timestamp())`;
    await tx`CREATE INDEX IF NOT EXISTS mate_workflow_schedule_due ON mate_workflow_schedules(next_at, id) WHERE state = 'active'`;
    await tx`CREATE INDEX IF NOT EXISTS mate_workflow_schedule_owner ON mate_workflow_schedules(owner, id)`;
  });
}

function view({
  id,
  time,
  target,
  state,
  next_at,
  expires_at,
  last_at,
  last_run,
  last_failure,
  pin,
}: Schedule) {
  return {
    id,
    time,
    target,
    state: expires_at && expires_at.getTime() <= Date.now() ? 'expired' : state,
    expiresAt: expires_at,
    nextAt:
      state === 'active' &&
      (!expires_at ||
        (expires_at > next_at && expires_at.getTime() > Date.now()))
        ? next_at
        : null,
    lastAt: last_at,
    lastRun: last_run,
    lastFailure: last_failure,
    digest: pin.digest,
    commit: pin.commit ?? null,
  };
}

export class WorkflowSchedules {
  constructor(private readonly sql: SQL) {}

  async list(owner: string) {
    const rows = await this.sql<
      Schedule[]
    >`SELECT * FROM mate_workflow_schedules WHERE owner = ${owner} ORDER BY id`;
    return rows.map(view);
  }

  async create(
    owner: string,
    spec: ScheduleSpec,
    pin: SchedulePin,
    authorize: () => void,
  ) {
    return this.sql.begin(async (tx) => {
      const [{ now }] = await tx`SELECT clock_timestamp() AS now`;
      authorize();
      const [row] = await tx<
        Schedule[]
      >`INSERT INTO mate_workflow_schedules (id, owner, time, target, pin, next_at)
        VALUES (${crypto.randomUUID()}, ${owner}, ${spec.time}, ${JSON.stringify(spec.target)}::text::jsonb,
          ${JSON.stringify(pin)}::text::jsonb, ${dailySlots(now, spec.time).next}) RETURNING *`;
      return view(row!);
    });
  }

  async isEditable(owner: string, id: string) {
    const [row] = await this
      .sql`SELECT id FROM mate_workflow_schedules WHERE owner = ${owner} AND id = ${id} AND state <> 'revoked' AND (expires_at IS NULL OR expires_at > clock_timestamp())`;
    return Boolean(row);
  }

  async update(
    owner: string,
    id: string,
    change: ScheduleUpdate,
    pin: SchedulePin | undefined,
    authorize: () => void,
  ) {
    return this.sql.begin(async (tx) => {
      const [current] = await tx<
        Schedule[]
      >`SELECT * FROM mate_workflow_schedules
        WHERE owner = ${owner} AND id = ${id} AND state <> 'revoked' AND (expires_at IS NULL OR expires_at > clock_timestamp()) FOR UPDATE`;
      if (!current) return null;
      const [{ now }] = await tx`SELECT clock_timestamp() AS now`;
      authorize();
      if ('paused' in change && (current.state === 'paused') === change.paused)
        return view(current);
      const time = 'time' in change ? change.time : current.time;
      const state =
        'paused' in change
          ? change.paused
            ? 'paused'
            : 'active'
          : current.state;
      const [row] = await tx<Schedule[]>`UPDATE mate_workflow_schedules SET
        time = ${time}, state = ${state}, next_at = ${dailySlots(now, time).next}, retry_at = NULL, claim = NULL,
        target = ${JSON.stringify('target' in change ? change.target : current.target)}::text::jsonb,
        pin = ${JSON.stringify(pin ?? current.pin)}::text::jsonb WHERE id = ${id} RETURNING *`;
      return view(row!);
    });
  }

  async delete(owner: string, id: string, authorize: () => void) {
    return this.sql.begin(async (tx) => {
      const [row] =
        await tx`SELECT id FROM mate_workflow_schedules WHERE owner = ${owner} AND id = ${id} FOR UPDATE`;
      if (!row) return false;
      authorize();
      await tx`DELETE FROM mate_workflow_schedules WHERE id = ${id}`;
      return true;
    });
  }

  async revoke(canRun: (owner: string) => boolean) {
    const owners = await this.sql<
      { owner: string }[]
    >`SELECT DISTINCT owner FROM mate_workflow_schedules WHERE state <> 'revoked'`;
    for (const { owner } of owners) {
      if (canRun(owner)) continue;
      await this.sql.begin(async (tx) => {
        const rows = await tx<
          { id: string }[]
        >`SELECT id FROM mate_workflow_schedules
          WHERE owner = ${owner} AND state <> 'revoked' FOR UPDATE SKIP LOCKED`;
        if (rows.length && !canRun(owner)) {
          await tx`UPDATE mate_workflow_schedules SET state = 'revoked', claim = NULL, retry_at = NULL,
            last_failure = ${scheduleRevocation.owner} WHERE id IN ${tx(rows.map(({ id }) => id))}`;
        }
      });
    }
  }

  async work(
    prepare: (schedule: Schedule) => Promise<SchedulePin | Revocation>,
    dispatch: (
      tx: SQL,
      schedule: Schedule,
      pin: SchedulePin,
      key: string,
    ) => Promise<string | Revocation>,
  ) {
    const claim = crypto.randomUUID();
    const [row] = await this.sql<Schedule[]>`
      WITH due AS (
        SELECT id FROM mate_workflow_schedules WHERE state = 'active'
          AND (expires_at IS NULL OR expires_at > statement_timestamp())
          AND next_at <= statement_timestamp()
          AND (retry_at IS NULL OR retry_at <= statement_timestamp())
        ORDER BY next_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      UPDATE mate_workflow_schedules s SET claim = ${claim},
        retry_at = clock_timestamp() + interval '2 minutes'
      FROM due WHERE s.id = due.id RETURNING s.*`;
    if (!row) return;
    let phase: 'prepare' | 'dispatch' = 'prepare';
    try {
      const pin = await prepare(row);
      phase = 'dispatch';
      return await this.sql.begin(async (tx) => {
        const [locked] = await tx<
          { now: Date }[]
        >`SELECT clock_timestamp() AS now
          FROM mate_workflow_schedules WHERE id = ${row.id} AND claim = ${claim}
            AND state = 'active' AND (expires_at IS NULL OR expires_at > clock_timestamp()) FOR UPDATE`;
        if (!locked) return;
        const { latest, next } = dailySlots(locked.now, row.time);
        const run =
          'revoke' in pin
            ? pin
            : await dispatch(
                tx,
                row,
                pin,
                scheduleKeys(row.id, latest, row.target.kind === 'workflow'),
              );
        if (typeof run !== 'string') {
          await tx`UPDATE mate_workflow_schedules SET state = 'revoked', claim = NULL, retry_at = NULL,
            last_failure = ${run.revoke} WHERE id = ${row.id}`;
        } else if (!('revoke' in pin)) {
          await tx`UPDATE mate_workflow_schedules SET next_at = ${next}, retry_at = NULL, claim = NULL,
            last_at = ${latest}, last_run = ${run}, last_failure = NULL, pin = ${JSON.stringify(pin)}::text::jsonb WHERE id = ${row.id}`;
        }
        return true;
      });
    } catch (error) {
      const github = error instanceof GithubAppError ? error : null;
      const reason =
        github?.kind === 'rate-limit'
          ? 'GitHub rate limit reached.'
          : github?.status === 403
            ? 'GitHub refused the request without confirming access loss.'
            : github
              ? 'The GitHub source request failed.'
              : phase === 'prepare'
                ? 'Schedule preparation failed.'
                : 'Schedule dispatch failed.';
      const retrySeconds = Math.max(60, github?.retryAfterSeconds ?? 0);
      const [updated] = await this
        .sql`UPDATE mate_workflow_schedules SET claim = NULL,
        retry_at = clock_timestamp() + ${retrySeconds}::double precision * interval '1 second',
        last_failure = ${reason} WHERE id = ${row.id} AND claim = ${claim}
          AND state = 'active' AND (expires_at IS NULL OR expires_at > clock_timestamp())
        RETURNING id`;
      if (updated)
        return {
          scheduleId: row.id,
          kind: row.target.kind,
          phase,
          reason,
          retrySeconds,
        };
    }
  }
}
