import type { ReactNode } from 'react';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from './empty.tsx';
import { cn } from './utils.ts';

export type EmptyTone = 'idle' | 'accent' | 'warning' | 'success';

const TONE = {
  idle: 'border-border text-foreground',
  accent: 'border-border text-foreground',
  warning: 'border-amber-500/40 text-amber-600 dark:text-amber-400',
  success: 'border-emerald-500/40 text-emerald-600 dark:text-emerald-400',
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
    <Empty
      data-slot="empty-state"
      className={cn('border px-6 py-10', TONE[tone], className)}
    >
      <EmptyHeader>
        {icon ? <EmptyMedia variant="icon">{icon}</EmptyMedia> : null}
        <EmptyTitle>{title}</EmptyTitle>
        {children ? <EmptyDescription>{children}</EmptyDescription> : null}
      </EmptyHeader>
      {action ? <EmptyContent>{action}</EmptyContent> : null}
    </Empty>
  );
}
