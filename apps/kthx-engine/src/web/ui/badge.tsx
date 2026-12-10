import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
import { cn } from './utils.ts';

const badgeVariants = cva(
  cn(
    'inline-flex w-fit shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full',
    'px-2.5 py-0.5 text-xs font-medium leading-4 transition-colors',
    '[&>svg]:pointer-events-none [&>svg]:size-3',
  ),
  {
    variants: {
      tone: {
        success: 'border border-success/25 bg-success-soft text-success',
        warning: 'border border-warning/25 bg-warning-soft text-warning',
        destructive:
          'border border-destructive/25 bg-destructive-soft text-destructive',
        idle: 'border border-border bg-secondary text-muted-foreground',
        accent: 'border border-border bg-accent text-accent-foreground',
      },
      variant: {
        default: '',
        outline: 'border-border bg-transparent text-foreground',
        secondary: 'border-transparent bg-secondary text-secondary-foreground',
      },
    },
    defaultVariants: { tone: 'idle', variant: 'default' },
  },
);

export type BadgeProps = ComponentProps<'span'> &
  VariantProps<typeof badgeVariants>;

export function Badge({ className, tone, variant, ...props }: BadgeProps) {
  return (
    <span
      data-slot="badge"
      className={cn(badgeVariants({ tone, variant }), className)}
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
