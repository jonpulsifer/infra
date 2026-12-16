import {
  Activity,
  Check,
  CircleAlert,
  CircleHelp,
  CirclePause,
  FilePenLine,
  FileSearch,
  FlaskConical,
  GitBranch,
  LoaderCircle,
  RotateCcw,
  Search,
  TerminalIcon,
  Users,
  Wrench,
} from 'lucide-react';
import { useState } from 'react';
import {
  TestResults,
  TestResultsHeader,
  TestResultsSummary,
} from '../../ui/ai-elements/test-results.tsx';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from '../../ui/code-block.tsx';
import { Input } from '../../ui/input.tsx';
import {
  TabsContent,
  TabsList,
  TabsRoot,
  TabsTrigger,
} from '../../ui/tabs.tsx';
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '../../ui/trace.tsx';
import { cn } from '../../ui/utils.ts';
import {
  type ActionStatus,
  type ActivityReport,
  type ActivityTask,
  type Attempt,
  activityTitle,
  commandProgram,
  completedAction,
  matchesAction,
  taskDetail,
  type turnActivity,
  unresolvedStatus,
} from './lib/activity.ts';
import { subagentUsageLabel } from './lib/events.ts';
import type { ToolCall } from './lib/types.ts';

type Inspector = { onInspectSubagent?: (subagentId: string) => void };

function SubagentTraceCard({
  call,
  onInspectSubagent,
}: {
  readonly call: ToolCall;
  readonly onInspectSubagent?: (subagentId: string) => void;
}) {
  const sub = call.subagent;
  if (!sub) return null;
  const tone =
    sub.status === 'done' || sub.status === 'idle'
      ? 'success'
      : sub.status === 'failed'
        ? 'destructive'
        : sub.status === 'aborted'
          ? 'warning'
          : 'accent';
  return (
    <div className="rounded-md border border-border bg-card/70 px-2.5 py-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={tone}>{sub.status}</Badge>
          {sub.model && <Badge tone="idle">{sub.model}</Badge>}
          {sub.branch && <Badge tone="idle">{sub.branch}</Badge>}
          {sub.isolation === 'ephemeral-sandbox' && (
            <Badge tone="idle">ephemeral</Badge>
          )}
        </div>
        {onInspectSubagent && (
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => onInspectSubagent(sub.id)}
          >
            Inspect
          </Button>
        )}
      </div>
      {sub.status === 'running' && sub.currentTool && (
        <p className="mt-1 font-mono text-[11px] text-muted-foreground">
          {sub.currentTool}
        </p>
      )}
      {sub.summary && (
        <p className="mt-1 whitespace-pre-wrap text-foreground">
          {sub.summary}
        </p>
      )}
      <p className="mt-1 font-mono text-[11px] text-muted-foreground">
        turns {sub.turns ?? 0} · tools {sub.toolCount ?? 0}
        {' · '}
        {subagentUsageLabel(sub)}
      </p>
    </div>
  );
}

const statuses = {
  Done: {
    label: 'done',
    icon: Check,
    color: 'text-emerald-700 dark:text-status-live',
  },
  Recovered: { label: 'recovered', icon: RotateCcw, color: 'text-brand' },
  Failed: {
    label: 'failed',
    icon: CircleAlert,
    color: 'text-amber-700 dark:text-status-building',
  },
  'Interrupted — effects unknown': {
    label: 'interrupted',
    icon: CirclePause,
    color: 'text-destructive',
  },
  'Outcome unknown': {
    label: 'unknown',
    icon: CircleHelp,
    color: 'text-amber-700 dark:text-status-building',
  },
  Running: { label: 'running', icon: LoaderCircle, color: 'text-brand' },
};
const trigger = 'w-full rounded-lg px-2 py-2.5 hover:bg-muted/70';
const line = 'w-full flex-1 flex-wrap gap-x-2.5 gap-y-1 text-foreground';
const title =
  'flex-1 whitespace-normal text-sm font-medium [overflow-wrap:anywhere]';

function Status({ status }: { status: ActionStatus }) {
  const { icon: Icon, color } = statuses[status];
  return (
    <TraceDescription
      className={cn('inline-flex max-w-full items-center gap-1 text-xs', color)}
    >
      <Icon
        aria-hidden="true"
        className={cn(
          'size-3.5 shrink-0',
          status === 'Running' && 'motion-safe:animate-spin',
        )}
      />
      <span>{status}</span>
    </TraceDescription>
  );
}

export function ActivityMeter({ attempts }: { attempts: Attempt[] }) {
  return (
    <span aria-hidden="true" className="flex h-6 min-w-0 items-center gap-0.5">
      {attempts.slice(-32).map(({ call, status }) => (
        <span
          key={call.id}
          className={cn(
            'w-0.5 rounded-full bg-current',
            statuses[status].color,
            status === 'Running' && 'motion-safe:animate-pulse',
          )}
          style={{
            height: call.durationMs
              ? `${Math.min(24, 5 + Math.round(Math.log2(1 + call.durationMs / 100) * 2))}px`
              : '12px',
          }}
        />
      ))}
    </span>
  );
}

