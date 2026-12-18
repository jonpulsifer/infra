import { type ReactNode, useState } from 'react';
import { Card, CardTitle } from '../../ui/card.tsx';
import { DataTable } from '../../ui/data-table.tsx';
import { cn } from '../../ui/utils.ts';
import { HOUR, type Period, sum, type WindowHours } from './lib/analytics.ts';

export const colors = [
  '#aa8af5',
  '#45caa7',
  '#f2ad63',
  '#69adff',
  '#ed8097',
  '#8a96b6',
] as const;
const formatter = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumFractionDigits: 1,
});
const timestamp = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
export const stamp = (ms: number) => timestamp.format(ms);
export const compact = (n: number) => formatter.format(n);
export const count = (n: number | null) =>
  n === null ? '—' : n.toLocaleString('en-US');
export const percent = (n: number | null) =>
  n === null ? '—' : `${(100 * n).toFixed(1)}%`;
export function memory(n: number | null) {
  if (n === null) return '—';
  return n >= 2 ** 30
    ? `${(n / 2 ** 30).toFixed(2)} GiB`
    : `${(n / 2 ** 20).toFixed(1)} MiB`;
}
export function cpu(n: number | null) {
  if (n === null) return '—';
  if (n < 60) return `${n.toFixed(1)}s`;
  return n < 3600
    ? `${Math.floor(n / 60)}m ${Math.floor(n % 60)}s`
    : `${Math.floor(n / 3600)}h ${Math.floor(n / 60) % 60}m`;
}

