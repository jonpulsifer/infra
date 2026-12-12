import type { ReactNode } from 'react';
import { cn } from './utils.ts';

export function Kbd({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        'inline-flex h-5 min-w-5 items-center justify-center rounded-sm',
        'bg-muted px-1 font-sans text-xs font-medium text-muted-foreground select-none',
        className,
      )}
    >
      {children}
    </kbd>
  );
}
