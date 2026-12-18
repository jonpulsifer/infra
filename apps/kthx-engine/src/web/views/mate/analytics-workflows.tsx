import { useState } from 'react';
import { usePoll } from '../../poll.ts';
import { Button } from '../../ui/button.tsx';
import { ErrorState } from '../../ui/error-state.tsx';
import { Panel, ReportTable } from './analytics-visuals.tsx';
import type {
  WorkflowAnalyticsReport as Report,
  WorkflowSummary as Summary,
  WorkflowAnalyticsTrace as Trace,
} from './lib/workflow-analytics.ts';
import { workflowRequest } from './lib/workflow-console.ts';

const unknown = 'Unknown';
const muted = 'text-xs leading-5 text-muted-foreground';
const money = (v: number | null) =>
  v === null
    ? unknown
    : v > 0 && v < 0.0001
      ? '< $0.0001'
      : `$${v.toLocaleString('en-US', { maximumFractionDigits: 4, minimumFractionDigits: 2 })}`;
const duration = (ms: number | null) =>
  ms === null
    ? unknown
    : `${(ms / 1000).toLocaleString('en-US', { maximumFractionDigits: 3 })} s`;
const timestamp = (value: string) =>
  new Date(value)
    .toISOString()
    .replace('T', ' ')
    .replace(/\.\d+Z$/, ' UTC');
const coverage = (value: string, n: number, all: number) =>
  `${value} (${n}/${all})`;
const cost = (
  row: Summary | Report['steps'][number] | Report['attribution'][number],
  kind: 'reported' | 'estimated' | 'equivalent',
) => coverage(money(row[kind].value), row[kind].samples, row.attempts);

function Executions({
  runs,
  inspect,
}: {
  runs: Report['runs'];
  inspect: (id: string) => void;
}) {
  return (
    <ReportTable
      title="Executions"
      headers={['Workflow', 'Started', 'Status', 'Run ID']}
      rows={runs.map((r) => ({
        key: r.id,
        values: [
          `${r.name} v${r.version}`,
          timestamp(r.startedAt),
          r.status,
          r.id,
        ],
        cells: {
          Workflow: (
            <Button
              size="xs"
              variant="link"
              onClick={() => inspect(r.id)}
              aria-label={`Inspect ${r.name} run ${r.id}`}
            >
              {r.name} v{r.version}
            </Button>
          ),
        },
      }))}
    />
  );
}

type DrillDown = (label: string, ids: string[]) => React.ReactNode;
function Outcomes({
  drill,
  title,
  label,
  rows,
}: {
  drill: DrillDown;
  title: string;
  label: string;
  rows: { name: string; summary: Summary }[];
}) {
  return (
    <ReportTable
      title={title}
      headers={[
        label,
        'Runs',
        'Completed',
        'Completed share of terminal',
        'Failed',
        'Open',
        'Retries',
        'Terminal p90',
        'Reported USD',
        'Estimated USD',
        'Subscription API equivalent (USD)',
        'Known reported / completion',
        'Known estimates / completion',
        'API equivalent / completion',
      ]}
      rows={rows.map(({ name, summary: s }) => ({
        key: name,
        values: [
          name,
          s.runs,
          s.completed,
          s.terminalCompletionRate,
          s.failed,
          s.open,
          s.retries,
          s.duration.p90Ms,
          s.reported.value,
          s.estimated.value,
          s.equivalent.value,
          s.reportedPerCompletion,
          s.estimatedPerCompletion,
          s.equivalentPerCompletion,
        ],
        cells: {
          [label]: drill(name, s.runIds),
          'Completed share of terminal':
            s.terminalCompletionRate === null
              ? unknown
              : s.terminalCompletionRate.toLocaleString('en-US', {
                  style: 'percent',
                  maximumFractionDigits: 1,
                }),
          'Terminal p90': coverage(
            duration(s.duration.p90Ms),
            s.duration.samples,
            s.completed + s.failed,
          ),
          'Reported USD': cost(s, 'reported'),
          'Estimated USD': cost(s, 'estimated'),
          'Subscription API equivalent (USD)': cost(s, 'equivalent'),
          'Known reported / completion': money(s.reportedPerCompletion),
          'Known estimates / completion': money(s.estimatedPerCompletion),
          'API equivalent / completion': money(s.equivalentPerCompletion),
        },
      }))}
    />
  );
}

