import type { ReactNode } from 'react';
import { useEffect, useRef } from 'react';
import type { LogLine } from '../../commands/views.ts';
import { cn } from '../ui/utils.ts';

const TONE = {
  error: 'text-terminal-destructive',
  muted: 'text-terminal-muted',
} as const;

const FOLLOW_SLACK_PX = 120;

export function LogPane({
  lines,
  follow = false,
  className,
}: {
  lines: readonly LogLine[];
  follow?: boolean;
  className?: string;
}) {
  const pane = useRef<HTMLPreElement>(null);

  useEffect(() => {
    const node = pane.current;
    if (!follow || node === null) return;
    const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
    if (distance > FOLLOW_SLACK_PX) return;
    node.scrollTop = node.scrollHeight;
  }, [follow, lines]);

  return (
    <pre
      ref={pane}
      className={cn(
        'overflow-x-auto rounded-lg bg-terminal px-3.5 py-3',
        'text-[12.5px] leading-[1.65] text-terminal-foreground',
        follow && 'max-h-[420px] overflow-y-auto scroll-smooth',
        className,
      )}
    >
      {lines.map((line, index) => (
        <span key={index} className={line.tone ? TONE[line.tone] : undefined}>
          {line.text}
          {'\n'}
        </span>
      ))}
    </pre>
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
        'text-[12.5px] text-subtle',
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
