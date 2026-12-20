import {
  Activity,
  ArrowRight,
  Box,
  ChartColumn,
  CodeXml,
  Cpu,
  DollarSign,
  Download,
  GitFork,
  Layers,
  MemoryStick,
  RefreshCw,
  RotateCw,
  Timer,
  Users,
} from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { usePoll } from '../../poll.ts';
import { Button } from '../../ui/button.tsx';
import { ErrorState } from '../../ui/error-state.tsx';
import { Input } from '../../ui/input.tsx';
import { Page, PageHeader } from '../../ui/page.tsx';
import { Tabs } from '../../ui/tabs.tsx';
import {
  AgentOperations,
  ModelOperations,
  WorkerSpend,
} from './analytics-operations.tsx';
import { SubscriptionValue } from './analytics-subscription.tsx';
import {
  Chart,
  colors,
  compact,
  count,
  cpu,
  Dot,
  memory,
  Panel,
  percent,
  ReportTable,
  type Series,
  Stat,
  stamp,
  type Zoom,
} from './analytics-visuals.tsx';
import { WorkflowAnalytics } from './analytics-workflows.tsx';
import {
  type AnalyticsReport,
  analyticsCSV,
  type ChildUsage,
  group,
  HOUR,
  intervals,
  type MeterTurn,
  type ModelUsage,
  measure,
  measuredSum,
  modelTotals,
  type Period,
  provider,
  resources,
  type Summary,
  sum,
  summary,
  type ToolUsage,
  tokens,
  toolTotals,
  type WindowHours,
} from './lib/analytics.ts';
import { api } from './lib/api.ts';
import { formatBytes } from './lib/format-bytes.ts';

const tabs = [
  { id: 'overview', label: 'Overview', icon: <ChartColumn /> },
  { id: 'models', label: 'Models', icon: <Layers /> },
  { id: 'tools', label: 'Tool calls', icon: <CodeXml /> },
  { id: 'agents', label: 'Agents', icon: <Users /> },
  { id: 'children', label: 'Subagents', icon: <GitFork /> },
  { id: 'sandboxes', label: 'Sandboxes', icon: <Box /> },
];
const pair = 'grid items-start gap-4 xl:grid-cols-2';
const muted = 'text-xs leading-5 text-muted-foreground';
const link = 'inline-flex items-center gap-1 text-primary hover:underline';
const [purple, mint, gold, blue, rose] = colors;
const ratio = (n: number, d: number) => (d ? n / d : null);
const bytes = (n: number | null) => (n === null ? '—' : formatBytes(n));
type PlotProps = { periods: Period[]; zoom: Zoom };

function Filter({
  label,
  options,
  value,
  choose,
}: {
  label: string;
  options: string[];
  value: string;
  choose: (name: string) => void;
}) {
  const names = [...new Set(value ? [value, ...options] : options)].sort();
  return (
    <select
      aria-label={label}
      className="h-8 min-w-0 max-w-full rounded-lg border bg-card px-2 text-xs"
      value={value}
      onChange={(e) => choose(e.target.value)}
    >
      <option value="">{label}</option>
      {names.map((n) => (
        <option key={n}>{n}</option>
      ))}
    </select>
  );
}
function exportReport(turns: MeterTurn[], children: ChildUsage[]) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(
    new Blob([analyticsCSV(turns, children)], {
      type: 'text/csv;charset=utf-8',
    }),
  );
  a.download = 'crew-analytics.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
