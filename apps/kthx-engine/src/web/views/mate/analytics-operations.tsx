import { useId, useState } from 'react';
import { count, Panel, ReportTable, stamp } from './analytics-visuals.tsx';
import {
  type ChildUsage,
  group,
  type MeterTurn,
  type ModelUsage,
  measure,
  measuredSum,
  provider,
  publicationSplit,
  sum,
  tokens,
  type WindowHours,
} from './lib/analytics.ts';

const note = 'text-xs leading-5 text-muted-foreground';
const text = 'break-words text-sm';
const usd = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 6,
});
const price = (n: number) =>
  n > 0 && n < 0.000001 ? '< $0.000001' : usd.format(n);
const seconds = (ms: number) =>
  `${(ms / 1000).toLocaleString('en-US', { maximumFractionDigits: 3 })} s`;
const amount = (n: number) => count(n);
const delegation = (t: MeterTurn) =>
  t.tools?.filter((r) => r.name.startsWith('subagent_'));
const operations = [
  ['Coordinator cost (USD)', (t: MeterTurn) => t.costUsd, price, 'sum'],
  [
    'Tokens',
    (t: MeterTurn) => (t.models.length ? sum(t.models.map(tokens)) : null),
    amount,
    'sum',
  ],
  ['Turn duration p90', (t: MeterTurn) => t.durationMs, seconds, 'p90'],
  ['First token p90', (t: MeterTurn) => t.firstTokenMs, seconds, 'p90'],
  [
    'Tool errors',
    (t: MeterTurn) => t.tools && sum(t.tools.map((r) => r.errors)),
    amount,
    'sum',
  ],
  ['Model retry starts', (t: MeterTurn) => t.retries, amount, 'sum'],
  [
    'Delegation tool calls',
    (t: MeterTurn) => delegation(t)?.reduce((n, r) => n + r.calls, 0),
    amount,
    'sum',
  ],
] as const;

