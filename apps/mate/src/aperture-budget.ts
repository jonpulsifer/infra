import type { Model, Usage } from '@earendil-works/pi-ai';
import type { SQL } from 'bun';
import { z } from 'zod';
import type { Clock } from './clock.ts';
import type { Log } from './log.ts';

export const AperturePolicy = z
  .strictObject({
    dailyUsd: z.number().min(0.01).max(1000000),
    alertPercent: z.int().min(1).max(99),
  })
  .nullable();
type Policy = z.infer<typeof AperturePolicy>;
const amount = z.int().nonnegative();
const Ledger = z.strictObject({
  billed: amount,
  estimated: amount,
  held: amount,
  alerted: z.boolean(),
  exhausted: z.boolean(),
});
type Ledger = z.infer<typeof Ledger>;
const scale = 1_000_000;
const empty = (): Ledger => ({
  billed: 0,
  estimated: 0,
  held: 0,
  alerted: false,
  exhausted: false,
});
export type Accounting = <T>(
  day: string,
  change: (ledger: Ledger, policy: Policy) => T,
) => Promise<T>;
const key = (day: string) => `aperture-spend:${day}`;
function read(row?: { value: string }) {
  return row ? Ledger.parse(JSON.parse(row.value)) : empty();
}
export function postgresBudget(sql: SQL, clock: Clock, log: Log) {
  const update: Accounting = async (day, change) =>
    sql.begin(async (tx) => {
      const [config] =
        await tx`SELECT value FROM mate_settings WHERE key='apertureBudget' FOR SHARE`;
      const policy = config
        ? AperturePolicy.parse(JSON.parse(config.value))
        : null;
      if (!policy) {
        const [prior] =
          await tx`SELECT value FROM mate_settings WHERE key=${key(day)} FOR UPDATE`;
        if (!prior) return change(empty(), null);
      }
      await tx`INSERT INTO mate_settings (key,value,updated_at) VALUES (${key(day)},${JSON.stringify(empty())},${clock.now()}) ON CONFLICT DO NOTHING`;
      const [row] =
        await tx`SELECT value FROM mate_settings WHERE key=${key(day)} FOR UPDATE`;
      const state = read(row);
      const result = change(state, policy);
      await tx`UPDATE mate_settings SET value=${JSON.stringify(Ledger.parse(state))},updated_at=${clock.now()} WHERE key=${key(day)}`;
      return result;
    });
  return {
    reserve: reservations(update, clock, log),
    async status() {
      const day = utc(clock);
      const [row] =
        await sql`SELECT value FROM mate_settings WHERE key=${key(day)}`;
      const state = read(row);
      return {
        day,
        billedUsd: state.billed / scale,
        estimatedUsd: state.estimated / scale,
        heldUsd: state.held / scale,
      };
    },
  };
}
const utc = (clock: Clock) => new Date(clock.now()).toISOString().slice(0, 10);
export type Reserve = ReturnType<typeof reservations>;
export class BudgetRefusal extends Error {}
export function reservations(update: Accounting, clock: Clock, log: Log) {
  return async (model: Model<'openai-responses'>) => {
    const day = utc(clock);
    const hold = await update(day, (state, policy) => {
      if (!policy) return 0;
      const rates = [model.cost, ...(model.cost.tiers ?? [])];
      const limit = Math.floor(policy.dailyUsd * scale);
      const remaining = limit - state.billed - state.estimated - state.held;
      if (remaining <= 0)
        throw new BudgetRefusal(
          'Aperture daily USD budget exhausted or reserved. Resets at 00:00 UTC.',
        );
      if (rates.some((r) => !(r.input > 0 && r.output > 0)))
        throw new BudgetRefusal('Aperture budget requires a priced model.');
      const maximum = Math.ceil(
        Math.max(
          ...rates.map(
            (r) =>
              model.contextWindow *
                Math.max(r.input, r.cacheRead, r.cacheWrite) +
              Math.max(16, model.maxTokens) * r.output,
          ),
        ),
      );
      if (!Number.isSafeInteger(maximum) || maximum > remaining)
        throw new BudgetRefusal(
          'Insufficient Aperture daily USD budget for maximum request cost. Resets at 00:00 UTC.',
        );
      state.held += maximum;
      return maximum;
    });
    if (!hold) return null;
    return async (usage: Usage) => {
      const { total, totalFromProvider } = usage.cost;
      if (
        !Number.isFinite(total) ||
        total < 0 ||
        (!totalFromProvider && !total)
      ) {
        log.warn('Aperture cost unknown; retaining budget reservation', {
          day,
        });
        return;
      }
      const alert = await update(day, (state, policy) => {
        state.held -= hold;
        state[totalFromProvider ? 'billed' : 'estimated'] += Math.ceil(
          total * scale,
        );
        if (!policy) return;
        const spent = state.billed + state.estimated;
        const exhausted = spent >= Math.floor(policy.dailyUsd * scale);
        if (
          exhausted
            ? state.exhausted
            : state.alerted ||
              spent < (policy.dailyUsd * scale * policy.alertPercent) / 100
        )
          return;
        state.alerted = true;
        state.exhausted = exhausted;
        return {
          day,
          exhausted,
          dailyUsd: policy.dailyUsd,
          billedUsd: state.billed / scale,
          estimatedUsd: state.estimated / scale,
        };
      });
      if (alert)
        log.warn(
          alert.exhausted
            ? 'Aperture daily budget exhausted'
            : 'Aperture daily budget threshold reached',
          alert,
        );
    };
  };
}
