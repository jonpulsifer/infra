import {
  CheckCircle2Icon,
  CircleIcon,
  LoaderCircleIcon,
  WrenchIcon,
  XCircleIcon,
} from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { Badge } from '../badge.tsx';
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '../trace.tsx';
import { cn } from '../utils.ts';
import { CodeBlock } from './code-block.tsx';

export type ToolState =
  | 'input-streaming'
  | 'input-available'
  | 'output-available'
  | 'output-error';

const STATUS_LABEL: Record<ToolState, string> = {
  'input-streaming': 'Pending',
  'input-available': 'Running',
  'output-available': 'Completed',
  'output-error': 'Error',
};

const STATUS_TONE: Record<
  ToolState,
  'idle' | 'warning' | 'success' | 'destructive'
> = {
  'input-streaming': 'idle',
  'input-available': 'warning',
  'output-available': 'success',
  'output-error': 'destructive',
};

function StatusIcon({ state }: { state: ToolState }) {
  switch (state) {
    case 'input-streaming':
      return <CircleIcon className="size-3.5 text-muted-foreground" />;
    case 'input-available':
      return (
        <LoaderCircleIcon className="size-3.5 animate-spin text-amber-600 dark:text-amber-400" />
      );
    case 'output-available':
      return (
        <CheckCircle2Icon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
      );
    case 'output-error':
      return <XCircleIcon className="size-3.5 text-destructive" />;
  }
}

export function Tool({
  className,
  children,
  ...props
}: ComponentProps<typeof TraceCollapsible>) {
  return (
    <Trace data-slot="tool" className={className}>
      <TraceCollapsible {...props}>{children}</TraceCollapsible>
    </Trace>
  );
}

export function ToolHeader({
  title,
  state,
  summary,
  className,
  ...props
}: Omit<ComponentProps<typeof TraceCollapsibleTrigger>, 'title'> & {
  title: ReactNode;
  state: ToolState;
  summary?: ReactNode;
}) {
  const lineStatus =
    state === 'input-available'
      ? 'running'
      : state === 'output-error'
        ? 'error'
        : state === 'input-streaming'
          ? 'pending'
          : undefined;

  return (
    <TraceCollapsibleTrigger
      data-slot="tool-header"
      className={cn('w-full justify-between gap-2', className)}
      {...props}
    >
      <TraceLine status={lineStatus} className="w-full">
        <TraceIcon>
          <WrenchIcon />
        </TraceIcon>
        <TraceTitle className="font-mono text-xs font-medium text-foreground">
          {title}
        </TraceTitle>
        {summary ? (
          <TraceDescription className="hidden truncate text-xs sm:inline">
            {summary}
          </TraceDescription>
        ) : null}
        <Badge tone={STATUS_TONE[state]} className="ml-auto shrink-0">
          <StatusIcon state={state} />
          <span>{STATUS_LABEL[state]}</span>
        </Badge>
      </TraceLine>
    </TraceCollapsibleTrigger>
  );
}

export function ToolContent({
  className,
  ...props
}: ComponentProps<typeof TraceCollapsibleContent>) {
  return (
    <TraceCollapsibleContent
      data-slot="tool-content"
      className={cn('flex flex-col gap-3 pt-1 text-sm', className)}
      {...props}
    />
  );
}

export function ToolInput({
  input,
  className,
}: {
  input: unknown;
  className?: string;
}) {
  const formatted =
    typeof input === 'string' ? input : JSON.stringify(input, null, 2);
  if (!formatted) return null;
  return (
    <div
      data-slot="tool-input"
      className={cn('flex flex-col gap-1.5', className)}
    >
      <span className="text-xs font-medium text-muted-foreground">
        Parameters
      </span>
      <CodeBlock code={formatted} language="json" />
    </div>
  );
}

export function ToolOutput({
  output,
  errorText,
  className,
}: {
  output?: ReactNode;
  errorText?: string;
  className?: string;
}) {
  if (!output && !errorText) return null;
  return (
    <div
      data-slot="tool-output"
      className={cn('flex flex-col gap-1.5', className)}
    >
      <span className="text-xs font-medium text-muted-foreground">
        {errorText ? 'Error' : 'Result'}
      </span>
      {errorText ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 font-mono text-xs text-destructive">
          {errorText}
        </div>
      ) : typeof output === 'string' ? (
        <CodeBlock code={output} />
      ) : (
        <div className="rounded-lg border border-border bg-card p-3">
          {output}
        </div>
      )}
    </div>
  );
}
