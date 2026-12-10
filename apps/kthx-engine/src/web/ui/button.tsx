import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
import { cn } from './utils.ts';

const buttonVariants = cva(
  cn(
    'inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap',
    'rounded-md text-sm font-medium transition-all duration-100 ease-out outline-none',
    'focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50',
    'active:scale-[0.98]',
    'disabled:pointer-events-none disabled:opacity-50',
    '[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*="size-"])]:size-4',
  ),
  {
    variants: {
      variant: {
        default:
          'bg-primary text-primary-foreground shadow-xs hover:bg-primary/90',
        secondary:
          'bg-secondary text-secondary-foreground shadow-xs hover:bg-secondary/80',
        outline:
          'border border-border bg-card text-subtle shadow-xs hover:border-primary/60 hover:bg-secondary/50 hover:text-foreground',
        ghost: 'text-subtle hover:bg-secondary hover:text-foreground',
        destructive:
          'border border-destructive/60 bg-destructive-soft text-destructive shadow-xs hover:bg-destructive hover:text-background focus-visible:ring-destructive/30',
        link: 'text-accent-foreground underline-offset-4 hover:underline',
      },
      size: {
        xs: 'h-7 gap-1.5 rounded-sm px-2.5 text-caption',
        sm: 'h-8 gap-1.5 px-3 text-xs',
        default: 'h-9 px-4 py-2 text-sm',
        lg: 'h-10 px-5 text-sm',
        icon: 'size-9',
        'icon-xs': 'size-7 rounded-sm',
        'icon-sm': 'size-8',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
);

export type ButtonProps = ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean };

export function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: ButtonProps) {
  const Component = asChild ? Slot : 'button';
  return (
    <Component
      data-slot="button"
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  );
}

export { buttonVariants };