function ExecutionTrace({
  id,
  refresh,
  close,
}: {
  id: string;
  refresh: number;
  close: () => void;
}) {
  const [trace, setTrace] = useState<Trace | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  usePoll(
    async (signal) => {
      try {
        const data = await workflowRequest<Trace>(
          `/analytics/runs/${encodeURIComponent(id)}`,
          undefined,
          signal,
        );
        if (!signal.aborted) {
          setTrace(data);
          setError(false);
        }
      } catch {
        if (!signal.aborted) {
          setTrace(null);
          setError(true);
        }
      }
    },
    60000,
    [id, refresh, retry],
  );
  return (
    <Panel
      title="Execution trace"
      actions={
        <Button size="sm" variant="outline" onClick={close}>
          Close trace
        </Button>
      }
    >
      {error ? (
        <ErrorState
          title="Could not load workflow trace"
          message="This run may be unavailable."
          onRetry={() => setRetry((n) => n + 1)}
        />
      ) : !trace ? (
        <p role="status">Loading workflow trace…</p>
      ) : (
        <>
          <p>
            {trace.name} v{trace.version} · {trace.status} · {trace.id}
          </p>
          <ReportTable
            title="Ledger timeline"
            headers={['At (UTC)', 'Step', 'Event', 'Next step', 'Status']}
            rows={trace.events.map((e, i) => ({
              key: String(i),
              values: [timestamp(e.at), e.node, e.event, e.target, e.status],
            }))}
          />
          <ReportTable
            title="Attempt details"
            headers={[
              'Step',
              'Attempt',
              'Started',
              'Finished',
              'Outcome',
              'Agent handler',
              'Model',
              'Tokens',
              'USD',
              'Subscription API equivalent (USD)',
              'Cost source',
              'Scheduled retry delay',
            ]}
            rows={trace.attempts.map((a) => ({
              key: `${a.node}:${a.number}`,
              values: [
                a.node,
                a.number,
                timestamp(a.startedAt),
                a.finishedAt ? timestamp(a.finishedAt) : 'Unfinished',
                a.outcome ?? unknown,
                a.kind === 'agent' ? (a.handler ?? unknown) : 'Not an agent',
                a.kind === 'agent' ? (a.model ?? unknown) : 'Not applicable',
                a.totalTokens ?? unknown,
                money(a.costUsd),
                money(a.apiEquivalentUsd),
                a.costEstimated === null
                  ? unknown
                  : a.costEstimated
                    ? 'Estimated'
                    : 'Provider-reported',
                a.retryDelayMs === null ? null : duration(a.retryDelayMs),
              ],
            }))}
          />
          <ReportTable
            title="Human waits"
            headers={['Step', 'Entered', 'Signaled', 'Wait']}
            rows={trace.waits.map((w) => ({
              key: w.node,
              values: [
                w.node,
                timestamp(w.enteredAt),
                w.signaledAt ? timestamp(w.signaledAt) : 'Pending',
                duration(w.waitMs),
              ],
            }))}
          />
        </>
      )}
    </Panel>
  );
}

