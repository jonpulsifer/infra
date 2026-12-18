import type { ReactNode } from 'react';
import {
  Chart,
  colors,
  count,
  Panel,
  ReportTable,
  type Zoom,
} from './analytics-visuals.tsx';
import {
  group,
  type MeterTurn,
  type ModelUsage,
  subscriptionDays,
  subscriptionEstimate,
  type WindowHours,
} from './lib/analytics.ts';

type Estimate = ReturnType<typeof subscriptionEstimate>;
const currency = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 4,
});
const usd = (n: number) =>
  n > 0 && n < 0.0001 ? '< $0.0001' : currency.format(n);
const amount = (e: Estimate) =>
  e.usd === null
    ? 'Unavailable'
    : `${usd(e.usd)}${e.unknown ? ' (partial coverage)' : ''}`;
const coverage = (e: Estimate) =>
  `${count(e.priced)} of ${count(e.total)} model-turn records priced`;

export function SubscriptionValue({
  turns,
  range,
  include,
  zoom,
  actions,
}: {
  turns: MeterTurn[];
  range: WindowHours;
  include: (row: ModelUsage) => boolean;
  zoom: Zoom;
  actions?: ReactNode;
}) {
  const models = turns
    .filter((t) => t.hour >= range.from && t.hour < range.to)
    .flatMap((t) =>
      t.models.filter(
        (row) => row.apiEquivalentUsd !== undefined && include(row),
      ),
    );
  const estimate = subscriptionEstimate(models);
  const days = subscriptionDays(turns, range, include);
  const rows = group(models, (m) => m.model)
    .map(([name, records]) => ({ name, ...subscriptionEstimate(records) }))
    .sort(
      (a, b) => (b.usd ?? -1) - (a.usd ?? -1) || a.name.localeCompare(b.name),
    );
  if (!estimate.total)
    return (
      <Panel title="Subscription API-equivalent cost (USD)" actions={actions}>
        <p className="text-sm text-muted-foreground">
          No subscription estimates in this selection.
        </p>
      </Panel>
    );
  return (
    <Panel title="Subscription API-equivalent cost (USD)" actions={actions}>
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <p className="text-xl font-semibold">{amount(estimate)}</p>
        <p className="text-xs text-muted-foreground">
          {coverage(estimate)} · {count(estimate.unknown)} subscription price
          unknown
        </p>
      </div>
      <p className="text-xs leading-5 text-muted-foreground">
        Estimates use the installed API catalog. They are not bills or savings
        and are never added to metered cost.
      </p>
      <Chart
        title="Daily API-equivalent cost"
        bucketLabel="UTC calendar days"
        periods={days}
        series={[
          {
            label: 'Catalog estimate (USD)',
            color: colors[1],
            value: (day) => day.usd,
          },
        ]}
        format={usd}
        describePeriod={(day) =>
          `${new Date(day.day).toISOString().slice(0, 10)} UTC · ${day.total ? `${amount(day)} · ${coverage(day)} · ${count(day.unknown)} subscription price unknown` : 'No subscription records'}`
        }
        zoom={zoom}
      />
      <ReportTable
        title="API-equivalent cost by model"
        headers={[
          'Model',
          'Estimate (USD)',
          'Priced / records',
          'Unknown price',
        ]}
        rows={rows.map((row) => ({
          key: row.name,
          values: [row.name, row.usd, row.priced, row.unknown],
          cells: {
            'Estimate (USD)': amount(row),
            'Priced / records': `${count(row.priced)} / ${count(row.total)}`,
          },
        }))}
        empty="No matching model-turn records."
      />
    </Panel>
  );
}
