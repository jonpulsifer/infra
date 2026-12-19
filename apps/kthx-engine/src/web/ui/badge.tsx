import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
import { cn } from './utils.ts';

const badgeVariants = cva(
  'inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full border border-transparent px-2 py-0.5 text-xs font-medium whitespace-nowrap transition-all [&>svg]:pointer-events-none [&>svg]:size-3',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground',
        secondary: 'bg-secondary text-secondary-foreground',
        destructive:
          'bg-destructive/10 text-destructive dark:bg-destructive/20',
        outline: 'border-border text-foreground',
      },
      tone: {
        success: 'border-status-live/30 bg-status-live/10 text-status-live',
        warning:
          'border-status-building/30 bg-status-building/10 text-status-building',
        destructive: 'border-destructive/30 bg-destructive/10 text-destructive',
        idle: 'border-border bg-secondary text-muted-foreground',
        accent: 'border-border bg-accent text-accent-foreground',
      },
    },
    defaultVariants: { variant: 'outline' },
  },
);

export type BadgeProps = ComponentProps<'span'> &
  VariantProps<typeof badgeVariants>;

export function Badge({ className, tone, variant, ...props }: BadgeProps) {
  const resolvedVariant =
    variant ?? (tone === undefined ? 'default' : 'outline');
  return (
    <span
      data-slot="badge"
      className={cn(
        badgeVariants({ variant: resolvedVariant, tone }),
        className,
      )}
      {...props}
    />
  );
}

export { badgeVariants };

export function Dot({
  pulse = false,
  hollow = false,
  className,
  ...props
}: ComponentProps<'span'> & { pulse?: boolean; hollow?: boolean }) {
  return (
    <span
      data-slot="dot"
      className={cn(
        'size-[7px] shrink-0 rounded-full',
        hollow ? 'border border-current bg-transparent' : 'bg-current',
        pulse && 'motion-safe:animate-pulse',
        className,
      )}
      {...props}
    />
  );
}
