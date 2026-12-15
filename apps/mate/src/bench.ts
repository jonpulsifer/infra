import { parseArgs } from 'node:util';
import { SQL } from 'bun';
import {
  PostgresTurnMeterStore,
  type Quantiles,
  summarize,
  type TurnMeterSummary,
  type TurnRecord,
} from './turn-meter.ts';

export type BenchGroup = 'shape' | 'profile' | 'source' | 'all';

const GROUPS: readonly BenchGroup[] = ['shape', 'profile', 'source', 'all'];

function keyOf(record: TurnRecord, by: BenchGroup): string {
  if (by === 'shape') return record.meter?.shape ?? 'none';
  if (by === 'profile') return record.profile;
  if (by === 'source') return record.source ?? 'none';
  return 'all';
}

export function benchGroups(
  records: readonly TurnRecord[],
  by: BenchGroup,
  days: number,
): Map<string, TurnMeterSummary> {
  const grouped = new Map<string, TurnRecord[]>();
  for (const record of records) {
    const key = keyOf(record, by);
    grouped.set(key, [...(grouped.get(key) ?? []), record]);
  }
  return new Map(
    [...grouped].map(([key, group]) => [key, summarize(group, days)]),
  );
}

const MIB = 2 ** 20;

function seconds(ms: number | null): string {
  return ms === null ? '-' : `${(ms / 1000).toFixed(1)}s`;
}

function mib(bytes: number | null): string {
  return bytes === null ? '-' : `${(bytes / MIB).toFixed(0)}Mi`;
}

function cpu(s: number | null): string {
  return s === null ? '-' : `${s.toFixed(1)}s`;
}

function spread(q: Quantiles, show: (n: number | null) => string): string {
  return `${show(q.p50)}/${show(q.p90)}/${show(q.max)}`;
}

export function benchTable(groups: Map<string, TurnMeterSummary>): string {
  const header = [
    'group',
    'turns',
    'cache',
    'turn p50/p90/max',
    'mint',
    'first token',
    'cpu',
    'peak mem',
    'io write',
    'net rx',
    'net tx',
  ];
  const rows = [...groups].map(([key, s]) => [
    key,
    String(s.turns),
    s.cacheHitRatio === null ? '-' : `${Math.round(s.cacheHitRatio * 100)}%`,
    spread(s.durationMs, seconds),
    spread(s.mintMs, seconds),
    spread(s.firstTokenMs, seconds),
    spread(s.cpuSeconds, cpu),
    spread(s.memoryPeakBytes, mib),
    spread(s.ioWriteBytes, mib),
    spread(s.netRxBytes, mib),
    spread(s.netTxBytes, mib),
  ]);
  const widths = header.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)),
  );
  const line = (cells: string[]) =>
    cells.map((c, i) => c.padEnd(widths[i] ?? 0)).join('  ');
  return [line(header), ...rows.map(line)].join('\n');
}

function usage(): never {
  console.error(`usage: bun run bench -- [--days 7] [--by shape|profile|source|all] [--json]

  MATE_BENCH_DATABASE_URL   mate-db, read-only (required)`);
  process.exit(2);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      days: { type: 'string', default: '7' },
      by: { type: 'string', default: 'shape' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    strict: true,
  });
  if (values.help) usage();
  const days = Number(values.days);
  const by = values.by as BenchGroup;
  if (!Number.isFinite(days) || days <= 0 || !GROUPS.includes(by)) usage();
  const url = Bun.env.MATE_BENCH_DATABASE_URL?.trim();
  if (!url) usage();
  const sql = new SQL(url, { max: 1 });
  try {
    await sql`SET default_transaction_read_only = on`;
    const store = new PostgresTurnMeterStore(sql);
    const records = await store.since(Date.now() - days * 86_400_000);
    const groups = benchGroups(records, by, days);
    console.log(
      values.json
        ? JSON.stringify(Object.fromEntries(groups), null, 2)
        : benchTable(groups),
    );
  } finally {
    await sql.close();
  }
}

if (import.meta.main) await main();