export function Panel({
  title,
  actions,
  children,
  className,
}: {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Card className={cn('min-w-0 gap-4 px-4 py-4 sm:px-5', className)}>
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
        <CardTitle>{title}</CardTitle>
        {actions}
      </div>
      {children}
    </Card>
  );
}
export function Stat({
  title,
  value,
  note,
  icon,
  values,
  color,
  onClick,
}: {
  title: string;
  value: string;
  note: string;
  icon: ReactNode;
  values?: (number | null)[];
  color: string;
  onClick?: () => void;
}) {
  const max = Math.max(0, ...(values ?? []).map((v) => v ?? 0));
  const body = (
    <>
      <span className="flex items-center gap-2 text-xs text-muted-foreground">
        <span style={{ color }}>{icon}</span>
        {title}
      </span>
      <span className="flex items-center justify-between gap-1">
        <strong className="whitespace-nowrap text-xl font-semibold tracking-tight lg:text-2xl">
          {value}
        </strong>
        {values && max > 0 && (
          <svg
            aria-hidden="true"
            viewBox="0 0 100 32"
            preserveAspectRatio="none"
            className="h-8 min-w-0 max-w-[32%] flex-1"
            fill={color}
          >
            {values.map((v, i) => {
              const height = v === null ? 0 : Math.max(1, (30 * v) / max);
              return (
                <rect
                  key={i}
                  opacity={0.8}
                  x={(i * 100) / values.length}
                  y={32 - height}
                  width={80 / values.length}
                  height={height}
                  rx="0.7"
                />
              );
            })}
          </svg>
        )}
      </span>
      <span className="text-xs text-muted-foreground">{note}</span>
    </>
  );
  const style =
    'flex min-w-0 flex-col gap-2 rounded-xl border bg-card p-3 text-left sm:p-4 [&_svg:only-child]:size-4';
  return onClick ? (
    <button
      type="button"
      className={cn(style, 'transition hover:border-primary/60')}
      onClick={onClick}
    >
      {body}
    </button>
  ) : (
    <div className={style}>{body}</div>
  );
}
export function Dot({ color }: { color: string }) {
  return (
    <span
      className="inline-block size-2.5 shrink-0 rounded-[3px]"
      style={{ backgroundColor: color }}
    />
  );
}
export type Series<T = Period> = {
  label: string;
  color: string;
  value: (p: T) => number | null;
};
export type Zoom = (window: WindowHours) => void;
export function Chart<T extends WindowHours>({
  title,
  periods,
  series,
  zoom,
  format = compact,
  actions,
  maximum,
  bucketLabel,
  describePeriod,
}: {
  title: string;
  periods: T[];
  series: Series<T>[];
  zoom: Zoom;
  format?: (n: number) => string;
  actions?: ReactNode;
  maximum?: number;
  bucketLabel?: string;
  describePeriod?: (period: T) => string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const data = periods.map((period) => {
    const values = series.map((s) => s.value(period));
    return {
      period,
      values,
      total: sum(values.map((n) => n ?? 0)),
      known: values.some((v) => v !== null),
    };
  });
  const max = Math.max(maximum ?? 0, ...data.map((d) => d.total));
  const scale = max || 1;
  const step =
    periods.length > 1 ? (periods[1]!.from - periods[0]!.from) / HOUR : 1;
  const current = active === null ? null : data[active];
  function describe(i: number) {
    const d = data[i]!;
    if (describePeriod) return describePeriod(d.period);
    return `${stamp(d.period.from)} UTC · ${d.known ? d.values.map((v, j) => `${series[j]!.label}: ${v === null ? '—' : format(v)}`).join(' · ') : 'No sample'}`;
  }
  return (
    <Panel title={title} actions={actions}>
      {(describePeriod ? data.length > 0 : data.some((d) => d.known)) ? (
        <>
          <div className="relative mt-2 flex h-44 gap-[0.55%] border-y border-dashed border-border bg-[linear-gradient(to_bottom,transparent_49.5%,var(--border)_50%,transparent_50.5%)]">
            {data.map(({ period, values, known }, i) => (
              <button
                key={period.from}
                type="button"
                aria-label={describe(i)}
                onClick={() => zoom({ from: period.from, to: period.to })}
                onMouseEnter={() => setActive(i)}
                onMouseLeave={() => setActive(null)}
                onBlur={() => setActive(null)}
                onFocus={() => setActive(i)}
                className="relative flex min-w-0 flex-1 flex-col-reverse items-center hover:bg-muted/60 focus-visible:outline-primary"
              >
                {values.map((value, j) =>
                  value !== null && value > 0 ? (
                    <span
                      key={series[j]!.label}
                      className="w-full max-w-14 last:rounded-t-sm"
                      style={{
                        height: `${(value / scale) * 100}%`,
                        minHeight: 1,
                        backgroundColor: series[j]!.color,
                      }}
                    />
                  ) : null,
                )}
                {known && values.every((v) => !v) && (
                  <span className="h-px w-full bg-muted-foreground" />
                )}
              </button>
            ))}
            {current && (
              <div
                className="pointer-events-none absolute top-1 z-10 max-w-[85%] rounded-lg border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md"
                style={active! < data.length / 2 ? { right: 0 } : { left: 0 }}
              >
                {describe(active!)}
                <br />
                To {stamp(current.period.to)} UTC
              </div>
            )}
          </div>
          <div className="-mt-2 flex justify-between gap-1 text-[11px] text-muted-foreground">
            <span>{stamp(periods[0]!.from)}</span>
            <span>
              {bucketLabel ?? `${step}h`}
              {data.some((d) => d.known) && ` · scale ${format(max)}`}
            </span>
            <span>{stamp(periods.at(-1)!.to)}</span>
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {series.map((row) => (
              <span
                key={row.label}
                className="flex min-w-0 items-center gap-1.5 [overflow-wrap:anywhere]"
              >
                <Dot color={row.color} />
                {row.label}
              </span>
            ))}
          </div>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          No samples in this range.
        </p>
      )}
    </Panel>
  );
}

type Cell = string | number | null;
export function ReportTable({
  title,
  headers,
  rows,
  actions,
  empty = 'No samples in this range.',
}: {
  title: string;
  headers: string[];
  rows: { key: string; values: Cell[]; cells?: Record<string, ReactNode> }[];
  actions?: ReactNode;
  empty?: string;
}) {
  return (
    <section className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-medium">{title}</h2>
        {actions}
      </div>
      <DataTable<(typeof rows)[number]>
        caption={title}
        rowKey={(r) => r.key}
        rows={rows}
        empty={<p className="text-sm text-muted-foreground">{empty}</p>}
        columns={headers.map((h, i) => ({
          header: h,
          id: h,
          align: i === 0 ? 'start' : 'end',
          sortable: true,
          sortValue: (r) => r.values[i] ?? -1,
          cell: (r) => {
            const v = r.values[i];
            return (
              <span className="whitespace-nowrap">
                {r.cells?.[h] ??
                  (typeof v === 'number' ? count(v) : (v ?? '—'))}
              </span>
            );
          },
        }))}
      />
    </section>
  );
}
