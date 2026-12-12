import { CheckIcon, CopyIcon, Terminal as TerminalIcon } from 'lucide-react';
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
import { CodeBlock as BaseCodeBlock } from '../code-block.tsx';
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
      <BaseCodeBlock
        data-slot="terminal"
        className={cn('bg-muted/40', className)}
        {...props}
      >
        {children}
      </BaseCodeBlock>
    </TerminalContext.Provider>
  );
}

export function TerminalHeader({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="terminal-header"
      className={cn(
        'flex items-center justify-between gap-2 border-b border-border px-3 py-2 text-xs text-muted-foreground',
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
        'flex min-w-0 items-center gap-2 font-mono text-xs text-foreground',
        className,
      )}
      {...props}
    >
      <TerminalIcon
        aria-hidden="true"
        className="size-3.5 shrink-0 text-muted-foreground"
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
    <Badge tone={isStreaming ? 'warning' : 'idle'} className={className}>
      <Dot pulse={isStreaming} />
      {isStreaming ? <Shimmer>{label ?? 'Live'}</Shimmer> : label}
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
      className={cn('text-muted-foreground hover:text-foreground', className)}
      {...props}
    >
      {copied ? (
        <CheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
      ) : (
        <CopyIcon className="size-3.5" />
      )}
    </Button>
  );
}

const LINE_TONE = {
  error: 'text-destructive',
  muted: 'text-muted-foreground',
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
        'overflow-x-auto px-3 py-3 font-mono text-xs leading-relaxed text-foreground',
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
