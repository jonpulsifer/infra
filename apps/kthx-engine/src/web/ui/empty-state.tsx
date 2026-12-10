import type { ReactNode } from 'react';
import { cn } from './utils.ts';

export type EmptyTone = 'idle' | 'accent' | 'warning' | 'success';

const TONE = {
  idle: 'border-border text-foreground',
  accent: 'border-border text-foreground',
  warning: 'border-warning/40 text-warning',
  success: 'border-success/40 text-success',
} as const satisfies Record<EmptyTone, string>;

export function EmptyState({
  icon,
  title,
  children,
  action,
  tone = 'idle',
  className,
}: {
  readonly icon?: ReactNode;
  readonly title: string;
  readonly children?: ReactNode;
  readonly action?: ReactNode;
  readonly tone?: EmptyTone;
  readonly className?: string;
}) {
  return (
    <div
      data-slot="empty-state"
      className={cn(
        'flex flex-col items-center rounded-lg border border-dashed bg-card/50 px-6 py-10 text-center',
        TONE[tone],
        className,
      )}
    >
      {icon ? (
        <span
          aria-hidden="true"
          className="mb-3 flex size-10 items-center justify-center rounded-full border border-border bg-muted text-muted-foreground [&_svg]:size-5"
        >
          {icon}
        </span>
      ) : null}
      <p className="text-sm font-semibold text-foreground">{title}</p>
      {children ? (
        <p className="mt-1 max-w-md text-sm text-muted-foreground">
          {children}
        </p>
      ) : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}
