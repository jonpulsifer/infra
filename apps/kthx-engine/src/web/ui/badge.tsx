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
        success:
          'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
        warning:
          'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400',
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
