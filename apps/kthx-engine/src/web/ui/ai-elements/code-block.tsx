import { Check, Copy, Terminal } from 'lucide-react';
import {
  type ComponentProps,
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { Button } from '../button.tsx';
import { cn } from '../utils.ts';

const CodeBlockContext = createContext<{ code: string }>({ code: '' });

export function CodeBlock({
  code,
  language,
  showLineNumbers = false,
  className,
  children,
  ...props
}: ComponentProps<'div'> & {
  code: string;
  language?: string;
  showLineNumbers?: boolean;
}) {
  const lines = code.split('\n');
  return (
    <CodeBlockContext.Provider value={{ code }}>
      <div
        data-slot="code-block"
        data-language={language}
        className={cn(
          'group relative w-full overflow-hidden rounded-lg border border-border bg-terminal text-terminal-foreground shadow-xs',
          className,
        )}
        {...props}
      >
        {children}
        <div className="overflow-x-auto p-3.5 font-mono text-[12.5px] leading-relaxed">
          {showLineNumbers ? (
            <table className="w-full border-collapse">
              <tbody>
                {lines.map((line, index) => (
                  <tr key={index}>
                    <td className="w-8 select-none pr-3 text-right text-terminal-muted tabular-nums">
                      {index + 1}
                    </td>
                    <td className="whitespace-pre">{line}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <pre className="m-0 whitespace-pre">
              <code>{code}</code>
            </pre>
          )}
        </div>
      </div>
    </CodeBlockContext.Provider>
  );
}

export function CodeBlockHeader({
  className,
  ...props
}: ComponentProps<'div'>) {
  return (
    <div
      data-slot="code-block-header"
      className={cn(
        'flex items-center justify-between gap-2 border-b border-border/60 bg-black/20 px-3.5 py-2 text-caption text-terminal-muted',
        className,
      )}
      {...props}
    />
  );
}

export function CodeBlockTitle({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="code-block-title"
      className={cn(
        'flex items-center gap-2 font-mono text-caption',
        className,
      )}
      {...props}
    />
  );
}

export function CodeBlockFilename({
  className,
  children,
  ...props
}: ComponentProps<'span'>) {
  return (
    <span
      data-slot="code-block-filename"
      className={cn(
        'inline-flex items-center gap-1.5 text-terminal-foreground',
        className,
      )}
      {...props}
    >
      <Terminal className="size-3.5 text-terminal-muted" aria-hidden="true" />
      {children}
    </span>
  );
}

export function CodeBlockActions({
  className,
  ...props
}: ComponentProps<'div'>) {
  return (
    <div
      data-slot="code-block-actions"
      className={cn('ml-auto flex items-center gap-1', className)}
      {...props}
    />
  );
}

export function CodeBlockCopyButton({
  onCopy,
  onError,
  timeout = 2000,
  className,
  children,
  ...props
}: Omit<ComponentProps<typeof Button>, 'onError'> & {
  onCopy?: () => void;
  onError?: (error: Error) => void;
  timeout?: number;
}) {
  const { code } = useContext(CodeBlockContext);
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      onCopy?.();
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), timeout);
    } catch (error) {
      onError?.(error instanceof Error ? error : new Error('Copy failed'));
    }
  };

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      aria-label={copied ? 'Copied' : 'Copy code'}
      onClick={copy}
      className={cn(
        'text-terminal-muted hover:bg-white/10 hover:text-terminal-foreground',
        className,
      )}
      {...props}
    >
      {children ??
        (copied ? (
          <Check className="size-3.5 text-success" />
        ) : (
          <Copy className="size-3.5" />
        ))}
    </Button>
  );
}
