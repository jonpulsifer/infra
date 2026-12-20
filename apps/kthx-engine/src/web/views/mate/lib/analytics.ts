export interface ModelUsage {
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  messages: number | null;
  costUsd?: number | null;
  apiEquivalentUsd?: number | null;
  serving?: {
    fallbackMessages: number;
    errors: number;
    billedUsd: number | null;
    estimatedUsd: number | null;
    unknownCosts: number;
  };
}
export interface ToolUsage {
  name: string;
  category: string;
  candidate?: string;
  calls: number;
  errors: number;
  textChars: number;
}
interface Resources {
  memoryBytes: number | null;
  memoryPeakBytes: number | null;
  memoryLimitBytes: number | null;
  limitFromShape: boolean;
  cpuSeconds: number | null;
  ioReadBytes: number | null;
  ioWriteBytes: number | null;
  netRxBytes: number | null;
  netTxBytes: number | null;
}
type Publication = { revision: number; hour: number; side: 'before' | 'after' };
export interface MeterTurn {
  costUsd?: number | null;
  retries?: number | null;
  threadId?: string;
  publication?: Publication;
  profile: string;
  hour: number;
  reason: string;
  source: string;
  durationMs: number;
  firstTokenMs: number | null;
  models: ModelUsage[];
  tools: ToolUsage[] | null;
  usage: Resources | null;
}
export interface ChildUsage {
  agent?: string;
  costUsd?: number | null;
  costEstimated?: boolean;
  profile: string;
  hour: number;
  role: string;
  model: string;
  mode: string;
  isolation: string;
  status: string;
  turns: number;
  totalTokens: number | null;
  toolCount: number;
}
export interface AnalyticsReport {
  from: number;
  to: number;
  turns: MeterTurn[];
  children: ChildUsage[];
}
export interface WindowHours {
  from: number;
  to: number;
}
export const HOUR = 3600000;
export const provider = (name: string) =>
  name.includes('/') ? name.slice(0, name.indexOf('/')) : 'unknown';
export const sum = (values: number[]) => values.reduce((s, v) => s + v, 0);
export const tokens = (m: ModelUsage) =>
  m.input + m.output + m.cacheRead + m.cacheWrite;
export function group<T>(items: T[], by: (item: T) => string) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const name = by(item);
    const rows = groups.get(name);
    if (rows) rows.push(item);
    else groups.set(name, [item]);
  }
  return [...groups.entries()];
}
function known(values: (number | null | undefined)[]) {
  return values.filter(
    (v): v is number => typeof v === 'number' && Number.isFinite(v),
  );
}
export function measuredSum(values: (number | null | undefined)[]) {
  const a = known(values);
  return a.length ? sum(a) : null;
}
function distribution(values: (number | null | undefined)[]) {
  const a = known(values).sort((x, y) => x - y);
  return {
    samples: a.length,
    p50: a[Math.ceil(a.length * 0.5) - 1] ?? null,
    p90: a[Math.ceil(a.length * 0.9) - 1] ?? null,
    max: a.at(-1) ?? null,
  };
}
export function measure<T>(
  rows: T[],
  read: (row: T) => number | null | undefined,
  aggregate: 'sum' | 'p90' = 'sum',
) {
  const readings = rows.flatMap((row) => {
    const value = read(row);
    return typeof value === 'number' && Number.isFinite(value)
      ? [{ row, value }]
      : [];
  });
  const values = readings.map((r) => r.value);
  return {
    readings,
    total: rows.length,
    value: aggregate === 'p90' ? distribution(values).p90 : measuredSum(values),
  };
}
export function publicationSplit(
  reportTurns: MeterTurn[],
  turns: MeterTurn[],
  window: WindowHours,
) {
  let latest: Publication | undefined;
  for (const { publication } of reportTurns) {
    if (
      publication &&
      (!latest ||
        publication.hour > latest.hour ||
        (publication.hour === latest.hour &&
          publication.revision > latest.revision))
    )
      latest = publication;
  }
  if (!latest || latest.hour < window.from || latest.hour >= window.to)
    return null;
  const { revision, hour } = latest;
  const matches = (t: MeterTurn) =>
    t.publication?.revision === revision && t.publication.hour === hour;
  return {
    revision,
    hour,
    before: turns.filter((t) => matches(t) && t.publication?.side === 'before'),
    after: turns.filter((t) => matches(t) && t.publication?.side === 'after'),
  };
}
export function resources(turns: MeterTurn[]) {
  const usage = turns.flatMap((t) => (t.usage ? [t.usage] : []));
  const load = known(
    usage.map((u) =>
      u.memoryLimitBytes && u.memoryLimitBytes > 0 && u.memoryBytes !== null
        ? u.memoryBytes / u.memoryLimitBytes
        : null,
    ),
  );
  return {
    memory: distribution(usage.map((u) => u.memoryBytes)),
    peak: distribution(usage.map((u) => u.memoryPeakBytes)),
    load: distribution(load),
    limits: distribution(usage.map((u) => u.memoryLimitBytes)),
    inferred: usage.filter((u) => u.limitFromShape).length,
    high: load.filter((r) => r >= 0.8).length,
    cpu: measuredSum(usage.map((u) => u.cpuSeconds)),
    cpuSamples: known(usage.map((u) => u.cpuSeconds)).length,
    read: measuredSum(usage.map((u) => u.ioReadBytes)),
    write: measuredSum(usage.map((u) => u.ioWriteBytes)),
    rx: measuredSum(usage.map((u) => u.netRxBytes)),
    tx: measuredSum(usage.map((u) => u.netTxBytes)),
  };
}
export function modelTotals(rows: ModelUsage[]) {
  const total = sum(rows.map(tokens));
  const cacheRead = sum(rows.map((r) => r.cacheRead));
  const output = sum(rows.map((r) => r.output));
  return {
    total,
    cacheRead,
    output,
    input: sum(rows.map((r) => r.input)),
    cacheWrite: sum(rows.map((r) => r.cacheWrite)),
    messages: rows.some((r) => r.messages === null)
      ? null
      : measuredSum(rows.map((r) => r.messages)),
    cacheHit: total > output ? cacheRead / (total - output) : null,
  };
}
export function toolTotals(rows: ToolUsage[]) {
  return {
    calls: sum(rows.map((r) => r.calls)),
    errors: sum(rows.map((r) => r.errors)),
    chars: sum(rows.map((r) => r.textChars)),
  };
}
export function summary(turns: MeterTurn[]) {
  const models = turns.flatMap((t) => t.models);
  const tools = turns.flatMap((t) => t.tools ?? []);
  const covered = turns.filter((t) => t.tools !== null).length;
  return {
    turns,
    models,
    tools,
    covered,
    ...modelTotals(models),
    ...toolTotals(tools),
    ...resources(turns),
  };
}
export type Summary = ReturnType<typeof summary>;
export function intervals(
  turns: MeterTurn[],
  window: WindowHours,
  size?: number,
) {
  const hours = Math.ceil((window.to - window.from) / HOUR);
  const step =
    size ??
    (hours <= 48
      ? 1
      : hours <= 96
        ? 2
        : hours <= 192
          ? 4
          : Math.ceil(hours / 40));
  const rows = Array.from({ length: Math.ceil(hours / step) }, (_, i) => {
    const from = window.from + i * step * HOUR;
    return {
      from,
      to: Math.min(window.to, from + step * HOUR),
      turns: [] as MeterTurn[],
    };
  });
  for (const t of turns) {
    if (t.hour >= window.from && t.hour < window.to)
      rows[Math.floor((t.hour - window.from) / (step * HOUR))]?.turns.push(t);
  }
  return rows.map(({ from, to, turns }) => ({ from, to, ...summary(turns) }));
}
export type Period = ReturnType<typeof intervals>[number];