type Reading = { row: MeterTurn; value: number };
function Metric({
  label,
  data,
  format,
  unit = 'turns',
}: {
  unit?: string;
  label: string;
  data: { readings: Reading[]; total: number; value: number | null };
  format: (value: number) => string;
}) {
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(10);
  const id = useId();
  const { readings, value, total } = data;
  const rows = readings;
  return (
    <div className="min-w-0 rounded-lg border p-3">
      <div className={note}>{label}</div>
      <div className="text-base font-semibold">
        {value === null ? 'Unavailable' : format(value)}
      </div>
      <div className={note}>
        {readings.length} of {total} {unit} measured
      </div>
      {rows.length > 0 && (
        <button
          type="button"
          className="mt-1 text-xs text-primary underline"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          aria-label={`Inspect turns: ${label}`}
          onClick={() => setOpen(!open)}
        >
          {open ? 'Hide turns' : 'Inspect turns'}
        </button>
      )}
      {open && rows.length > 0 && (
        <div id={id} className="mt-2 border-t pt-2">
          <ul className="space-y-2">
            {[...rows]
              .reverse()
              .sort((a, b) => b.value - a.value || b.row.hour - a.row.hour)
              .slice(0, limit)
              .map(({ row, value }, i) => (
                <li className={text} key={i}>
                  {stamp(row.hour)} UTC · {format(value)}
                  <div className={note}>
                    {row.profile} · {row.reason}
                    {row.tools?.some((t) => t.errors > 0) && (
                      <div>
                        Tool errors:{' '}
                        {row.tools
                          .filter((t) => t.errors > 0)
                          .map((t) => t.name)
                          .join(', ')}
                      </div>
                    )}
                  </div>
                  {row.threadId && (
                    <a
                      className="text-primary underline"
                      href={`/mate/${encodeURIComponent(row.threadId)}`}
                    >
                      Open thread
                    </a>
                  )}
                </li>
              ))}
          </ul>
          {limit < rows.length && (
            <button
              type="button"
              className="mt-2 text-xs text-primary underline"
              onClick={() => setLimit(limit + 10)}
            >
              Show more turns ({rows.length - limit} remaining)
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const grid = 'grid items-start gap-2 sm:grid-cols-2 2xl:grid-cols-4';
function TurnMetrics({ turns }: { turns: MeterTurn[] }) {
  if (!turns.length) return <p className={note}>No classified turns.</p>;
  return (
    <div className={grid}>
      {operations.map(([label, read, format, aggregate]) => (
        <Metric
          key={label}
          label={label}
          data={measure(turns, read, aggregate)}
          format={format}
        />
      ))}
    </div>
  );
}

export function AgentOperations({
  turns,
  reportTurns,
  childRecords,
  range,
}: {
  turns: MeterTurn[];
  reportTurns: MeterTurn[];
  childRecords: ChildUsage[];
  range: WindowHours;
}) {
  const profiles = [
    ...new Set([...turns, ...childRecords].map((r) => r.profile)),
  ].sort();
  const active = new Map(group(turns, (t) => t.profile));
  const history = new Map(group(reportTurns, (t) => t.profile));
  const childProfiles = new Map(group(childRecords, (c) => c.profile));
  return (
    <Panel title="Agent operations">
      <p className={note}>
        Coordinator cost includes estimates and legacy costs of unknown origin.
        Totals use measured turns; partial totals are not full-window estimates.
        Retry counts are automatic model retry starts. Latency is measured for
        the whole turn.
      </p>
      {!profiles.length && (
        <p className={note}>No agent activity in this window.</p>
      )}
      {profiles.map((profile) => {
        const rows = active.get(profile) ?? [];
        const childRows = childProfiles.get(profile) ?? [];
        const split = publicationSplit(history.get(profile) ?? [], rows, range);
        return (
          <details key={profile} className="min-w-0 rounded-lg border p-3">
            <summary className="cursor-pointer break-words font-medium">
              {profile} · {count(rows.length)} turns
            </summary>
            <div className="mt-3 grid gap-4">
              {rows.length ? (
                <TurnMetrics turns={rows} />
              ) : (
                <p className={note}>
                  No coordinator turns for this profile in this window.
                </p>
              )}
              <ReportTable
                title="Observed children by role, mode and isolation"
                headers={['Role', 'Mode', 'Isolation', 'Children']}
                rows={group(childRows, (c) =>
                  JSON.stringify([c.role, c.mode, c.isolation]),
                ).map(([key, list]) => ({
                  key,
                  values: [
                    list[0]!.role,
                    list[0]!.mode,
                    list[0]!.isolation,
                    list.length,
                  ],
                }))}
              />
              <div className="grid gap-2">
                <h3 className="font-medium">
                  Latest publication · before vs after
                </h3>
                {split ? (
                  <>
                    <p className={note}>
                      Revision {split.revision} · {stamp(split.hour)} UTC (hour
                      bucket). Operational comparison only; windows and coverage
                      can differ.{' '}
                      {count(
                        rows.length - split.before.length - split.after.length,
                      )}{' '}
                      unclassified turns excluded.
                    </p>
                    {(['before', 'after'] as const).map((side) => (
                      <div
                        className="grid gap-2"
                        key={`${split.revision}-${side}`}
                      >
                        <h4 className="text-sm font-medium capitalize">
                          {side} · {count(split[side].length)} turns
                        </h4>
                        <TurnMetrics turns={split[side]} />
                      </div>
                    ))}
                  </>
                ) : (
                  <p className={note}>
                    No latest publication marked within the selected window.
                  </p>
                )}
              </div>
            </div>
          </details>
        );
      })}
    </Panel>
  );
}

function ServingProviders({
  turns,
  include,
}: {
  turns: MeterTurn[];
  include: (m: ModelUsage) => boolean;
}) {
  const groups = group(
    turns.flatMap((turn) =>
      turn.models
        .filter((m) => m.serving && include(m))
        .map((model) => ({ turn, model })),
    ),
    (e) => provider(e.model.model),
  );
  if (!groups.length) return null;
  return (
    <Panel title="Serving providers">
      <p className={note}>
        Coordinator messages with provider detail only. Errors count failed
        responses, not hidden retries. Latency includes tool time and requires a
        whole turn served by the selected provider and models. Billed USD
        requires a provider-reported total. Estimates use model rates;
        subscription API equivalents are separate. A dash means no readings.
      </p>
      <div className={grid}>
        {groups.map(([name, entries]) => {
          const rows = [...new Set(entries.map((e) => e.turn))].filter((t) =>
            t.models.every(
              (m) => m.serving && include(m) && provider(m.model) === name,
            ),
          );
          const models = entries.map((e) => e.model);
          const data = models.map((m) => m.serving!);
          const duration = measure(rows, (t) => t.durationMs, 'p90').value;
          const first = measure(rows, (t) => t.firstTokenMs, 'p90').value;
          const billed = measuredSum(data.map((d) => d.billedUsd));
          const estimated = measuredSum(data.map((d) => d.estimatedUsd));
          return (
            <section key={name} className="rounded-lg border p-3 text-sm">
              <h4 className="font-semibold">
                {name === 'openai-codex'
                  ? 'ChatGPT subscription'
                  : name === 'aperture'
                    ? 'Aperture'
                    : name}
              </h4>
              <p>
                {count(sum(models.map((m) => m.messages ?? 0)))} messages ·{' '}
                {count(sum(models.map(tokens)))} tokens
              </p>
              <p>
                Fallback messages: {sum(data.map((d) => d.fallbackMessages))} ·{' '}
                Errors: {sum(data.map((d) => d.errors))}
              </p>
              <p>
                p90 over {rows.length} turns · duration{' '}
                {duration === null ? '—' : seconds(duration)} · first token{' '}
                {first === null ? '—' : seconds(first)}
              </p>
              <p>
                Billed {billed === null ? '—' : price(billed)} · estimated{' '}
                {estimated === null ? '—' : price(estimated)} · Unpriced
                messages: {sum(data.map((d) => d.unknownCosts))}
              </p>
            </section>
          );
        })}
      </div>
    </Panel>
  );
}

export function ModelOperations({
  turns,
  include,
}: {
  turns: MeterTurn[];
  include: (m: ModelUsage) => boolean;
}) {
  const groups = group(
    turns.flatMap((row) =>
      row.models.filter(include).map((model) => ({ row, model })),
    ),
    ({ model }) => model.model,
  );
  return (
    <>
      <ServingProviders turns={turns} include={include} />
      <Panel title="Model cost and token details">
        <p className={note}>
          Latency covers the whole turn, including tool time, only when one
          model handled every recorded message. Mixed and last-model-only turns
          are excluded from latency. Totals combine provider costs, estimates
          and legacy amounts of unknown origin. Subscription coverage counts as
          zero incremental cost, not a bill.
        </p>
        {!groups.length && <p className={note}>No matching model activity.</p>}
        {groups.map(([name, entries]) => {
          const exclusive = entries.flatMap(({ row, model }) =>
            row.models.length === 1 &&
            model.messages !== null &&
            model.messages > 0
              ? [row]
              : [],
          );
          const tokenData = measure(entries, ({ model }) => tokens(model));
          const costData = measure(entries, ({ model }) => model.costUsd);
          return (
            <details className="min-w-0 rounded-lg border p-3" key={name}>
              <summary className="cursor-pointer break-words font-medium">
                {name} · {count(tokenData.value)} tokens ·{' '}
                {costData.value === null
                  ? 'Cost unavailable'
                  : price(costData.value)}
                {costData.value !== null &&
                costData.readings.length < entries.length
                  ? ' (partial)'
                  : ''}
              </summary>
              <div className={`mt-3 ${grid}`}>
                <Metric
                  label="Model tokens"
                  unit="model records"
                  data={{
                    ...tokenData,
                    readings: tokenData.readings.map(({ row, value }) => ({
                      row: row.row,
                      value,
                    })),
                  }}
                  format={amount}
                />
                <Metric
                  label="Model cost (USD)"
                  unit="model records"
                  data={{
                    ...costData,
                    readings: costData.readings.map(({ row, value }) => ({
                      row: row.row,
                      value,
                    })),
                  }}
                  format={price}
                />
                <Metric
                  label="Single-model duration p90"
                  data={measure(exclusive, (t) => t.durationMs, 'p90')}
                  format={seconds}
                />
                <Metric
                  label="Single-model first token p90"
                  data={measure(exclusive, (t) => t.firstTokenMs, 'p90')}
                  format={seconds}
                />
              </div>
            </details>
          );
        })}
      </Panel>
    </>
  );
}

function workerCost(records: ChildUsage[]) {
  const { readings, total, value } = measure(records, (c) => c.costUsd);
  return {
    value,
    covered: readings.length,
    total,
    estimates: readings.filter(({ row }) => row.costEstimated === true).length,
  };
}

function workerPrice(cost: ReturnType<typeof workerCost>) {
  if (cost.value === null) return 'Unavailable';
  const flags = [
    cost.covered < cost.total ? 'partial' : '',
    cost.estimates ? 'includes estimates' : '',
  ].filter(Boolean);
  return `${price(cost.value)}${flags.length ? ` (${flags.join(', ')})` : ''}`;
}

export function WorkerSpend({ records }: { records: ChildUsage[] }) {
  const cost = workerCost(records);
  function table(
    label: string,
    by: (record: ChildUsage) => string,
    unnamed?: string,
  ) {
    const rows = group(records, by)
      .map(([name, list]) => ({ name, ...workerCost(list) }))
      .sort(
        (a, b) =>
          (b.value ?? Number.NEGATIVE_INFINITY) -
            (a.value ?? Number.NEGATIVE_INFINITY) ||
          a.name.localeCompare(b.name),
      );
    return (
      <ReportTable
        title={`Worker spend by ${label.toLowerCase()}`}
        headers={[
          label,
          'Spend (USD)',
          'Children priced',
          'Estimated children',
        ]}
        rows={rows.map((row) => ({
          key: row.name,
          values: [
            row.name || unnamed || '—',
            row.value,
            row.covered,
            row.estimates,
          ],
          cells: {
            'Spend (USD)': workerPrice(row),
            'Children priced': `${count(row.covered)} of ${count(row.total)}`,
          },
        }))}
      />
    );
  }
  return (
    <Panel title="Worker spend (USD)">
      <p className={note}>
        Separate from coordinator cost. Spend sums the latest reported costs for
        the filtered children. Unmarked amounts may include catalog estimates
        and are not verified bills.
      </p>
      {records.length ? (
        <>
          <div className="rounded-lg border p-3">
            <p className="text-base font-semibold">{workerPrice(cost)}</p>
            <p className={note}>
              {count(cost.covered)} of {count(cost.total)} children priced ·{' '}
              {count(cost.estimates)} estimated
            </p>
          </div>
          <div className="grid min-w-0 gap-4 xl:grid-cols-2">
            {table('Named peer', (c) => c.agent ?? '', 'No named peer')}
            {table('Role', (c) => c.role)}
          </div>
        </>
      ) : (
        <p className={note}>No matching children to report spend for.</p>
      )}
    </Panel>
  );
}
