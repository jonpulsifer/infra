import { Check, Copy, Terminal as TerminalIcon } from 'lucide-react';
import {
  type ComponentProps,
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { Badge, Dot } from '../badge.tsx';
import { Button } from '../button.tsx';
import { cn } from '../utils.ts';
import { Shimmer } from './shimmer.tsx';

export interface TerminalLine {
  readonly text: string;
  readonly tone?: 'muted' | 'error';
}

const TerminalContext = createContext<{
  output: string;
  isStreaming: boolean;
}>({
  output: '',
  isStreaming: false,
});

function formatLines(output?: string, lines?: readonly TerminalLine[]): string {
  if (output !== undefined) return output;
  if (!lines) return '';
  return lines.map((line) => line.text).join('\n');
}

export function Terminal({
  output,
  lines,
  isStreaming = false,
  className,
  children,
  ...props
}: ComponentProps<'div'> & {
  readonly output?: string;
  readonly lines?: readonly TerminalLine[];
  readonly isStreaming?: boolean;
}) {
  const combined = formatLines(output, lines);
  return (
    <TerminalContext.Provider value={{ output: combined, isStreaming }}>
      <div
        data-slot="terminal"
        className={cn(
          'flex w-full flex-col overflow-hidden rounded-lg border border-border bg-terminal text-terminal-foreground shadow-xs',
          className,
        )}
        {...props}
      >
        {children}
      </div>
    </TerminalContext.Provider>
  );
}

export function TerminalHeader({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="terminal-header"
      className={cn(
        'flex items-center justify-between gap-2 border-b border-white/10 bg-black/25 px-3.5 py-2 text-xs text-terminal-muted',
        className,
      )}
      {...props}
    />
  );
}

export function TerminalTitle({
  className,
  children = 'Terminal',
  ...props
}: ComponentProps<'div'>) {
  return (
    <div
      data-slot="terminal-title"
      className={cn(
        'flex min-w-0 items-center gap-2 font-mono text-xs text-terminal-foreground',
        className,
      )}
      {...props}
    >
      <TerminalIcon
        aria-hidden="true"
        className="size-3.5 shrink-0 text-terminal-muted"
      />
      <span className="truncate">{children}</span>
    </div>
  );
}

export function TerminalStatus({
  label,
  className,
}: {
  readonly label?: string;
  readonly className?: string;
}) {
  const { isStreaming } = useContext(TerminalContext);
  if (!isStreaming && !label) return null;
  return (
    <Badge
      tone={isStreaming ? 'warning' : 'idle'}
      className={cn(
        'border-white/15 bg-white/10 text-terminal-foreground',
        className,
      )}
    >
      {isStreaming ? <Dot pulse /> : <Dot />}
      {isStreaming ? (
        <Shimmer duration={1.5}>{label ?? 'Live'}</Shimmer>
      ) : (
        label
      )}
    </Badge>
  );
}

export function TerminalActions({
  className,
  ...props
}: ComponentProps<'div'>) {
  return (
    <div
      data-slot="terminal-actions"
      className={cn('ml-auto flex items-center gap-1.5', className)}
      {...props}
    />
  );
}

export function TerminalCopyButton({
  className,
  ...props
}: ComponentProps<typeof Button>) {
  const { output } = useContext(TerminalContext);
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(output);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {}
  };

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      aria-label={copied ? 'Copied output' : 'Copy output'}
      onClick={() => void copy()}
      className={cn(
        'text-terminal-muted hover:bg-white/10 hover:text-terminal-foreground',
        className,
      )}
      {...props}
    >
      {copied ? (
        <Check className="size-3.5 text-success" />
      ) : (
        <Copy className="size-3.5" />
      )}
    </Button>
  );
}

const LINE_TONE = {
  error: 'text-terminal-destructive',
  muted: 'text-terminal-muted',
} as const;

export function TerminalContent({
  lines,
  follow = false,
  className,
  children,
}: {
  readonly lines?: readonly TerminalLine[];
  readonly follow?: boolean;
  readonly className?: string;
  readonly children?: string;
}) {
  const { output } = useContext(TerminalContext);
  const pane = useRef<HTMLPreElement>(null);

  useEffect(() => {
    const node = pane.current;
    if (!follow || node === null) return;
    const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
    if (distance > 120) return;
    node.scrollTop = node.scrollHeight;
  }, [follow, lines, output]);

  const text = children ?? output;

  return (
    <pre
      ref={pane}
      data-slot="terminal-content"
      className={cn(
        'overflow-x-auto px-3.5 py-3 font-mono text-[12.5px] leading-[1.65] text-terminal-foreground',
        follow && 'max-h-[420px] overflow-y-auto scroll-smooth',
        className,
      )}
    >
      {lines
        ? lines.map((line, index) => (
            <span
              key={index}
              className={line.tone ? LINE_TONE[line.tone] : undefined}
            >
              {line.text}
              {'\n'}
            </span>
          ))
        : text}
    </pre>
  );
}
