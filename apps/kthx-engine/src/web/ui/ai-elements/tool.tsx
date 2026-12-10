import {
  CheckCircle2,
  ChevronDown,
  Circle,
  Clock,
  Wrench,
  XCircle,
} from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { Badge } from '../badge.tsx';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '../collapsible.tsx';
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
      return <Circle className="size-3.5 text-muted-foreground" />;
    case 'input-available':
      return (
        <Clock className="size-3.5 text-warning motion-safe:animate-pulse" />
      );
    case 'output-available':
      return <CheckCircle2 className="size-3.5 text-success" />;
    case 'output-error':
      return <XCircle className="size-3.5 text-destructive" />;
  }
}

export function Tool({
  className,
  ...props
}: ComponentProps<typeof Collapsible>) {
  return (
    <Collapsible
      data-slot="tool"
      className={cn(
        'w-full overflow-hidden rounded-lg border border-border bg-card shadow-xs',
        className,
      )}
      {...props}
    />
  );
}

export function ToolHeader({
  title,
  state,
  summary,
  className,
  ...props
}: Omit<ComponentProps<typeof CollapsibleTrigger>, 'title'> & {
  title: ReactNode;
  state: ToolState;
  summary?: ReactNode;
}) {
  return (
    <CollapsibleTrigger
      data-slot="tool-header"
      className={cn(
        'flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors',
        'hover:bg-secondary/45 [&[data-state=open]_svg.tool-chevron]:rotate-180',
        className,
      )}
      {...props}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <Wrench
          className="size-3.5 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        <span className="truncate font-mono text-caption font-semibold text-foreground">
          {title}
        </span>
        {summary ? (
          <span className="hidden truncate text-caption text-muted-foreground sm:inline">
            {summary}
          </span>
        ) : null}
        <Badge tone={STATUS_TONE[state]} className="shrink-0">
          <StatusIcon state={state} />
          <span>{STATUS_LABEL[state]}</span>
        </Badge>
      </div>
      <ChevronDown
        aria-hidden="true"
        className="tool-chevron size-4 shrink-0 text-muted-foreground transition-transform duration-150"
      />
    </CollapsibleTrigger>
  );
}

export function ToolContent({
  className,
  ...props
}: ComponentProps<typeof CollapsibleContent>) {
  return (
    <CollapsibleContent
      data-slot="tool-content"
      className={cn(
        'flex flex-col gap-3 border-t border-border-soft bg-inspector/65 p-3.5 text-body',
        className,
      )}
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
      <span className="text-micro font-semibold uppercase tracking-eyebrow text-muted-foreground">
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
      <span className="text-micro font-semibold uppercase tracking-eyebrow text-muted-foreground">
        {errorText ? 'Error' : 'Result'}
      </span>
      {errorText ? (
        <div className="rounded-md border border-destructive/30 bg-destructive-soft/50 p-3 font-mono text-caption text-destructive">
          {errorText}
        </div>
      ) : typeof output === 'string' ? (
        <CodeBlock code={output} />
      ) : (
        <div className="rounded-md border border-border-soft bg-card p-3">
          {output}
        </div>
      )}
    </div>
  );
}
