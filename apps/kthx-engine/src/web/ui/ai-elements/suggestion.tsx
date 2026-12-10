import type { ComponentProps } from 'react';
import { Button } from '../button.tsx';
import { cn } from '../utils.ts';

export function Suggestions({
  className,
  children,
  ...props
}: ComponentProps<'div'>) {
  return (
    <div
      data-slot="suggestions"
      className={cn('flex w-full flex-wrap items-center gap-2', className)}
      {...props}
    >
      {children}
    </div>
  );
}

export function Suggestion({
  suggestion,
  onClick,
  variant = 'outline',
  size = 'sm',
  className,
  children,
  ...props
}: Omit<ComponentProps<typeof Button>, 'onClick'> & {
  suggestion: string;
  onClick?: (suggestion: string) => void;
}) {
  return (
    <Button
      data-slot="suggestion"
      type="button"
      variant={variant}
      size={size}
      onClick={() => onClick?.(suggestion)}
      className={cn(
        'h-auto rounded-full px-3.5 py-1.5 text-caption font-medium text-subtle shadow-xs hover:border-primary/60 hover:text-foreground',
        className,
      )}
      {...props}
    >
      {children ?? suggestion}
    </Button>
  );
}
