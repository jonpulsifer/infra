import { BookmarkIcon } from 'lucide-react';
import type { ComponentProps } from 'react';
import { Button } from '../button.tsx';
import { Marker, MarkerContent, MarkerIcon } from '../marker.tsx';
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
    <Marker
      variant="separator"
      data-slot="checkpoint"
      className={cn(
        'min-w-0 py-1 text-xs before:bg-current/25 after:bg-current/25 before:min-w-4 after:min-w-4',
        className,
      )}
      {...props}
    >
      <MarkerContent className="inline-flex min-w-0 max-w-full flex-wrap items-center justify-center gap-1.5 group-data-[variant=separator]/marker:flex-initial">
        {children}
      </MarkerContent>
    </Marker>
  );
}

export function CheckpointIcon({
  className,
  children,
  ...props
}: ComponentProps<'span'>) {
  return (
    <MarkerIcon
      data-slot="checkpoint-icon"
      className={cn('inline-flex items-center', className)}
      {...props}
    >
      {children ?? <BookmarkIcon aria-hidden="true" className="size-3.5" />}
    </MarkerIcon>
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
      className={className}
      {...props}
    >
      {children}
    </Button>
  );

  if (!tooltip) return trigger;

  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>{trigger}</TooltipTrigger>
        <TooltipContent>{tooltip}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
