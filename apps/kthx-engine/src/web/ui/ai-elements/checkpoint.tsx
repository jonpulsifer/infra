import { Bookmark } from 'lucide-react';
import type { ComponentProps } from 'react';
import { Button } from '../button.tsx';
import { Separator } from '../separator.tsx';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '../tooltip.tsx';
import { cn } from '../utils.ts';

export function Checkpoint({
  className,
  children,
  ...props
}: ComponentProps<'div'>) {
  return (
    <div
      data-slot="checkpoint"
      className={cn(
        'flex min-w-0 w-full items-center gap-2.5 py-1 text-xs text-muted-foreground',
        className,
      )}
      {...props}
    >
      <div className="flex min-w-0 max-w-full items-center gap-1.5 rounded-xl border border-border bg-card px-2.5 py-1 shadow-xs">
        {children}
      </div>
      <Separator className="min-w-0 flex-1" />
    </div>
  );
}

export function CheckpointIcon({
  className,
  children,
  ...props
}: ComponentProps<'span'>) {
  return (
    <span
      data-slot="checkpoint-icon"
      className={cn(
        'inline-flex shrink-0 items-center text-muted-foreground',
        className,
      )}
      {...props}
    >
      {children ?? <Bookmark aria-hidden="true" className="size-3.5" />}
    </span>
  );
}

export function CheckpointTrigger({
  children,
  className,
  tooltip,
  variant = 'ghost',
  size = 'xs',
  ...props
}: ComponentProps<typeof Button> & {
  readonly tooltip?: string;
}) {
  const trigger = (
    <Button
      data-slot="checkpoint-trigger"
      type="button"
      variant={variant}
      size={size}
      className={cn('h-6 rounded-full px-2 text-xs', className)}
      {...props}
    >
      {children}
    </Button>
  );

  if (!tooltip) return trigger;

  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip>
        <TooltipTrigger asChild>{trigger}</TooltipTrigger>
        <TooltipContent>{tooltip}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