const DAY = 24 * HOUR;
export function subscriptionEstimate(rows: ModelUsage[]) {
  const priced = known(rows.map((row) => row.apiEquivalentUsd)).filter(
    (value) => value >= 0,
  );
  const reported = rows.filter(
    (row) => row.apiEquivalentUsd !== undefined,
  ).length;
  return {
    usd: priced.length ? sum(priced) : null,
    priced: priced.length,
    unknown: reported - priced.length,
    total: reported,
  };
}
export function subscriptionDays(
  turns: MeterTurn[],
  range: WindowHours,
  include: (row: ModelUsage) => boolean,
) {
  if (range.from >= range.to) return [];
  const start = Math.floor(range.from / DAY) * DAY;
  const days = Array.from(
    { length: Math.ceil((range.to - start) / DAY) },
    (_, i) => ({
      day: start + i * DAY,
      from: Math.max(range.from, start + i * DAY),
      to: Math.min(range.to, start + (i + 1) * DAY),
      models: [] as ModelUsage[],
    }),
  );
  for (const turn of turns) {
    if (turn.hour < range.from || turn.hour >= range.to) continue;
    const day = days[Math.floor((turn.hour - start) / DAY)];
    if (day)
      for (const model of turn.models)
        if (include(model)) day.models.push(model);
  }
  return days.map(({ models, ...day }) => ({
    ...day,
    ...subscriptionEstimate(models),
  }));
}

function quote(value: unknown) {
  const raw = String(value ?? '');
  return `"${raw.replace(/^[\s=+@-]/, "'$&").replaceAll('"', '""')}"`;
}
export function analyticsCSV(turns: MeterTurn[], children: ChildUsage[]) {
  const rows: Record<string, unknown>[] = [];
  const common = (t: MeterTurn | ChildUsage) => ({
    hourUTC: new Date(t.hour).toISOString(),
    profile: t.profile,
  });
  for (const turn of turns) {
    const { reason, source, durationMs, firstTokenMs, usage } = turn;
    rows.push({
      ...common(turn),
      kind: 'turn',
      reason,
      source,
      durationMs,
      firstTokenMs,
      coordinatorCostUsd: turn.costUsd,
      modelRetries: turn.retries,
      toolCoverage: turn.tools !== null,
      ...usage,
    });
    for (const m of turn.models)
      rows.push({
        ...common(turn),
        kind: 'model',
        provider: provider(m.model),
        model: m.model,
        input: m.input,
        output: m.output,
        cacheRead: m.cacheRead,
        cacheWrite: m.cacheWrite,
        messages: m.messages,
        modelCostUsd: m.costUsd,
        ...m.serving,
        apiEquivalentUsd:
          m.apiEquivalentUsd === null ? 'unknown' : m.apiEquivalentUsd,
      });
    for (const tool of turn.tools ?? [])
      rows.push({ ...common(turn), kind: 'tool', ...tool });
  }
  for (const child of children) {
    rows.push({
      ...common(child),
      kind: 'subagent',
      provider: provider(child.model),
      role: child.role,
      model: child.model,
      mode: child.mode,
      isolation: child.isolation,
      status: child.status,
      turns: child.turns,
      totalTokens: child.totalTokens,
      toolCount: child.toolCount,
      workerCostUsd: child.costUsd,
      workerCostEstimated: child.costEstimated,
    });
  }
  const fields = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  return [
    fields.join(','),
    ...rows.map((row) => fields.map((k) => quote(row[k])).join(',')),
  ].join('\r\n');
}
