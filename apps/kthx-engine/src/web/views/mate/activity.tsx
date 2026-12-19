import * as Popover from '@radix-ui/react-popover';
import {
  Activity,
  ArrowLeft,
  Check,
  ChevronRight,
  CircleAlert,
  CircleHelp,
  CirclePause,
  LoaderCircle,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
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
} from '../../ui/code-block.tsx';
import { Input } from '../../ui/input.tsx';
import {
  Trace,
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
  activityNote,
  duration,
  matchesAction,
  testCounts,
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
    color: 'text-status-live',
  },
  Recovered: {
    label: 'recovered',
    icon: RotateCcw,
    color: 'text-blue-700 dark:text-blue-300',
  },
  Failed: {
    label: 'failed',
    icon: CircleAlert,
    color: 'text-status-building',
  },
  'Interrupted — effects unknown': {
    label: 'interrupted',
    icon: CirclePause,
    color: 'text-destructive',
  },
  'Outcome unknown': {
    label: 'unknown',
    icon: CircleHelp,
    color: 'text-status-building',
  },
  Running: { label: 'running', icon: LoaderCircle, color: 'text-brand' },
};
function StatusIcon({ status }: { status: ActionStatus }) {
  const { icon: Icon, color } = statuses[status];
  return (
    <TraceIcon title={status} className={color}>
      <Icon
        className={cn(
          'size-3.5',
          status === 'Running' && 'motion-safe:animate-spin',
        )}
      />
    </TraceIcon>
  );
}

