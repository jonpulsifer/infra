import {
  CheckCircle2Icon,
  ChevronDownIcon,
  CircleIcon,
  ClockIcon,
  ListChecksIcon,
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
import { Button } from '../button.tsx';
import { Card, CardContent, CardFooter, CardHeader } from '../card.tsx';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '../collapsible.tsx';
import { cn } from '../utils.ts';
import { Shimmer } from './shimmer.tsx';

export type PlanStepStatus =
  | 'done'
  | 'active'
  | 'failed'
  | 'pending'
  | 'skipped';

const PlanContext = createContext<{ isStreaming: boolean }>({
  isStreaming: false,
});

export function Plan({
  isStreaming = false,
  className,
  children,
  ...props
}: ComponentProps<typeof Collapsible> & {
  readonly isStreaming?: boolean;
}) {
  return (
    <PlanContext.Provider value={{ isStreaming }}>
      <Collapsible asChild {...props}>
        <Card
          data-slot="plan"
          className={cn('w-full gap-0 overflow-hidden py-0', className)}
        >
          {children}
        </Card>
      </Collapsible>
    </PlanContext.Provider>
  );
}

export function PlanHeader({
  className,
  ...props
}: ComponentProps<typeof CardHeader>) {
  return (
    <CardHeader
      data-slot="plan-header"
      className={cn(
        'flex items-center justify-between gap-3 px-4 py-3',
        className,
      )}
      {...props}
    />
  );
}

export function PlanTitle({
  children,
  className,
  ...props
}: ComponentProps<'div'>) {
  const { isStreaming } = useContext(PlanContext);
  return (
    <div
      data-slot="plan-title"
      className={cn(
        'flex min-w-0 items-center gap-2 text-sm font-medium text-foreground',
        className,
      )}
      {...props}
    >
      <ListChecksIcon
        aria-hidden="true"
        className="size-4 shrink-0 text-muted-foreground"
      />
      <span className="truncate">
        {isStreaming && typeof children === 'string' ? (
          <Shimmer>{children}</Shimmer>
        ) : (
          children
        )}
      </span>
    </div>
  );
}

export function PlanDescription({
  children,
  className,
  ...props
}: ComponentProps<'p'>) {
  return (
    <p
      data-slot="plan-description"
      className={cn('text-xs text-muted-foreground', className)}
      {...props}
    />
  );
}

export function PlanAction({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="plan-action"
      className={cn('ml-auto flex shrink-0 items-center gap-2', className)}
      {...props}
    />
  );
}

export function PlanTrigger({
  label = 'Toggle plan',
  className,
  ...props
}: ComponentProps<typeof Button> & {
  readonly label?: string;
}) {
  return (
    <CollapsibleTrigger asChild>
      <Button
        data-slot="plan-trigger"
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={label}
        className={cn(
          'text-muted-foreground [&[data-state=open]_svg]:rotate-180',
          className,
        )}
        {...props}
      >
        <ChevronDownIcon
          aria-hidden="true"
          className="size-3.5 transition-transform duration-150"
        />
      </Button>
    </CollapsibleTrigger>
  );
}

export function PlanContent({
  className,
  children,
  ...props
}: ComponentProps<typeof CollapsibleContent>) {
  return (
    <CollapsibleContent data-slot="plan-content" {...props}>
      <CardContent
        className={cn('border-t border-border px-4 py-3', className)}
      >
        {children}
      </CardContent>
    </CollapsibleContent>
  );
}

function StepIcon({ status }: { readonly status: PlanStepStatus }) {
  switch (status) {
    case 'done':
      return (
        <CheckCircle2Icon
          aria-hidden="true"
          className="size-4 text-emerald-600 dark:text-emerald-400"
        />
      );
    case 'active':
      return (
        <ClockIcon
          aria-hidden="true"
          className="size-4 text-amber-600 motion-safe:animate-pulse dark:text-amber-400"
        />
      );
    case 'failed':
      return (
        <XCircleIcon aria-hidden="true" className="size-4 text-destructive" />
      );
    case 'skipped':
      return (
        <MinusIcon
          aria-hidden="true"
          className="size-4 text-muted-foreground"
        />
      );
    case 'pending':
      return (
        <CircleIcon
          aria-hidden="true"
          className="size-4 text-muted-foreground"
        />
      );
  }
}

export function PlanStep({
  index,
  title,
  detail,
  status,
  trailing,
  className,
}: {
  readonly index?: number;
  readonly title: ReactNode;
  readonly detail?: ReactNode;
  readonly status: PlanStepStatus;
  readonly trailing?: ReactNode;
  readonly className?: string;
}) {
  const tone =
    status === 'done'
      ? 'success'
      : status === 'active'
        ? 'warning'
        : status === 'failed'
          ? 'destructive'
          : 'idle';

  return (
    <li
      data-slot="plan-step"
      className={cn(
        'flex items-start gap-2.5 rounded-md px-2.5 py-2 text-sm transition-colors',
        status === 'active' && 'bg-amber-500/10',
        status === 'failed' && 'bg-destructive/10',
        className,
      )}
    >
      <div className="mt-0.5 shrink-0">
        <StepIcon status={status} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          {index !== undefined ? (
            <span className="font-mono text-xs text-muted-foreground tabular-nums">
              {index}.
            </span>
          ) : null}
          <span className="font-medium text-foreground">{title}</span>
          <Badge tone={tone} className="ml-auto">
            {status}
          </Badge>
        </div>
        {detail ? (
          <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
            {detail}
          </p>
        ) : null}
        {trailing}
      </div>
    </li>
  );
}

export function PlanFooter({
  className,
  ...props
}: ComponentProps<typeof CardFooter>) {
  return (
    <CardFooter
      data-slot="plan-footer"
      className={cn(
        'border-t border-border bg-muted/30 px-4 py-2 text-xs text-muted-foreground',
        className,
      )}
      {...props}
    />
  );
}
