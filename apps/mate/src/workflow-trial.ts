import type { SQL } from 'bun';
import { z } from 'zod';
import {
  dependencyPackage,
  exactRelease,
} from './automation-console-source.ts';
import { dailySlots, scheduleSpec } from './workflow-schedules.ts';

const trial = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  repository: z.string(),
  candidates: z
    .array(z.strictObject({ package: dependencyPackage, to: exactRelease }))
    .min(1)
    .max(10),
});

export function dependencyTrial(
  raw: string | undefined,
  owner: string | undefined,
  repository: string | undefined,
) {
  if (!raw || !owner || !repository) return;
  const config = trial.parse(JSON.parse(raw));
  if (config.repository !== repository)
    throw new Error('Dependency trial repository mismatch');
  return { owner, ...config };
}
export type DependencyTrial = NonNullable<ReturnType<typeof dependencyTrial>>;

export async function seedDependencyTrial(
  sql: SQL,
  config: DependencyTrial,
  digest: string,
  canRun: (owner: string) => boolean,
) {
  const { id, owner, repository, candidates } = config;
  if (!canRun(owner)) return false;
  return sql.begin(async (tx) => {
    const [slot] = await tx<
      { started: Date }[]
    >`INSERT INTO mate_workflow_trials (id) VALUES (${id}) ON CONFLICT DO NOTHING RETURNING started`;
    if (!slot) return false;
    const time = slot.started.toISOString().slice(11, 16);
    const first = dailySlots(slot.started, time).latest;
    const expires = new Date(first.getTime() + 7 * 86400000);
    for (const candidate of candidates) {
      const { target } = scheduleSpec.parse({
        time,
        target: { kind: 'dependency', repository, ...candidate },
      });
      await tx`INSERT INTO mate_workflow_schedules (id,owner,time,target,pin,next_at,expires_at)
 VALUES (${crypto.randomUUID()},${owner},${time},${JSON.stringify(target)}::text::jsonb,${JSON.stringify({ digest, input: null })}::text::jsonb,${first},${expires})`;
    }
    if (!canRun(owner))
      throw new Error('Dependency trial authorization changed');
    return true;
  });
}
