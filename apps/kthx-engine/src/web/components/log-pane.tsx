import type { ReactNode } from 'react';
import type { LogLine } from '../../commands/views.ts';
import {
  Terminal,
  TerminalActions,
  TerminalContent,
  TerminalCopyButton,
  TerminalHeader,
  TerminalStatus,
  TerminalTitle,
} from '../ui/ai-elements/terminal.tsx';
import { cn } from '../ui/utils.ts';

export function LogPane({
  lines,
  follow = false,
  title,
  className,
}: {
  lines: readonly LogLine[];
  follow?: boolean;
  title?: string;
  className?: string;
}) {
  return (
    <Terminal lines={lines} isStreaming={follow} className={className}>
      {title ? (
        <TerminalHeader>
          <TerminalTitle>{title}</TerminalTitle>
          <TerminalActions>
            {follow ? <TerminalStatus label="Streaming" /> : null}
            <TerminalCopyButton />
          </TerminalActions>
        </TerminalHeader>
      ) : null}
      <TerminalContent lines={lines} follow={follow} />
    </Terminal>
  );
}

export function Notice({
  tone = 'accent',
  label,
  children,
}: {
  tone?: 'accent' | 'destructive';
  label?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        'flex items-start gap-2.5 rounded-r-md border-l-2 bg-secondary px-3 py-2.5',
        'text-[12.5px] text-muted-foreground',
        tone === 'accent' ? 'border-l-primary' : 'border-l-destructive',
      )}
    >
      {label ? (
        <span
          className={cn(
            'shrink-0 font-mono font-semibold',
            tone === 'accent' ? 'text-accent-foreground' : 'text-destructive',
          )}
        >
          {label}
        </span>
      ) : null}
      <span>{children}</span>
    </div>
  );
}

export { EmptyState } from '../ui/empty-state.tsx';