function Evidence({ row, onInspectSubagent }: { row: Attempt } & Inspector) {
  const { call } = row;
  const terminal = call.title.startsWith('$ ');
  const Icon = terminal ? TerminalIcon : Wrench;
  return (
    <>
      {call.subagent ? (
        <SubagentTraceCard call={call} onInspectSubagent={onInspectSubagent} />
      ) : (
        <CodeBlock
          size="sm"
          variant={call.state === 'error' ? 'destructive' : 'default'}
          className="bg-background/70"
        >
          <CodeBlockHeader>
            <CodeBlockTitle className="text-muted-foreground">
              <Icon aria-hidden="true" />
              {terminal ? 'Command preview' : 'Tool'} · #{row.number}
            </CodeBlockTitle>
            <CodeBlockActions>
              <CodeBlockCopyButton value={call.title} />
            </CodeBlockActions>
          </CodeBlockHeader>
          <CodeBlockContent
            wrap
            className="text-foreground [overflow-wrap:anywhere]"
          >
            {call.title}
          </CodeBlockContent>
        </CodeBlock>
      )}
      {call.diagnostic && (
        <p className="text-sm text-destructive [overflow-wrap:anywhere]">
          {call.diagnostic}
        </p>
      )}
      {call.tests && (
        <TestResults
          summary={{
            passed: call.tests.passed,
            failed: call.tests.failed,
            total: call.tests.passed + call.tests.failed + call.tests.skipped,
          }}
        >
          <TestResultsHeader className="justify-start border-0 p-2">
            <TestResultsSummary />
            {call.tests.skipped > 0 && (
              <Badge tone="idle">{call.tests.skipped} skipped</Badge>
            )}
          </TestResultsHeader>
        </TestResults>
      )}
      {row.proof && (
        <>
          <p className="mt-1 text-xs text-emerald-700 dark:text-status-live">
            Same check succeeded in action #{row.proof.number}
          </p>
          <Evidence row={row.proof} />
        </>
      )}
    </>
  );
}

function ActionRows({
  rows,
  onInspectSubagent,
  issues = false,
}: { rows: Attempt[]; issues?: boolean } & Inspector) {
  return (
    <Trace className="gap-0">
      {rows.map((row) => {
        const { call, status } = row;
        const name = call.title.startsWith('$ ')
          ? commandProgram(call.title)
          : undefined;
        return (
          <TraceCollapsible key={call.id}>
            <TraceCollapsibleTrigger className={trigger}>
              <TraceLine
                status={
                  status === 'Running'
                    ? 'running'
                    : status === 'Failed'
                      ? 'error'
                      : undefined
                }
                className={line}
              >
                <TraceIcon className="w-auto font-mono text-[11px] text-muted-foreground">
                  {String(row.number).padStart(2, '0')}
                </TraceIcon>
                <span className="min-w-32 flex-1">
                  <TraceTitle className={cn(title, 'block')}>
                    {(issues && row.step) ||
                      (row.label === 'Run a command'
                        ? (name ?? 'Shell command')
                        : row.label)}
                  </TraceTitle>
                  {(!issues || !call.diagnostic) && (
                    <span className="mt-0.5 block truncate font-mono text-xs text-muted-foreground">
                      {call.title}
                    </span>
                  )}
                  {issues && call.diagnostic && (
                    <span className="mt-1 block text-xs text-muted-foreground [overflow-wrap:anywhere]">
                      {call.diagnostic}
                    </span>
                  )}
                </span>
                <Status status={status} />
                {call.durationMs && (
                  <TraceDescription className="hidden w-12 text-right font-mono text-xs @md/activity:block">
                    {call.durationMs < 1000
                      ? `${call.durationMs}ms`
                      : `${Math.round(call.durationMs / 1000)}s`}
                  </TraceDescription>
                )}
              </TraceLine>
            </TraceCollapsibleTrigger>
            <TraceCollapsibleContent className="mt-0 mb-3 ml-2 flex flex-col gap-2 pl-3">
              <Evidence row={row} onInspectSubagent={onInspectSubagent} />
            </TraceCollapsibleContent>
          </TraceCollapsible>
        );
      })}
    </Trace>
  );
}

function taskIcon(task: ActivityTask) {
  const first = task.calls[0];
  if (!first) return Activity;
  if (first.call.subagent || first.label.includes('subagent')) return Users;
  if (task.calls.some(({ call, label }) => call.tests || label === 'Run tests'))
    return FlaskConical;
  if (task.calls.some(({ label }) => label === 'Edit files'))
    return FilePenLine;
  if (first.label === 'Search' || first.label === 'Gather context')
    return FileSearch;
  if (/^(git|gh)$/.test(commandProgram(first.call.title) ?? ''))
    return GitBranch;
  return first.call.title.startsWith('$ ') ? TerminalIcon : Wrench;
}