export function ActivityMeter({ attempts }: { attempts: Attempt[] }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex h-5 max-w-20 shrink-0 items-center gap-0.5 max-sm:max-w-10 @max-[20rem]/trace:max-w-10 max-sm:[&>span:nth-last-child(n+11)]:hidden @max-[20rem]/trace:gap-1',
        attempts.length > 10 && '@max-[20rem]/trace:gap-px',
        attempts.length > 20 && 'gap-px @max-[20rem]/trace:gap-[0.5px]',
      )}
    >
      {attempts.slice(-32).map(({ call, status }) => (
        <span
          key={call.id}
          className={cn(
            'w-0.5 max-h-5 rounded-full bg-current @max-[20rem]/trace:w-1',
            attempts.length < 4 && 'w-[3px]',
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
          <CodeBlockActions className="opacity-100!">
            <CodeBlockCopyButton value={call.title} />
          </CodeBlockActions>
          <CodeBlockContent
            wrap
            aria-label={
              call.title.startsWith('$ ') ? 'Command preview' : 'Tool'
            }
            className="pr-10! text-foreground [overflow-wrap:anywhere]"
          >
            {call.title}
          </CodeBlockContent>
        </CodeBlock>
      )}
      <div
        className={cn(
          'flex items-center gap-1.5 text-xs',
          statuses[row.status].color,
        )}
      >
        <StatusIcon status={row.status} />
        {row.proof ? 'Failed first attempt' : row.status}
        {call.durationMs && (
          <span className="ml-auto tabular-nums text-muted-foreground">
            {duration(call.durationMs)}
          </span>
        )}
      </div>
      {row.proof && (
        <p className="text-xs leading-5 text-status-live">
          Same check succeeded in action #{row.proof.number}
          {row.proof.call.durationMs && (
            <> · {duration(row.proof.call.durationMs)}</>
          )}
          {row.proof.call.tests && (
            <span className="block">{testCounts(row.proof.call.tests)}</span>
          )}
        </p>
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
    </>
  );
}

function Entry({
  label,
  status,
  meta,
  action,
  onClick,
}: {
  label: string;
  status: ActionStatus;
  meta?: string;
  action?: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-activity-entry=""
      title={label}
      aria-label={`${action ? `Action ${action}, ` : ''}${status}: ${label}${meta ? ` · ${meta}` : ''}`}
      onClick={onClick}
      className="h-9 w-full! items-center px-2 hover:bg-accent focus-visible:bg-accent sm:h-8"
    >
      <TraceLine className="w-full text-[13px] text-foreground">
        <StatusIcon status={status} />
        <TraceTitle className={cn('flex-1', action && 'font-mono text-xs')}>
          {label}
        </TraceTitle>
        {meta && (
          <TraceDescription className="text-xs">{meta}</TraceDescription>
        )}
        <ChevronRight
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground"
        />
      </TraceLine>
    </button>
  );
}

type Page = { view: 'search' } | { view: 'task' | 'action'; id: string };

function InspectorList({
  tasks,
  go,
}: {
  tasks: ActivityTask[];
  go: (page: Page) => void;
}) {
  return (
    <Trace className="gap-0 p-1">
      {tasks.map(({ title, calls }, index) => {
        const first = calls[0];
        if (!first)
          return (
            <p
              key={index}
              className="px-2 py-1.5 text-[13px] [overflow-wrap:anywhere]"
            >
              {title}
            </p>
          );
        const { call, number } = first;
        if (!title)
          return (
            <Entry
              key={call.id}
              action={number}
              label={call.title}
              status={first.status}
              meta={call.durationMs ? duration(call.durationMs) : undefined}
              onClick={() => go({ view: 'action', id: call.id })}
            />
          );
        const issue = calls.find((row) => unresolvedStatus(row.status));
        const running = calls.find((row) => row.status === 'Running');
        const recovered = calls.find((row) => row.proof);
        const target = issue ?? (running ? undefined : recovered);
        return (
          <Entry
            key={call.id}
            label={title}
            status={(issue ?? running ?? recovered ?? first).status}
            meta={String(calls.length)}
            onClick={() =>
              go(
                target || calls.length === 1
                  ? { view: 'action', id: (target ?? first).call.id }
                  : { view: 'task', id: call.id },
              )
            }
          />
        );
      })}
    </Trace>
  );
}

export function ActivityDetails({
  report,
  models,
  onClose,
  onInspectSubagent,
}: {
  report: ActivityReport;
  models?: string[];
  onClose?: () => void;
} & Inspector) {
  const [query, setQuery] = useState('');
  const [path, setPath] = useState<Page[]>([]);
  const page = path.at(-1);
  const { attempts, tasks, recovered } = report;
  const task =
    page?.view === 'task'
      ? tasks.find((t) => t.calls[0]?.call.id === page.id)
      : undefined;
  const row =
    page?.view === 'action'
      ? attempts.find((r) => r.call.id === page.id)
      : undefined;
  const searching = page?.view === 'search';
  const visible =
    searching && query
      ? attempts.filter((r) => matchesAction(r, query))
      : (task?.calls ?? attempts);
  const heading = row
    ? `Action ${row.number} of ${attempts.length}`
    : (task?.title ?? (searching ? 'All actions' : 'Activity'));
  const panel = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const go = (next: Page) => setPath((prev) => [...prev, next]);
  const back = () => setPath((prev) => prev.slice(0, -1));
  const search = () => {
    setQuery('');
    go({ view: 'search' });
  };
  const inPopover = !!onClose;
  useEffect(() => {
    if (!page && !inPopover) return;
    const field =
      page?.view === 'search' &&
      !window.matchMedia?.('(pointer:coarse)').matches
        ? input.current
        : null;
    (field ?? panel.current)?.focus({ preventScroll: true });
  }, [page, inPopover]);
  function onKey(event: KeyboardEvent) {
    const editing = event.target === input.current;
    if (event.key === '/' && !editing && attempts.length) {
      event.preventDefault();
      if (searching) input.current?.focus();
      else search();
    }
    if (event.key === 'ArrowLeft' && !editing && page) {
      event.preventDefault();
      back();
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const items = Array.from(
        event.currentTarget.querySelectorAll<HTMLButtonElement>(
          '[data-activity-entry]',
        ),
      );
      if (!items.length) return;
      event.preventDefault();
      const index = items.indexOf(event.target as HTMLButtonElement);
      const up = event.key === 'ArrowUp';
      items
        .at(index < 0 ? (up ? -1 : 0) : (index + (up ? -1 : 1)) % items.length)
        ?.focus();
    }
  }
  return (
    <div
      ref={panel}
      tabIndex={-1}
      role="group"
      aria-label={heading}
      onKeyDown={onKey}
      className="flex min-h-0 flex-col text-[13px] outline-none"
    >
      <div className="flex min-h-9 shrink-0 items-center gap-1 border-b px-2 py-1">
        {page && (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Back"
            onClick={back}
          >
            <ArrowLeft />
          </Button>
        )}
        {!page && attempts.length ? (
          <button
            type="button"
            onClick={search}
            className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <Search aria-hidden="true" className="size-3.5 shrink-0" />
            <span className="truncate">
              Search{' '}
              {attempts.length > 1
                ? `all ${attempts.length} actions`
                : 'actions'}
            </span>
            <kbd className="ml-auto hidden text-xs sm:block">/</kbd>
          </button>
        ) : (
          <strong title={heading} className="flex-1 truncate font-semibold">
            {heading}
          </strong>
        )}
        {searching && (
          <span
            role="status"
            className="text-xs text-muted-foreground tabular-nums"
          >
            {visible.length} / {attempts.length}
          </span>
        )}
        {onClose && (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Close activity"
            onClick={onClose}
          >
            <X />
          </Button>
        )}
      </div>
      {searching && (
        <div className="relative shrink-0 border-b p-1">
          <Search
            className="absolute top-3 left-3 size-3.5"
            aria-hidden="true"
          />
          <Input
            ref={input}
            type="search"
            aria-label="Search actions"
            placeholder="Find an action…"
            className="h-8 border-0 pl-7 text-base shadow-none sm:text-[13px]"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      )}
      <div
        key={page?.view}
        className="min-h-0 overflow-y-auto overscroll-contain"
      >
        {row ? (
          <div className="flex min-w-0 flex-col gap-1.5 p-2.5 [overflow-wrap:anywhere]">
            {row.step && (
              <p className="truncate text-muted-foreground" title={row.step}>
                {row.step}
              </p>
            )}
            <Evidence row={row} onInspectSubagent={onInspectSubagent} />
            {recovered
              .filter((r) => r.proof === row)
              .map((r) => (
                <p key={r.call.id} className="text-xs text-muted-foreground">
                  Successful retry of action #{r.number}
                </p>
              ))}
          </div>
        ) : searching || task ? (
          visible.length ? (
            <InspectorList
              tasks={visible.map((row) => ({ calls: [row] }))}
              go={go}
            />
          ) : (
            <p className="p-4 text-center text-muted-foreground">
              No matching actions.
            </p>
          )
        ) : tasks.length ? (
          <InspectorList tasks={tasks} go={go} />
        ) : (
          <p className="px-3 py-2 text-xs text-muted-foreground">
            No actions recorded.
          </p>
        )}
        {!page && !!models?.length && (
          <p className="p-2 font-mono text-xs [overflow-wrap:anywhere]">
            Model details: {models.join(' → ')}
          </p>
        )}
      </div>
    </div>
  );
}

function InkWave() {
  return (
    <span className="ink-wave" aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}

const activityRow =
  'inline-flex h-11 min-w-0 items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 text-[13px] font-medium sm:h-8';

export function AgentActivity({
  report,
  live,
  progress,
  models,
  onInspectSubagent,
}: {
  report: ActivityReport;
  live: boolean;
  progress?: string;
  models?: string[];
} & Inspector) {
  const [open, setOpen] = useState(false);
  const { attempts, counts } = report;
  const { status, text: note } = activityNote(report, live);
  const text = status === 'Running' ? (progress ?? note) : note;
  const pulse =
    live &&
    (progress === 'Thinking…' ||
      progress === 'Writing…' ||
      progress === 'Queued…' ||
      progress === 'Starting…');
  const totals = [...counts].map(
    ([state, n]) => `${n} ${statuses[state].label}`,
  );
  const timing =
    status === 'Done' && text ? `${text} combined tool time` : undefined;
  if (timing) totals.push(timing);
  const close = () => setOpen(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        data-slot="activity-trigger"
        aria-label={!text && !progress ? 'Inspect activity' : undefined}
        aria-description={totals.join(' · ')}
        title={timing ?? text}
        className={cn(
          activityRow,
          'group/activity text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-secondary',
        )}
      >
        {!!attempts.length && <ActivityMeter attempts={attempts} />}
        {status === 'Running' && report.unresolved[0] && (
          <StatusIcon status={report.unresolved[0].status} />
        )}
        {!attempts.length && !text && !progress && (
          <Activity aria-hidden="true" className="size-4" />
        )}
        {pulse && status === 'Running' && <InkWave />}
        <span
          aria-live="polite"
          className={cn(
            'truncate',
            status !== 'Done' && statuses[status].color,
          )}
        >
          {text}
        </span>
        {progress && status !== 'Running' && (
          <span
            aria-live="polite"
            className="inline-flex min-w-0 items-center gap-1.5 text-brand"
          >
            {pulse && <InkWave />}
            <span className="truncate">{progress}</span>
          </span>
        )}
      </Popover.Trigger>
      {open && (
        <Popover.Portal>
          <Popover.Content
            side="top"
            align="start"
            sideOffset={5}
            collisionPadding={10}
            aria-label="Inspect activity"
            onOpenAutoFocus={(e) => e.preventDefault()}
            className="z-50 flex max-h-[min(250px,var(--radix-popover-content-available-height))] w-[min(355px,calc(100vw-30px))] flex-col overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-xl outline-none"
          >
            <ActivityDetails
              report={report}
              models={models}
              onClose={close}
              onInspectSubagent={
                onInspectSubagent &&
                ((id) => {
                  close();
                  onInspectSubagent(id);
                })
              }
            />
          </Popover.Content>
        </Popover.Portal>
      )}
    </Popover.Root>
  );
}