const dollars = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 4,
});
function spend(value: number | null) {
  return value === null
    ? '—'
    : value > 0 && value < 0.0001
      ? '< $0.0001'
      : dollars.format(value);
}
function performanceStats(turns: MeterTurn[]) {
  const cost = measure(turns, (t) => t.costUsd);
  const retries = measure(turns, (t) => t.retries);
  const duration = measure(turns, (t) => t.durationMs, 'p90').value;
  return {
    cost: cost.value,
    priced: cost.readings.length,
    retries: retries.value,
    tracked: retries.readings.length,
    seconds: duration === null ? null : duration / 1000,
  };
}
function Totals({
  records,
  s,
  periods,
  go,
}: {
  s: Summary;
  records: ChildUsage[];
  periods: Period[];
  go: (name: string) => void;
}) {
  const stats = useMemo(() => performanceStats(s.turns), [s.turns]);
  const trend = useMemo(
    () => periods.map((p) => performanceStats(p.turns)),
    [periods],
  );
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat
          title="Coordinator cost"
          icon={<DollarSign />}
          value={spend(stats.cost)}
          color={mint}
          note={`USD incl. estimates · ${stats.priced} of ${s.turns.length} turns priced`}
          values={trend.map((p) => p.cost)}
          onClick={() => go('agents')}
        />
        <Stat
          title="Turn duration · p90"
          icon={<Timer />}
          value={cpu(stats.seconds)}
          color={purple}
          note="Start to finish · coordinator"
          values={trend.map((p) => p.seconds)}
          onClick={() => go('agents')}
        />
        <Stat
          title="Model retries"
          icon={<RotateCw />}
          value={count(stats.retries)}
          color={gold}
          note={`${stats.tracked} of ${s.turns.length} turns tracked`}
          values={trend.map((p) => p.retries)}
          onClick={() => go('agents')}
        />
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 2xl:grid-cols-6">
        <Stat
          title="Memory · p90"
          icon={<MemoryStick />}
          value={memory(s.memory.p90)}
          color={rose}
          note={
            s.load.samples
              ? `${percent(s.load.p90)} of limit · p90`
              : `${s.memory.samples} turn-end samples`
          }
          values={periods.map((p) => p.memory.p90)}
          onClick={() => go('sandboxes')}
        />
        <Stat
          title="Sandbox CPU"
          icon={<Cpu />}
          value={cpu(s.cpu)}
          color={gold}
          note={`${count(s.cpuSamples)} turn samples`}
          values={periods.map((p) => p.cpu)}
          onClick={() => go('sandboxes')}
        />
        <Stat
          title="Total tokens"
          icon={<Layers />}
          value={compact(s.total)}
          color={purple}
          note={`${percent(ratio(s.cacheRead, s.total))} cache reads`}
          values={periods.map((p) => p.total)}
          onClick={() => go('models')}
        />
        <Stat
          title="Tool calls"
          icon={<CodeXml />}
          value={s.covered ? count(s.calls) : '—'}
          color={mint}
          note={
            s.covered !== s.turns.length
              ? `${s.covered} of ${s.turns.length} turns covered`
              : `${count(s.errors)} errors · ${percent(ratio(s.errors, s.calls))}`
          }
          values={periods.map((p) => (p.covered ? p.calls : null))}
          onClick={() => go('tools')}
        />
        <Stat
          title="Turns ended"
          icon={<Activity />}
          value={count(s.turns.length)}
          color={blue}
          note={`${count(s.turns.filter((t) => t.reason === 'end_turn').length)} normal ends`}
          values={periods.map((p) => p.turns.length)}
          onClick={() => go('agents')}
        />
        <Stat
          title="Subagents"
          icon={<GitFork />}
          value={records.length ? count(records.length) : '—'}
          color={colors[5]}
          note={
            records.length
              ? `${count(records.filter((c) => c.mode === 'background').length)} background`
              : 'No child records'
          }
          values={periods.map(
            (p) =>
              records.filter((c) => c.hour >= p.from && c.hour < p.to).length,
          )}
          onClick={() => go('children')}
        />
      </div>
    </>
  );
}
function modelRows(rows: ModelUsage[], by: (m: ModelUsage) => string) {
  return group(rows, by)
    .map(([name, list]) => ({ name, ...modelTotals(list) }))
    .sort((a, b) => b.total - a.total);
}
function TokenChart({
  periods,
  zoom,
  rows,
  by = 'model',
  include = () => true,
}: PlotProps & {
  rows: ModelUsage[];
  by?: string;
  include?: (m: ModelUsage) => boolean;
}) {
  const [cache, setCache] = useState(true);
  const groupKey = (m: ModelUsage) =>
    by === 'provider' ? provider(m.model) : m.model;
  const top = modelRows(rows, groupKey).map((r) => r.name);
  const keys = top.length > 5 ? [...top.slice(0, 4), 'Other'] : top;
  const series: Series[] =
    by === 'type'
      ? (['input', 'cacheRead', 'cacheWrite', 'output'] as const).map(
          (k, i) => ({
            label: ['Input', 'Cache reads', 'Cache writes', 'Output'][i]!,
            color: colors[i]!,
            value: (p) => sum(p.models.filter(include).map((m) => m[k])),
          }),
        )
      : keys.map((name, i) => ({
          label: name,
          color: colors[i]!,
          value: (p) =>
            sum(
              p.models
                .filter(
                  (m) =>
                    include(m) &&
                    (name === 'Other'
                      ? !keys.includes(groupKey(m))
                      : groupKey(m) === name),
                )
                .map((m) => tokens(m) - (cache ? 0 : m.cacheRead)),
            ),
        }));
  return (
    <Chart
      title={
        by !== 'type' && !cache
          ? `Excluding reads · ${compact(sum(rows.map((m) => tokens(m) - m.cacheRead)))}`
          : 'Token volume'
      }
      periods={periods}
      zoom={zoom}
      series={series}
      actions={
        by !== 'type' && (
          <label className={muted}>
            <input
              type="checkbox"
              className="mr-1.5 align-middle accent-primary"
              checked={cache}
              onChange={(e) => setCache(e.target.checked)}
            />
            Include cache reads
          </label>
        )
      }
    />
  );
}
function ToolMix({ s, open }: { s: Summary; open: () => void }) {
  function kind(t: ToolUsage) {
    if (t.name === 'bash') return 'Shell';
    if (['write', 'read', 'edit'].includes(t.name)) return 'File tools';
    if (t.name.startsWith('subagent_')) return 'Delegation';
    if (t.name.startsWith('kthx_')) return 'kthx';
    return 'Other';
  }
  const groups = group(s.tools, kind)
    .map(([name, items]) => ({ name, ...toolTotals(items) }))
    .sort((a, b) => b.calls - a.calls);
  let offset = 0;
  const stops = groups.map((g, i) => {
    const from = offset;
    offset += (g.calls / s.calls) * 100;
    return `${colors[i]} ${from}% ${offset}%`;
  });
  return (
    <Panel
      title="Tool mix"
      actions={
        <Button variant="link" size="xs" onClick={open}>
          Details
          <ArrowRight />
        </Button>
      }
      className="h-full"
    >
      {s.calls ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 sm:flex-row xl:flex-col">
          <div
            className="grid size-32 place-items-center rounded-full"
            style={{ background: `conic-gradient(${stops.join(',')})` }}
          >
            <div className="grid size-[106px] place-content-center rounded-full bg-card text-center">
              <strong className="text-xl">{count(s.calls)}</strong>
              <span className={muted}>calls</span>
            </div>
          </div>
          <div className="grid w-full gap-1.5 text-[13px]">
            {groups.map((g, i) => (
              <div key={g.name} className="flex items-center gap-2">
                <Dot color={colors[i]!} />
                <span className="flex-1">{g.name}</span>
                {count(g.calls)}
                <span className="w-14 text-right text-muted-foreground">
                  {percent(g.calls / s.calls)}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <p className={muted}>
          {s.covered
            ? 'No calls on covered turns.'
            : 'No detailed tool records yet.'}
        </p>
      )}
    </Panel>
  );
}
function ModelsTable({
  models,
  select,
  overview = false,
  providers = false,
}: {
  models: ModelUsage[];
  select: (name: string) => void;
  overview?: boolean;
  providers?: boolean;
}) {
  const rows = modelRows(models, (m) =>
    providers ? provider(m.model) : m.model,
  );
  const total = sum(rows.map((r) => r.total));
  const label = providers ? 'Provider' : 'Model';
  return (
    <ReportTable
      title={overview ? 'Top models' : providers ? 'Providers' : 'Models'}
      headers={[
        label,
        'Tokens',
        'Share',
        'Cache hit',
        ...(overview
          ? []
          : ['Input', 'Cache reads', 'Cache writes', 'Output', 'Messages']),
      ]}
      rows={rows.slice(0, overview ? 5 : undefined).map((r, i) => ({
        key: r.name,
        values: [
          r.name,
          r.total,
          ratio(r.total, total),
          r.cacheHit,
          r.input,
          r.cacheRead,
          r.cacheWrite,
          r.output,
          r.messages,
        ],
        cells: {
          [label]: (
            <button
              type="button"
              className={link}
              onClick={() => select(r.name)}
            >
              {overview && <Dot color={colors[i]!} />}
              {r.name}
            </button>
          ),
          Tokens: overview ? compact(r.total) : count(r.total),
          Share: percent(ratio(r.total, total)),
          'Cache hit': percent(r.cacheHit),
        },
      }))}
    />
  );
}
function ModelFilters({
  rows,
  model,
  company,
  setModel,
  changeProvider,
}: {
  rows: ModelUsage[];
  model: string;
  company: string;
  setModel: (name: string) => void;
  changeProvider: (name: string) => void;
}) {
  return (
    <div className="flex min-w-0 flex-wrap gap-2">
      <Filter
        label="All providers"
        options={rows.map((m) => provider(m.model))}
        value={company}
        choose={changeProvider}
      />
      <Filter
        label="All models"
        options={rows
          .filter((m) => !company || provider(m.model) === company)
          .map((m) => m.model)}
        value={model}
        choose={setModel}
      />
    </div>
  );
}
function Models({
  rows,
  include,
  setSelected,
  changeProvider,
  filters,
  ...plot
}: PlotProps & {
  rows: ModelUsage[];
  include: (m: ModelUsage) => boolean;
  setSelected: (m: string) => void;
  changeProvider: (p: string) => void;
  filters: ReactNode;
}) {
  const [by, setBy] = useState('model');
  const list = rows.filter(include);
  const t = modelTotals(list);
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {filters}
        <Tabs
          label="Group token volume"
          variant="pill"
          current={by}
          onSelect={setBy}
          items={[
            { id: 'model', label: 'Model' },
            { id: 'provider', label: 'Provider' },
            { id: 'type', label: 'Token type' },
          ]}
        />
      </div>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {(
          [
            ['Input', t.input],
            ['Cache reads', t.cacheRead],
            ['Cache writes', t.cacheWrite],
            ['Output', t.output],
          ] as const
        ).map(([label, n], i) => (
          <Stat
            key={label}
            title={label}
            icon={<Layers />}
            color={colors[i]!}
            value={compact(n)}
            note={`${percent(ratio(n, t.total))} of selected tokens`}
          />
        ))}
      </div>
      <TokenChart {...plot} rows={list} include={include} by={by} />
      <ModelsTable models={list} select={setSelected} />
      <ModelsTable models={list} providers select={changeProvider} />
      <ModelOperations
        turns={plot.periods.flatMap((p) => p.turns)}
        include={include}
      />
      <p className={muted}>
        Model filters apply to this breakdown and subscription estimates. Cache
        hit is the share of prompt tokens read from cache, excluding output. A
        dash means the message count is unavailable for part or all of the
        range.
      </p>
    </>
  );
}
function ToolTable({
  tools,
  title,
  by,
  brief = false,
  errors = false,
  inspect,
}: {
  tools: ToolUsage[];
  title: string;
  by: (r: ToolUsage) => string;
  brief?: boolean;
  errors?: boolean;
  inspect?: (name: string) => void;
}) {
  const rows = group(tools, by)
    .map(([name, list]) => ({ name, ...toolTotals(list) }))
    .filter((r) => !errors || r.errors > 0)
    .sort((a, b) => b.calls - a.calls);
  return (
    <ReportTable
      title={title}
      headers={[
        'Name',
        'Calls',
        'Errors',
        'Error rate',
        ...(brief ? [] : ['Result chars']),
      ]}
      rows={rows.slice(0, brief ? 5 : undefined).map((r) => ({
        key: r.name,
        values: [r.name, r.calls, r.errors, r.errors / r.calls, r.chars],
        cells: {
          Name: inspect ? (
            <button
              type="button"
              className={link}
              onClick={() => inspect(r.name)}
            >
              {r.name}
            </button>
          ) : (
            r.name
          ),
          'Error rate': percent(r.errors / r.calls),
        },
      }))}
    />
  );
}
function Tools({
  s,
  tool,
  setTool,
  ...plot
}: PlotProps & { s: Summary; tool: string; setTool: (name: string) => void }) {
  const [find, setFind] = useState('');
  const [errors, setErrors] = useState(false);
  const matches = (t: ToolUsage) =>
    (!tool || tool === t.name) &&
    `${t.name} ${t.category}`.toLowerCase().includes(find.toLowerCase().trim());
  const list = s.tools.filter(matches);
  const totals = toolTotals(list);
  const pairs = group(
    list.filter((t) => !!t.candidate),
    (t) => t.candidate!,
  );
  return (
    <>
      <Chart
        zoom={plot.zoom}
        periods={plot.periods.map((p) => ({
          ...p,
          ...toolTotals(p.tools.filter(matches)),
        }))}
        title="Call outcomes"
        actions={
          s.covered > 0 && (
            <span className={muted}>
              {count(totals.calls)} calls ·{' '}
              {percent(ratio(totals.errors, totals.calls))} errors
            </span>
          )
        }
        series={[
          {
            label: 'OK',
            color: mint,
            value: (p) => (p.covered ? p.calls - p.errors : null),
          },
          {
            label: 'Errors',
            color: rose,
            value: (p) => (p.covered ? p.errors : null),
          },
        ]}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Filter
          label="All tools"
          options={s.tools.map((t) => t.name)}
          value={tool}
          choose={setTool}
        />
        <Input
          className="max-w-xs"
          aria-label="Find a tool or category"
          placeholder="Find a tool or category…"
          value={find}
          onChange={(e) => setFind(e.target.value)}
        />
        <label className={muted}>
          <input
            type="checkbox"
            checked={errors}
            onChange={(e) => setErrors(e.target.checked)}
          />{' '}
          Only rows with errors
        </label>
      </div>
      <ToolTable
        tools={list}
        title="Structured calls"
        inspect={setTool}
        by={(t) => t.name}
        errors={errors}
      />
      <div className={pair}>
        <ToolTable
          tools={list}
          title="Command categories"
          by={(t) => (t.category === 'other' ? t.name : t.category)}
          errors={errors}
        />
        <div className="grid min-w-0 gap-3">
          <ReportTable
            title="Workflow candidates"
            headers={['Workflow', 'Adjacent pairs']}
            rows={pairs.map(([key, tools]) => ({
              key,
              values: [key, toolTotals(tools).calls],
            }))}
          />
          <p className={muted}>
            Consecutive calls that might fit one workflow, by matching second
            call. Pairs can overlap and are not measured savings.
          </p>
        </div>
      </div>
      <p className={muted}>
        Completed tool executions only. Missing outcomes count as errors. Shell
        categories use the first recognized command. Result length counts
        characters, not tokens.
      </p>
    </>
  );
}
function Children({ records: children }: { records: ChildUsage[] }) {
  const [role, setRole] = useState('');
  const [mode, setMode] = useState('');
  const filtered = children.filter(
    (c) => (!role || c.role === role) && (!mode || c.mode === mode),
  );
  function table(
    key: 'role' | 'model' | 'isolation' | 'status',
    title: string,
  ) {
    return (
      <ReportTable
        title={title}
        headers={['Group', 'Children', 'Turns', 'Tool calls', 'Tokens']}
        rows={group(filtered, (c) => c[key]).map(([name, rows]) => ({
          key: name,
          values: [
            name,
            rows.length,
            sum(rows.map((c) => c.turns)),
            sum(rows.map((c) => c.toolCount)),
            measuredSum(rows.map((c) => c.totalTokens)),
          ],
        }))}
      />
    );
  }
  return (
    <>
      <p className={muted}>
        Latest cumulative totals for observed children created in this window,
        grouped under the parent profile. Running children can still be
        reporting. Child usage is separate from parent calls and tokens.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Filter
          label="All roles"
          value={role}
          options={children.map((c) => c.role)}
          choose={setRole}
        />
        <Filter
          label="All modes"
          value={mode}
          options={children.map((c) => c.mode)}
          choose={setMode}
        />
        <span className={muted}>
          {filtered.length
            ? `${filtered.length} children`
            : 'No matching child records'}{' '}
          · {filtered.filter((c) => c.mode === 'background').length} background
          · {filtered.filter((c) => c.totalTokens !== null).length} with token
          totals
        </span>
      </div>
      <div className={pair}>
        {table('role', 'By role')}
        {table('status', 'By status')}
        {table('model', 'Child models')}
        {table('isolation', 'By isolation')}
      </div>
      <WorkerSpend records={filtered} />
    </>
  );
}
function AgentTable({
  turns,
  select,
}: {
  turns: MeterTurn[];
  select: (name: string) => void;
}) {
  const profiles = group(turns, (t) => t.profile)
    .map(([name, list]) => ({
      name,
      ...summary(list),
      ops: performanceStats(list),
    }))
    .sort((a, b) => b.total - a.total);
  return (
    <ReportTable
      title="Agent profiles"
      headers={[
        'Agent',
        'Turns',
        'Tokens',
        'Cost (USD)',
        'Duration p90',
        'Retries',
        'Tool errors',
        'Calls',
        'Memory p90',
        'Limit p90',
        'CPU time',
        'Samples',
      ]}
      rows={profiles.map((s) => ({
        key: s.name,
        values: [
          s.name,
          s.turns.length,
          s.total,
          s.ops.cost,
          s.ops.seconds,
          s.ops.retries,
          s.covered ? s.errors : null,
          s.covered ? s.calls : null,
          s.memory.p90,
          s.load.p90,
          s.cpu,
          s.memory.samples,
        ],
        cells: {
          Agent: (
            <button
              className={link}
              type="button"
              onClick={() => select(s.name)}
            >
              {s.name}
              <ArrowRight size={13} />
            </button>
          ),
          'Cost (USD)':
            spend(s.ops.cost) +
            (s.ops.priced && s.ops.priced < s.turns.length ? ' (partial)' : ''),
          'Duration p90': cpu(s.ops.seconds),
          Retries:
            count(s.ops.retries) +
            (s.ops.tracked && s.ops.tracked < s.turns.length
              ? ' (partial)'
              : ''),
          'Tool errors': s.covered
            ? count(s.errors) + (s.covered < s.turns.length ? ' (partial)' : '')
            : '—',
          'Memory p90': memory(s.memory.p90),
          'Limit p90': percent(s.load.p90),
          'CPU time': cpu(s.cpu),
        },
      }))}
    />
  );
}
function Agents({
  s,
  select,
  ...plot
}: PlotProps & { s: Summary; select: (name: string) => void }) {
  const success = (t: MeterTurn) => t.reason === 'end_turn';
  const reasons = group(s.turns, (t) => t.reason);
  return (
    <>
      <div className={pair}>
        <Chart
          {...plot}
          title="Turn outcomes"
          series={[
            {
              label: 'Normal end',
              value: (p) => p.turns.filter(success).length,
              color: mint,
            },
            {
              label: 'Other outcomes',
              value: (p) => p.turns.filter((t) => !success(t)).length,
              color: gold,
            },
          ]}
        />
        <ReportTable
          title="Stop reasons"
          headers={[
            'Reason',
            'Turns',
            'Share',
            'Avg. duration',
            'Avg. first token',
          ]}
          rows={reasons.map(([key, turns]) => {
            const first = turns.flatMap((t) =>
              t.firstTokenMs === null ? [] : [t.firstTokenMs],
            );
            const wait = first.length ? sum(first) / first.length / 1000 : null;
            const duration =
              sum(turns.map((t) => t.durationMs)) / turns.length / 1000;
            return {
              key,
              values: [
                key,
                turns.length,
                turns.length / s.turns.length,
                duration,
                wait,
              ],
              cells: {
                Share: percent(turns.length / s.turns.length),
                'Avg. duration': cpu(duration),
                'Avg. first token': cpu(wait),
              },
            };
          })}
        />
      </div>
      <AgentTable turns={s.turns} select={select} />
    </>
  );
}
function Sandboxes({
  s,
  select,
  ...plot
}: PlotProps & { s: Summary; select: (name: string) => void }) {
  const [unit, setUnit] = useState(s.load.samples ? 'limit' : 'bytes');
  const load = unit === 'limit';
  const leases = s.turns.filter((t) =>
    ['spare', 'fresh', 'reused'].includes(t.source),
  );
  const series: Series[] = [
    {
      label: 'p90 at turn end',
      color: rose,
      value: (p) => (load ? p.load.p90 : p.memory.p90),
    },
  ];
  const memoryRows = [
    ['At turn end', s.memory],
    ['Memory limit', s.limits],
    ['Share of limit', s.load],
    ['Worker lifetime peak', s.peak],
  ] as const;
  return (
    <>
      <div className="grid gap-4 lg:grid-cols-2">
        <Chart
          {...plot}
          title="Memory utilization"
          series={series}
          maximum={load ? 1 : undefined}
          format={load ? percent : memory}
          actions={
            <Tabs
              label="Memory unit"
              variant="pill"
              items={[
                { id: 'bytes', label: 'Bytes' },
                { id: 'limit', label: '% of limit' },
              ]}
              current={unit}
              onSelect={setUnit}
            />
          }
        />
        <Chart
          {...plot}
          title="CPU time"
          series={[
            { label: 'Total CPU seconds', color: gold, value: (p) => p.cpu },
          ]}
          format={cpu}
        />
      </div>
      <ReportTable
        title="Memory pressure"
        headers={['Measurement', 'Samples', 'Median', 'p90', 'Max']}
        rows={memoryRows.map(([key, v]) => {
          const format = v === s.load ? percent : memory;
          return {
            key,
            values: [key, v.samples, v.p50, v.p90, v.max],
            cells: {
              Median: format(v.p50),
              p90: format(v.p90),
              Max: format(v.max),
            },
          };
        })}
      />
      <p className={muted}>
        {s.load.samples
          ? `${s.high} of ${s.load.samples} samples used at least 80% of their memory limit.`
          : 'No matched memory limits in this window.'}{' '}
        Utilization compares each turn-end reading with its own worker limit
        before ranking. A reused worker’s lifetime peak may predate the turn.
        Missing readings are excluded.{' '}
        {s.inferred > 0 &&
          `For ${count(s.inferred)} older samples the limit comes from the matching worker shape.`}
      </p>
      <div className={pair}>
        <ReportTable
          title="Worker sources"
          headers={['Source', 'Turns', 'Memory p90', 'CPU time']}
          rows={group(s.turns, (t) => t.source).map(([key, turns]) => {
            const r = resources(turns);
            return {
              key,
              values: [key, turns.length, r.memory.p90, r.cpu],
              cells: {
                'Memory p90': memory(r.memory.p90),
                'CPU time': cpu(r.cpu),
              },
            };
          })}
        />
        <Panel title="Worker reuse and I/O">
          <div className="grid grid-cols-2 gap-4">
            {[
              [
                'Reuse rate',
                percent(
                  ratio(
                    leases.filter((t) => t.source === 'reused').length,
                    leases.length,
                  ),
                ),
              ],
              ['Worker turns', count(leases.length)],
              ['Network received', bytes(s.rx)],
              ['Network sent', bytes(s.tx)],
              ['Disk reads', bytes(s.read)],
              ['Disk writes', bytes(s.write)],
            ].map(([title, value]) => (
              <div key={title}>
                <p className={muted}>{title}</p>
                <strong className="text-lg font-medium">{value}</strong>
              </div>
            ))}
          </div>
        </Panel>
      </div>
      <AgentTable turns={s.turns} select={select} />
    </>
  );
}
function PeriodTable({ periods, zoom }: PlotProps) {
  return (
    <ReportTable
      title="Usage by period · UTC"
      headers={[
        'Start',
        'Tokens',
        'Excl. reads',
        'Calls',
        'Errors',
        'Turns',
        'Memory p90',
        'CPU time',
      ]}
      rows={[...periods].reverse().map((p) => ({
        key: String(p.from),
        values: [
          p.from,
          p.total,
          p.total - p.cacheRead,
          p.covered ? p.calls : null,
          p.covered ? p.errors : null,
          p.turns.length,
          p.memory.p90,
          p.cpu,
        ],
        cells: {
          Start: (
            <button
              className={link}
              type="button"
              onClick={() => zoom({ from: p.from, to: p.to })}
            >
              {stamp(p.from)}
              <ArrowRight size={13} />
            </button>
          ),
          'Memory p90': memory(p.memory.p90),
          'CPU time': cpu(p.cpu),
        },
      }))}
    />
  );
}

const hourInput = (at: number) => new Date(at).toISOString().slice(0, 16);
function TimeSelector({
  bounds,
  range,
  zoom,
}: {
  bounds: WindowHours;
  range: WindowHours;
  zoom: Zoom;
}) {
  const [invalid, setInvalid] = useState(false);
  return (
    <details className={muted}>
      <summary className="cursor-pointer">Custom hours · UTC</summary>
      <form
        className="mt-2 flex flex-wrap items-end gap-2"
        key={`${range.from}-${range.to}`}
        onSubmit={(e) => {
          e.preventDefault();
          const values = new FormData(e.currentTarget);
          const from = Date.parse(`${values.get('from')}Z`);
          const to = Date.parse(`${values.get('to')}Z`);
          const ok =
            from >= bounds.from &&
            to <= bounds.to &&
            to > from &&
            from % HOUR === 0 &&
            to % HOUR === 0;
          setInvalid(!ok);
          if (ok) zoom({ from, to });
        }}
      >
        {(['from', 'to'] as const).map((k) => (
          <label key={k} htmlFor={`usage-${k}`}>
            {k === 'from' ? 'From' : 'Until (exclusive)'}
            <Input
              type="datetime-local"
              id={`usage-${k}`}
              name={k}
              step={3600}
              min={hourInput(bounds.from)}
              max={hourInput(bounds.to)}
              defaultValue={hourInput(range[k])}
              required
            />
          </label>
        ))}
        <Button size="sm">Apply</Button>
        {invalid && <span role="alert">Choose a later end hour.</span>}
      </form>
    </details>
  );
}
export function AnalyticsDashboard({ report }: { report: AnalyticsReport }) {
  const [tab, go] = useState('overview');
  const [profile, setProfile] = useState('');
  const [model, setModel] = useState('');
  const [company, setCompany] = useState('');
  const [tool, setTool] = useState('');
  const [zoomed, zoom] = useState<WindowHours | null>(null);
  const bounds = {
    from: report.from,
    to: Math.floor(report.to / HOUR) * HOUR + HOUR,
  };
  const range = zoomed && zoomed.from >= bounds.from ? zoomed : bounds;
  const data = useMemo(() => {
    const fits = (t: MeterTurn | ChildUsage) =>
      t.hour >= range.from &&
      t.hour < range.to &&
      (!profile || profile === t.profile);
    const turns = report.turns.filter(fits);
    return {
      s: summary(turns),
      children: report.children.filter(fits),
      periods: intervals(turns, range),
    };
  }, [report, profile, range.from, range.to]);
  const { s, children, periods } = data;
  const plot = { periods, zoom };
  function choose(p: string) {
    setProfile(p);
    setTool('');
    changeProvider('');
  }
  function changeProvider(p: string) {
    setCompany(p);
    setModel('');
  }
  const include = (m: ModelUsage) =>
    (!company || provider(m.model) === company) &&
    (!model || m.model === model);
  const filters = (
    <ModelFilters
      rows={s.models}
      model={model}
      company={company}
      setModel={setModel}
      changeProvider={changeProvider}
    />
  );
  const subscription = (overview: boolean) => (
    <SubscriptionValue
      turns={s.turns}
      range={range}
      include={include}
      zoom={zoom}
      actions={overview ? filters : undefined}
    />
  );
  function inspect(p: string) {
    choose(p);
    go('models');
  }
  return (
    <div className="flex min-w-0 flex-col gap-5 tabular-nums">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Filter
            label="All profiles"
            options={[...report.turns, ...report.children].map(
              (t) => t.profile,
            )}
            value={profile}
            choose={choose}
          />
          <span className={muted}>
            {stamp(range.from)} – {stamp(Math.min(range.to, report.to))} UTC
          </span>
          {zoomed && (
            <Button variant="link" onClick={() => zoom(null)}>
              Reset zoom
            </Button>
          )}
        </div>
        <Button
          variant="outline"
          disabled={!s.turns.length && !children.length}
          onClick={() => exportReport(s.turns, children)}
        >
          <Download />
          Export CSV
        </Button>
      </div>
      <TimeSelector bounds={bounds} range={range} zoom={zoom} />
      <Tabs
        label="Analytics"
        current={tab}
        items={tabs}
        onSelect={go}
        className="gap-x-4 gap-y-2 [&_svg]:size-4"
      />
      {tab === 'children' ? (
        <Children records={children} />
      ) : !s.turns.length ? (
        <>
          <p role="status">No metered turns in this range.</p>
          {(tab === 'overview' || tab === 'models') && subscription(true)}
        </>
      ) : (
        <>
          <Totals s={s} periods={periods} go={go} records={children} />
          {s.covered < s.turns.length && (
            <p className={muted}>
              Detailed calls cover {s.covered} of {s.turns.length} turns. Older
              records have no execution counts and assign tokens to the turn’s
              last model.
            </p>
          )}
          {tab === 'overview' && (
            <>
              <div className="grid gap-4 xl:grid-cols-[minmax(0,1.85fr)_minmax(0,1fr)]">
                <TokenChart {...plot} rows={s.models} />
                <ToolMix s={s} open={() => go('tools')} />
              </div>
              <div className={pair}>
                <ModelsTable
                  models={s.models}
                  overview
                  select={(m) => {
                    setCompany('');
                    setModel(m);
                    go('models');
                  }}
                />
                <ToolTable
                  title="Tool performance"
                  inspect={(name) => {
                    setTool(name);
                    go('tools');
                  }}
                  tools={s.tools}
                  by={(r) => r.name}
                  brief
                />
              </div>
              {subscription(true)}
              <PeriodTable
                periods={intervals(
                  s.turns,
                  range,
                  range.to - range.from > 48 * HOUR ? 24 : 4,
                )}
                zoom={zoom}
              />
            </>
          )}
          {tab === 'models' && (
            <>
              <Models
                key={profile}
                rows={s.models}
                {...plot}
                include={include}
                setSelected={setModel}
                changeProvider={changeProvider}
                filters={filters}
              />
              {subscription(false)}
            </>
          )}
          {tab === 'agents' && <Agents {...plot} s={s} select={inspect} />}
          {tab === 'tools' && (
            <Tools {...plot} s={s} tool={tool} setTool={setTool} />
          )}
          {tab === 'sandboxes' && (
            <Sandboxes {...plot} s={s} select={inspect} />
          )}
        </>
      )}
      {tab === 'agents' && (
        <AgentOperations
          turns={s.turns}
          reportTurns={report.turns}
          childRecords={children}
          range={range}
        />
      )}
      <p className={muted}>
        Select a bar to zoom. Turns are grouped by start hour, including the
        current partial hour. CPU is consumed time, memory is sampled at turn
        end. CSV includes the selected hours and profiles across all tabs. No
        prompts, commands or tool output.
      </p>
    </div>
  );
}

export function AnalyticsScreen({
  admin,
  workflowOperator = false,
}: {
  admin: boolean;
  workflowOperator?: boolean;
}) {
  const [section, setSection] = useState('usage');
  const workflows = admin && workflowOperator && section === 'workflows';
  const [days, setDays] = useState(3);
  const [refresh, reload] = useState(0);
  const [report, setReport] = useState<AnalyticsReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  usePoll(
    async (signal) => {
      if (!admin || workflows) return;
      try {
        const next = await api.analytics(days);
        if (signal.aborted) return;
        setReport(next);
        setError(null);
      } catch (reason) {
        if (!signal.aborted) {
          setReport(null);
          setError(
            reason instanceof Error ? reason.message : 'Crew did not respond',
          );
        }
      }
    },
    admin && !workflows ? 60000 : null,
    [admin, days, refresh, workflows],
  );
  const retry = () => reload((t) => t + 1);
  return (
    <Page>
      <PageHeader
        eyebrow="Crew"
        title="Analytics"
        description="Agent usage and workflow performance · refreshes every minute"
        actions={
          admin && (
            <>
              <Tabs
                label="Report window"
                variant="pill"
                items={[1, 3, 7, 30].map((n) => ({
                  id: String(n),
                  label: n === 1 ? '24h' : `${n}d`,
                }))}
                current={String(days)}
                onSelect={(id) => {
                  if (Number(id) === days) return;
                  setDays(Number(id));
                  setReport(null);
                  setError(null);
                }}
              />
              <Button
                aria-label="Refresh analytics"
                size="icon"
                variant="outline"
                onClick={retry}
              >
                <RefreshCw />
              </Button>
            </>
          )
        }
      />
      {admin && workflowOperator && (
        <Tabs
          label="Analytics section"
          current={section}
          onSelect={setSection}
          items={[
            { id: 'usage', label: 'Agent usage' },
            { id: 'workflows', label: 'Workflows' },
          ]}
        />
      )}
      {!admin ? (
        <ErrorState
          title="Crew admin access required"
          message="Only admins can see swarm usage."
        />
      ) : workflows ? (
        <WorkflowAnalytics
          key={days}
          days={days}
          refresh={refresh}
          retry={retry}
        />
      ) : error ? (
        <ErrorState
          title="Could not load analytics"
          message={error}
          onRetry={retry}
        />
      ) : report ? (
        <AnalyticsDashboard report={report} />
      ) : (
        <p role="status">Loading usage…</p>
      )}
    </Page>
  );
}
