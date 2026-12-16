import {
  CheckCircle2Icon,
  ChevronDownIcon,
  CircleIcon,
  ClockIcon,
  MinusIcon,
  XCircleIcon,
} from 'lucide-react';
import {
  type ComponentProps,
  createContext,
  type ReactNode,
  useContext,
} from 'react';
import { Badge } from '../badge.tsx';
import { Card, CardContent, CardHeader } from '../card.tsx';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '../collapsible.tsx';
import { Progress } from '../progress.tsx';
import { cn } from '../utils.ts';

export interface TestSummary {
  readonly passed: number;
  readonly failed: number;
  readonly running?: number;
  readonly skipped?: number;
  readonly unconfirmed?: number;
  readonly total: number;
  readonly duration?: string;
}

export type TestItemStatus =
  | 'passed'
  | 'failed'
  | 'running'
  | 'skipped'
  | 'waiting';

const TestResultsContext = createContext<{ summary?: TestSummary }>({});

export function TestResults({
  summary,
  className,
  children,
}: {
  readonly summary?: TestSummary;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <TestResultsContext.Provider value={{ summary }}>
      <Card
        data-slot="test-results"
        className={cn('gap-0 overflow-hidden py-0', className)}
      >
        {children}
      </Card>
    </TestResultsContext.Provider>
  );
}

export function TestResultsHeader({
  className,
  ...props
}: ComponentProps<typeof CardHeader>) {
  return (
    <CardHeader
      data-slot="test-results-header"
      className={cn(
        'flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3',
        className,
      )}
      {...props}
    />
  );
}

export function TestResultsSummary({
  className,
}: {
  readonly className?: string;
}) {
  const { summary } = useContext(TestResultsContext);
  if (!summary) return null;
  return (
    <div
      data-slot="test-results-summary"
      className={cn('flex flex-wrap items-center gap-1.5 text-xs', className)}
    >
      <Badge tone="success">{summary.passed} passed</Badge>
      {summary.failed > 0 ? (
        <Badge tone="destructive">{summary.failed} failed</Badge>
      ) : null}
      {(summary.running ?? 0) > 0 ? (
        <Badge tone="warning">{summary.running} running</Badge>
      ) : null}
      {(summary.skipped ?? 0) > 0 ? (
        <Badge tone="idle">{summary.skipped} waiting</Badge>
      ) : null}
      {(summary.unconfirmed ?? 0) > 0 ? (
        <Badge tone="idle">{summary.unconfirmed} unconfirmed</Badge>
      ) : null}
      {summary.duration ? (
        <span className="ml-1 font-mono text-muted-foreground">
          {summary.duration}
        </span>
      ) : null}
    </div>
  );
}

export function TestResultsProgress({
  className,
}: {
  readonly className?: string;
}) {
  const { summary } = useContext(TestResultsContext);
  if (!summary || summary.total === 0) return null;
  const pct = Math.round(
    ((summary.passed + summary.failed) / summary.total) * 100,
  );
  return (
    <div
      data-slot="test-results-progress"
      className={cn('px-4 pt-3', className)}
    >
      <Progress value={pct} className="h-1.5" />
    </div>
  );
}

export function TestResultsContent({
  className,
  ...props
}: ComponentProps<typeof CardContent>) {
  return (
    <CardContent
      data-slot="test-results-content"
      className={cn('flex flex-col gap-3 px-4 py-3', className)}
      {...props}
    />
  );
}

export function TestSuite({
  defaultOpen = true,
  className,
  ...props
}: ComponentProps<typeof Collapsible>) {
  return (
    <Collapsible
      data-slot="test-suite"
      defaultOpen={defaultOpen}
      className={cn('rounded-lg border border-border bg-card', className)}
      {...props}
    />
  );
}

export function TestSuiteName({
  name,
  stats,
  className,
}: {
  readonly name: ReactNode;
  readonly stats?: ReactNode;
  readonly className?: string;
}) {
  return (
    <CollapsibleTrigger
      data-slot="test-suite-name"
      className={cn(
        'flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-foreground transition-colors hover:bg-muted/50',
        '[&[data-state=open]_svg.suite-chevron]:rotate-180',
        className,
      )}
    >
      <span className="truncate">{name}</span>
      <span className="ml-auto flex shrink-0 items-center gap-2 text-muted-foreground">
        {stats}
        <ChevronDownIcon
          aria-hidden="true"
          className="suite-chevron size-3.5 transition-transform duration-150"
        />
      </span>
    </CollapsibleTrigger>
  );
}

export function TestSuiteStats({
  passed,
  failed,
  total,
}: {
  readonly passed: number;
  readonly failed?: number;
  readonly total: number;
}) {
  return (
    <span
      data-slot="test-suite-stats"
      className="font-mono text-[11px] tabular-nums"
    >
      {passed}/{total}
      {failed ? ` · ${failed} failed` : ''}
    </span>
  );
}

export function TestSuiteContent({
  className,
  ...props
}: ComponentProps<typeof CollapsibleContent>) {
  return (
    <CollapsibleContent
      data-slot="test-suite-content"
      className={cn(
        'divide-y divide-border border-t border-border px-3',
        className,
      )}
      {...props}
    />
  );
}

export function TestStatus({ status }: { readonly status: TestItemStatus }) {
  switch (status) {
    case 'passed':
      return (
        <CheckCircle2Icon
          aria-hidden="true"
          className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
        />
      );
    case 'failed':
      return (
        <XCircleIcon
          aria-hidden="true"
          className="size-3.5 shrink-0 text-destructive"
        />
      );
    case 'running':
      return (
        <ClockIcon
          aria-hidden="true"
          className="size-3.5 shrink-0 text-amber-600 motion-safe:animate-pulse dark:text-amber-400"
        />
      );
    case 'skipped':
      return (
        <MinusIcon
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground"
        />
      );
    case 'waiting':
      return (
        <CircleIcon
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground"
        />
      );
  }
}

export function Test({
  name,
  status,
  detail,
  duration,
  className,
  children,
}: {
  readonly name: string;
  readonly status: TestItemStatus;
  readonly detail?: string;
  readonly duration?: string;
  readonly className?: string;
  readonly children?: ReactNode;
}) {
  return (
    <div
      data-slot="test"
      className={cn(
        'py-2 font-mono text-xs',
        status === 'waiting' && 'opacity-60',
        className,
      )}
    >
      <div className="flex items-center gap-2">
        <TestStatus status={status} />
        <TestName>{name}</TestName>
        {detail ? (
          <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
            {detail}
          </span>
        ) : null}
        {duration ? <TestDuration>{duration}</TestDuration> : null}
      </div>
      {children}
    </div>
  );
}

export function TestName({ className, ...props }: ComponentProps<'span'>) {
  return (
    <span
      data-slot="test-name"
      className={cn('min-w-0 flex-1 truncate text-foreground', className)}
      {...props}
    />
  );
}

export function TestDuration({ className, ...props }: ComponentProps<'span'>) {
  return (
    <span
      data-slot="test-duration"
      className={cn(
        'shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums',
        className,
      )}
      {...props}
    />
  );
}

export function TestError({
  message,
  className,
}: {
  readonly message: string;
  readonly className?: string;
}) {
  return (
    <div
      data-slot="test-error"
      className={cn(
        'mt-1.5 rounded-sm border border-destructive/25 bg-destructive/10 px-2.5 py-1.5 font-mono text-[11px] text-destructive',
        className,
      )}
    >
      {message}
    </div>
  );
}
