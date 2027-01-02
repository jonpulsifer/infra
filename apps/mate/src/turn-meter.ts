import type { SQL } from 'bun';
import type { TurnActivity } from './analytics.ts';
import type { Clock } from './clock.ts';
import type { MintStep, TurnSandboxSource } from './lease.ts';
import { type Log, plain } from './log.ts';

export interface Usage {
  readonly cpuUsec: number | null;
  readonly memoryBytes: number | null;
  readonly memoryPeakBytes: number | null;
  readonly memoryLimitBytes?: number | null;
  readonly ioReadBytes: number | null;
  readonly ioWriteBytes: number | null;
  readonly netRxBytes: number | null;
  readonly netTxBytes: number | null;
}

export interface SandboxUsage {
  readonly cpuSeconds: number | null;
  readonly memoryBytes: number | null;
  readonly memoryPeakBytes: number | null;
  readonly memoryLimitBytes?: number | null;
  readonly ioReadBytes: number | null;
  readonly ioWriteBytes: number | null;
  readonly netRxBytes: number | null;
  readonly netTxBytes: number | null;
}

export interface ServingMeter {
  readonly fallbackMessages: number;
  readonly errors: number;
  readonly billedUsd: number | null;
  readonly estimatedUsd: number | null;
  readonly unknownCosts: number;
}

export interface TurnTokens {
  readonly input: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly output: number;
}

export type MintSteps = Partial<Record<MintStep, number>>;

export interface SandboxMeter {
  readonly shape: string | null;
  readonly mintMs: number | null;
  readonly mintSteps: MintSteps;
  readonly usage: SandboxUsage | null;
}

export interface TurnRecord {
  readonly thread: string;
  readonly profile: string;
  readonly model: string | null;
  readonly stopReason: string;
  readonly startedAt: number;
  readonly durationMs: number;
  readonly firstTokenMs: number | null;
  readonly sandbox: string | null;
  readonly source: TurnSandboxSource | null;
  readonly meter: SandboxMeter | null;
  readonly tokens: TurnTokens;
  readonly costUsd: number;
  readonly tools: number;
  readonly activity?: TurnActivity;
}

export interface Quantiles {
  readonly p50: number | null;
  readonly p90: number | null;
  readonly max: number | null;
}

export interface TurnMeterSummary {
  readonly days: number;
  readonly turns: number;
  readonly durationMs: Quantiles;
  readonly firstTokenMs: Quantiles;
  readonly mintMs: Quantiles;
  readonly cpuSeconds: Quantiles;
  readonly memoryPeakBytes: Quantiles;
  readonly ioWriteBytes: Quantiles;
  readonly netRxBytes: Quantiles;
  readonly netTxBytes: Quantiles;
  readonly cacheHitRatio: number | null;
  readonly sources: Readonly<Record<string, number>>;
  readonly shapes: Readonly<Record<string, number>>;
}

export interface TurnMeterStore {
  insert(record: TurnRecord): Promise<void>;
  since(at: number): Promise<TurnRecord[]>;
}

export interface TurnMeterInstruments {
  turnMetered(record: TurnRecord): void;
}

function delta(after: number | null, before: number | null): number | null {
  if (after === null || before === null || after < before) return null;
  return after - before;
}

export function usageBetween(before: Usage, after: Usage): SandboxUsage {
  const cpu = delta(after.cpuUsec, before.cpuUsec);
  return {
    cpuSeconds: cpu === null ? null : cpu / 1_000_000,
    memoryBytes: after.memoryBytes,
    memoryPeakBytes: after.memoryPeakBytes,
    memoryLimitBytes: after.memoryLimitBytes,
    ioReadBytes: delta(after.ioReadBytes, before.ioReadBytes),
    ioWriteBytes: delta(after.ioWriteBytes, before.ioWriteBytes),
    netRxBytes: delta(after.netRxBytes, before.netRxBytes),
    netTxBytes: delta(after.netTxBytes, before.netTxBytes),
  };
}

export function quantiles(values: readonly (number | null)[]): Quantiles {
  const sorted = values
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    .sort((a, b) => a - b);
  if (sorted.length === 0) return { p50: null, p90: null, max: null };
  const at = (q: number) =>
    sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)] ??
    null;
  return { p50: at(0.5), p90: at(0.9), max: sorted.at(-1) ?? null };
}