export function WorkflowReportView({
  report,
  inspect,
}: {
  report: Report;
  inspect: (id: string) => void;
}) {
  const approvals = report.approvals;
  const [cohort, select] = useState<{ label: string; ids: Set<string> } | null>(
    null,
  );
  const drill: DrillDown = (label, ids) =>
    ids.length ? (
      <Button
        variant="link"
        size="xs"
        aria-label={`Show executions for ${label}`}
        onClick={() => select({ label, ids: new Set(ids) })}
      >
        {label}
      </Button>
    ) : (
      label
    );
  if (cohort)
    return (
      <div className="grid min-w-0 gap-3">
        <div>
          <Button variant="outline" size="sm" onClick={() => select(null)}>
            Back to metrics
          </Button>{' '}
          {cohort.label} · selected executions in this window
        </div>
        <Executions
          runs={report.runs.filter((r) => cohort.ids.has(r.id))}
          inspect={inspect}
        />
      </div>
    );
  return (
    <div className="grid min-w-0 gap-5 tabular-nums">
      <p className={muted}>
        Own ledger runs started from {timestamp(report.from)} to{' '}
        {timestamp(report.to)} (exclusive).{' '}
        {report.truncated
          ? `Limited to the latest ${report.limit} runs; all metrics are partial.`
          : `${report.runs.length} runs in the window.`}{' '}
        No run inputs, outputs, or evidence are included.
      </p>
      <Outcomes
        drill={drill}
        title="Workflow overview"
        label="Cohort"
        rows={[{ name: 'All workflows', summary: report.overview }]}
      />
      <p className={muted}>
        Completion means the ledger reached a terminal edge, not that a business
        goal was verified. Cost coverage is priced attempts / all attempts;
        provider-reported and estimated USD are separate and exclude unpriced
        work. Subscription API equivalents use catalog rates, not bills or
        savings. Cost per completion divides all observed spend in each category
        (including failed and open runs) by completed runs in the same cohort.
        It is not a fully loaded cost.
      </p>
      <Outcomes
        drill={drill}
        title="Daily trends by start · UTC"
        label="Day"
        rows={report.trends.map((s) => ({ name: s.day, summary: s }))}
      />
      <Outcomes
        drill={drill}
        title="Workflow comparison"
        label="Workflow version"
        rows={report.workflows.map((s) => ({ name: s.workflow, summary: s }))}
      />
      <ReportTable
        title="Step bottlenecks · ranked by attempt p90"
        headers={[
          'Step',
          'Kind',
          'Attempts',
          'Retries started',
          'Failed attempts',
          'Attempt p90',
          'Scheduled retry delay',
          'Reported USD',
          'Estimated USD',
          'Subscription API equivalent (USD)',
        ]}
        rows={report.steps.map((s) => ({
          key: s.step,
          values: [
            s.step,
            s.kind,
            s.attempts,
            s.retries,
            s.failed,
            s.latency.p90Ms,
            s.retryDelay.value,
            s.reported.value,
            s.estimated.value,
            s.equivalent.value,
          ],
          cells: {
            Step: drill(s.step, s.runIds),
            'Attempt p90': coverage(
              duration(s.latency.p90Ms),
              s.latency.samples,
              s.attempts,
            ),
            'Scheduled retry delay': duration(s.retryDelay.value),
            'Reported USD': cost(s, 'reported'),
            'Estimated USD': cost(s, 'estimated'),
            'Subscription API equivalent (USD)': cost(s, 'equivalent'),
          },
        }))}
      />
      <p className={muted}>
        Attempt time excludes queued time, timers, and human waits. Retry delay
        is scheduled backoff, not observed idle time.
      </p>
      <ReportTable
        title="Agent and model attribution"
        headers={[
          'Workflow version',
          'Agent handler',
          'Actual model',
          'Attempts',
          'Tokens',
          'Reported USD',
          'Estimated USD',
          'Subscription API equivalent (USD)',
        ]}
        rows={report.attribution.map((s) => ({
          key: JSON.stringify([s.workflow, s.handler, s.model]),
          values: [
            s.workflow,
            s.handler ?? unknown,
            s.model ?? unknown,
            s.attempts,
            s.tokens.value,
            s.reported.value,
            s.estimated.value,
            s.equivalent.value,
          ],
          cells: {
            'Workflow version': drill(s.workflow, s.runIds),
            Tokens: coverage(
              s.tokens.value?.toLocaleString('en-US') ?? unknown,
              s.tokens.samples,
              s.attempts,
            ),
            'Reported USD': cost(s, 'reported'),
            'Estimated USD': cost(s, 'estimated'),
            'Subscription API equivalent (USD)': cost(s, 'equivalent'),
          },
        }))}
      />
      <p className={muted}>
        Model attribution requires a recorded model usage response. Older
        records and attempts that did not return usage can be unknown.
      </p>
      <ReportTable
        title="Approvals and human waits"
        headers={[
          'Cohort',
          'Signals recorded',
          'Waiting now',
          'Resolved wait p90',
          'Oldest pending wait',
          'Rejections',
        ]}
        rows={[
          {
            key: 'all',
            values: [
              'All human steps',
              approvals.signals,
              approvals.pending,
              approvals.resolved.p90Ms,
              approvals.oldestPendingMs,
              unknown,
            ],
            cells: {
              Cohort: drill('All human steps', approvals.runIds),
              'Resolved wait p90': coverage(
                duration(approvals.resolved.p90Ms),
                approvals.resolved.samples,
                approvals.signals,
              ),
              'Oldest pending wait': duration(approvals.oldestPendingMs),
            },
          },
        ]}
      />
      <p className={muted}>
        A human signal records a response, not approval. Rejection
        classifications are unknown: the ledger does not record generic approval
        or rejection outcomes.
      </p>
      <Executions runs={report.runs} inspect={inspect} />
    </div>
  );
}

export function WorkflowAnalytics({
  days,
  refresh,
  retry,
}: {
  days: number;
  refresh: number;
  retry: () => void;
}) {
  const [report, setReport] = useState<Report | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState(false);
  usePoll(
    async (signal) => {
      try {
        const data = await workflowRequest<Report>(
          `/analytics?days=${days}`,
          undefined,
          signal,
        );
        if (!signal.aborted) {
          setReport(data);
          setError(false);
        }
      } catch {
        if (!signal.aborted) {
          setReport(null);
          setSelected(null);
          setError(true);
        }
      }
    },
    60000,
    [days, refresh],
  );
  if (error)
    return (
      <ErrorState
        title="Could not load workflow analytics"
        message="Workflow analytics is unavailable."
        onRetry={retry}
      />
    );
  if (!report) return <p role="status">Loading workflow analytics…</p>;
  return selected ? (
    <ExecutionTrace
      key={selected}
      id={selected}
      refresh={refresh}
      close={() => setSelected(null)}
    />
  ) : (
    <WorkflowReportView report={report} inspect={setSelected} />
  );
}