function Task({ task, onInspectSubagent }: { task: ActivityTask } & Inspector) {
  const { calls } = task;
  const first = calls[0];
  const problem = calls.find((c) => unresolvedStatus(c.status));
  const states = [
    ...new Set(
      calls
        .map((c) => c.status)
        .filter((s) => s !== 'Done' && s !== 'Recovered'),
    ),
  ];
  const status = problem?.status ?? states[0] ?? 'Done';
  const Icon = status === 'Running' ? LoaderCircle : taskIcon(task);
  const detail = taskDetail(task);
  const recovered = calls.some((c) => c.proof);
  const summary =
    first && task.title === first.label && status === 'Done' && !recovered
      ? completedAction(first.label, calls.length)
      : undefined;
  const content = (
    <TraceLine
      status={status === 'Running' ? 'running' : undefined}
      className={line}
    >
      <TraceIcon
        className={cn(
          'size-8 rounded-lg bg-primary/10 text-primary',
          Icon === FileSearch && 'bg-sky-500/10 text-sky-700 dark:text-sky-300',
          Icon === FlaskConical &&
            'bg-emerald-500/10 text-emerald-700 dark:text-status-live',
          problem && ['bg-amber-500/10', statuses[problem.status].color],
        )}
      >
        <Icon
          className={cn(
            'size-4',
            status === 'Running' && 'motion-safe:animate-spin',
          )}
        />
      </TraceIcon>
      <span className="min-w-28 flex-1">
        <TraceTitle className={cn(title, 'block font-semibold')}>
          {summary ??
            (task.title === 'Run a command' ? 'Shell commands' : task.title)}
        </TraceTitle>
        {detail && (
          <span className="mt-0.5 block text-[13px] leading-5 text-muted-foreground [overflow-wrap:anywhere]">
            {detail}
          </span>
        )}
      </span>
      {first &&
        (states.length ? (
          <span className="flex max-w-full flex-wrap gap-2">
            {states.map((s) => (
              <Status key={s} status={s} />
            ))}
          </span>
        ) : recovered ? (
          <Status status="Recovered" />
        ) : calls.length === 1 ? (
          <Status status="Done" />
        ) : (
          <TraceDescription className="text-xs text-muted-foreground @max-sm/activity:sr-only">
            {calls.length} calls · Done
          </TraceDescription>
        ))}
    </TraceLine>
  );
  if (!first) return <div className={trigger}>{content}</div>;
  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger className={cn(trigger, 'py-3')}>
        {content}
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="mt-0 mb-3 ml-2 flex flex-col gap-2 pl-2 @sm/activity:ml-6 @sm/activity:pl-3">
        {calls.length === 1 ? (
          <Evidence row={first} onInspectSubagent={onInspectSubagent} />
        ) : (
          <ActionRows rows={calls} onInspectSubagent={onInspectSubagent} />
        )}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

function Summary({
  report,
  onInspectSubagent,
}: { report: ActivityReport } & Inspector) {
  const [all, setAll] = useState(false);
  const { tasks } = report;
  const visible = all
    ? tasks
    : tasks.filter(
        (task, i) =>
          i < 4 ||
          task.calls.some(
            (c) => c.status !== 'Done' && c.status !== 'Recovered',
          ),
      );
  return (
    <Trace className="gap-0 divide-y divide-border/70">
      {visible.map((task) => (
        <Task
          key={task.calls[0]?.call.id ?? task.title}
          task={task}
          onInspectSubagent={onInspectSubagent}
        />
      ))}
      {tasks.length > 4 && (all || visible.length < tasks.length) && (
        <Button
          variant="ghost"
          size="sm"
          className="my-1 text-muted-foreground"
          onClick={() => setAll(!all)}
        >
          {all
            ? 'Show fewer tasks'
            : `Show ${tasks.length - visible.length} more`}
        </Button>
      )}
    </Trace>
  );
}

export function ActivityDetails({
  report,
  models,
  onInspectSubagent,
}: { report: ActivityReport; models?: string[] } & Inspector) {
  const [query, setQuery] = useState('');
  const { attempts, unresolved, recovered } = report;
  const issues = unresolved.length + recovered.length;
  const rows = query
    ? attempts.filter((row) => matchesAction(row, query))
    : attempts;
  if (!attempts.length) return <Summary report={report} />;
  const tabs = [
    { id: 'summary', label: 'Summary' },
    {
      id: 'failures',
      label: unresolved.some((c) => c.status !== 'Failed')
        ? 'Issues'
        : 'Failures',
      count: issues,
    },
    { id: 'actions', label: 'All actions', count: attempts.length },
  ];
  return (
    <TabsRoot defaultValue="summary" className="gap-0">
      <TabsList
        variant="line"
        aria-label="Activity views"
        className="w-full justify-start gap-2 overflow-x-auto px-2 @sm/activity:gap-5 @sm/activity:px-4"
      >
        {tabs.map(({ id, label, count }) => {
          return (
            <TabsTrigger
              key={id}
              value={id}
              className="rounded-none border-b-2 border-transparent px-0.5 py-2.5 text-xs data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:text-primary data-[state=active]:shadow-none @sm/activity:text-[13px]"
            >
              {label}
              {count !== undefined && (
                <span className="rounded bg-muted px-1 text-[11px] tabular-nums">
                  {count}
                </span>
              )}
            </TabsTrigger>
          );
        })}
      </TabsList>
      <TabsContent value="summary" className="px-1 @sm/activity:px-2">
        <Summary report={report} onInspectSubagent={onInspectSubagent} />
      </TabsContent>
      <TabsContent value="failures" className="p-2">
        {!issues && (
          <p className="p-3 text-center text-sm">No failures recorded.</p>
        )}
        {[unresolved, recovered].map(
          (group, i) =>
            group.length > 0 && (
              <div key={i}>
                <h4 className="px-2 py-1.5 text-xs font-semibold">
                  {i ? 'Recovered' : 'Unresolved'} · {group.length}
                </h4>
                <ActionRows
                  rows={group}
                  issues
                  onInspectSubagent={onInspectSubagent}
                />
              </div>
            ),
        )}
      </TabsContent>
      <TabsContent value="actions" className="p-2">
        <div className="relative mx-1 my-2">
          <Search aria-hidden="true" className="absolute top-2 left-2 size-4" />
          <Input
            type="search"
            aria-label="Search actions"
            placeholder="Search actions, commands or diagnostics"
            className="pr-16 pl-8"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <span
            role="status"
            className="pointer-events-none absolute top-2 right-3 text-xs tabular-nums"
          >
            {rows.length} of {attempts.length}
          </span>
        </div>
        {!rows.length && (
          <p className="py-4 text-center text-sm">No matching actions.</p>
        )}
        <ActionRows rows={rows} onInspectSubagent={onInspectSubagent} />
      </TabsContent>
      {!!models?.length && (
        <p className="p-2 font-mono text-xs [overflow-wrap:anywhere]">
          Model details: {models.join(' → ')}
        </p>
      )}
    </TabsRoot>
  );
}

export function AgentActivity({
  entries,
  report,
  live,
  latest,
  sandboxFailed,
  onInspectSubagent,
}: {
  entries: ReturnType<typeof turnActivity>['entries'];
  report: ActivityReport;
  live: boolean;
  latest: boolean;
  sandboxFailed: boolean;
} & Inspector) {
  const [expanded, setExpanded] = useState<boolean>();
  const { attempts, unresolved, counts } = report;
  const startup = sandboxFailed && counts.get('Failed') === attempts.length;
  const open =
    expanded ??
    (!startup && (unresolved.length > 0 || (latest && attempts.length > 1)));
  const totals = [...counts].map(
    ([status, n]) => `${n} ${statuses[status].label}`,
  );
  const heading = live
    ? activityTitle(entries, true)
    : open || report.tasks.length > 1
      ? 'Activity'
      : activityTitle(entries, false);
  return (
    <TraceCollapsible
      open={open}
      onOpenChange={setExpanded}
      className="@container/activity my-1 rounded-2xl border border-border bg-card/80"
    >
      <TraceCollapsibleTrigger
        className="w-full rounded-2xl px-3 py-3 hover:bg-muted/50 @sm/activity:px-4"
        aria-description={totals.join(' · ')}
      >
        <TraceLine
          className={`${line} gap-y-2`}
          status={live ? 'running' : undefined}
        >
          {attempts.length > 0 && <ActivityMeter attempts={attempts} />}
          <TraceTitle
            aria-live="polite"
            className={cn(title, 'line-clamp-2 min-w-28 font-semibold')}
          >
            {heading}
          </TraceTitle>
          <TraceDescription className="flex max-w-full flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {[...counts].map(([status, count]) =>
              !open &&
              live &&
              (status === 'Running' || status === 'Done') ? null : (
                <span key={status} className="flex items-center gap-1.5">
                  <span
                    className={cn(
                      'size-1.5 rounded-full bg-current',
                      statuses[status].color,
                    )}
                  />
                  {count} {statuses[status].label}
                </span>
              ),
            )}
          </TraceDescription>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="m-0 border-none p-0 leading-normal">
        <ActivityDetails
          report={report}
          onInspectSubagent={onInspectSubagent}
        />
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}