function tally(values: readonly (string | null)[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const value of values) {
    const key = value ?? 'none';
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

export function summarize(
  records: readonly TurnRecord[],
  days: number,
): TurnMeterSummary {
  const prompt = records.reduce(
    (sum, r) => sum + r.tokens.input + r.tokens.cacheRead + r.tokens.cacheWrite,
    0,
  );
  const cached = records.reduce((sum, r) => sum + r.tokens.cacheRead, 0);
  const usage = records.map((r) => r.meter?.usage ?? null);
  return {
    days,
    turns: records.length,
    durationMs: quantiles(records.map((r) => r.durationMs)),
    firstTokenMs: quantiles(records.map((r) => r.firstTokenMs)),
    mintMs: quantiles(records.map((r) => r.meter?.mintMs ?? null)),
    cpuSeconds: quantiles(usage.map((u) => u?.cpuSeconds ?? null)),
    memoryPeakBytes: quantiles(usage.map((u) => u?.memoryPeakBytes ?? null)),
    ioWriteBytes: quantiles(usage.map((u) => u?.ioWriteBytes ?? null)),
    netRxBytes: quantiles(usage.map((u) => u?.netRxBytes ?? null)),
    netTxBytes: quantiles(usage.map((u) => u?.netTxBytes ?? null)),
    cacheHitRatio: prompt > 0 ? cached / prompt : null,
    sources: tally(records.map((r) => r.source)),
    shapes: tally(records.map((r) => r.meter?.shape ?? null)),
  };
}

export interface TurnMeterDeps {
  readonly store: TurnMeterStore | null;
  readonly instruments: TurnMeterInstruments;
  readonly clock: Clock;
  readonly log: Log;
}

const DAY_MS = 24 * 60 * 60_000;

export class TurnMeter {
  constructor(private readonly deps: TurnMeterDeps) {}

  record(record: TurnRecord): void {
    const { store, instruments, log } = this.deps;
    try {
      instruments.turnMetered(record);
    } catch (error) {
      log.warn('the turn meter could not record metrics', {
        error: plain(error),
      });
    }
    store?.insert(record).catch((error: unknown) =>
      log.warn('the turn meter could not store a turn', {
        thread: record.thread,
        error: plain(error),
      }),
    );
  }

  async summary(days = 7): Promise<TurnMeterSummary | null> {
    const { store, clock } = this.deps;
    if (!store) return null;
    return summarize(await store.since(clock.now() - days * DAY_MS), days);
  }
}

interface MeterRow {
  thread: string;
  profile: string;
  model: string | null;
  stop_reason: string;
  started_at: string | number;
  duration_ms: string | number;
  first_token_ms: string | number | null;
  sandbox: string | null;
  source: string | null;
  meter: SandboxMeter | null;
  tokens: TurnTokens;
  cost_usd: string | number;
  tools: number;
  activity: TurnActivity | null;
}

function numeric(value: string | number | null): number | null {
  return value === null ? null : Number(value);
}

export class PostgresTurnMeterStore implements TurnMeterStore {
  constructor(private readonly sql: SQL) {}

  async insert(r: TurnRecord): Promise<void> {
    await this.sql`INSERT INTO mate_turn_meters (
        thread, profile, model, stop_reason, started_at, duration_ms,
        first_token_ms, sandbox, source, meter, tokens, cost_usd, tools, activity
      ) VALUES (
        ${r.thread}, ${r.profile}, ${r.model}, ${r.stopReason}, ${r.startedAt},
        ${r.durationMs}, ${r.firstTokenMs}, ${r.sandbox}, ${r.source},
        ${r.meter ? JSON.stringify(r.meter) : null}::text::jsonb,
        ${JSON.stringify(r.tokens)}::text::jsonb, ${r.costUsd}, ${r.tools},
        ${r.activity ? JSON.stringify(r.activity) : null}::text::jsonb
      )`;
  }

  async since(at: number): Promise<TurnRecord[]> {
    const rows = (await this.sql`SELECT * FROM mate_turn_meters
      WHERE started_at >= ${at} ORDER BY started_at`) as MeterRow[];
    return rows.map((row) => ({
      thread: row.thread,
      profile: row.profile,
      model: row.model,
      stopReason: row.stop_reason,
      startedAt: Number(row.started_at),
      durationMs: Number(row.duration_ms),
      firstTokenMs: numeric(row.first_token_ms),
      sandbox: row.sandbox,
      source: row.source as TurnSandboxSource | null,
      meter: row.meter,
      tokens: row.tokens,
      costUsd: Number(row.cost_usd),
      tools: row.tools,
      ...(row.activity ? { activity: row.activity } : {}),
    }));
  }
}

export class MemoryTurnMeterStore implements TurnMeterStore {
  readonly records: TurnRecord[] = [];

  async insert(record: TurnRecord): Promise<void> {
    this.records.push(record);
  }

  async since(at: number): Promise<TurnRecord[]> {
    return this.records.filter((r) => r.startedAt >= at);
  }
}
