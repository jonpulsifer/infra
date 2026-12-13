import { CheckIcon, CopyIcon, TerminalIcon } from 'lucide-react';
import {
  type ComponentProps,
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { Button } from '../button.tsx';
import {
  CodeBlock as BaseCodeBlock,
  CodeBlockActions as BaseCodeBlockActions,
  CodeBlockContent as BaseCodeBlockContent,
  CodeBlockHeader as BaseCodeBlockHeader,
  CodeBlockTitle as BaseCodeBlockTitle,
} from '../code-block.tsx';
import { cn } from '../utils.ts';
import { HighlightedCode } from './syntax.tsx';

const CodeBlockContext = createContext<{ code: string }>({ code: '' });

export function CodeBlock({
  code,
  language,
  filename,
  showLineNumbers = false,
  className,
  children,
  ...props
}: ComponentProps<'div'> & {
  code: string;
  language?: string;
  filename?: string;
  showLineNumbers?: boolean;
}) {
  return (
    <CodeBlockContext.Provider value={{ code }}>
      <BaseCodeBlock
        data-language={language}
        data-filename={filename}
        className={cn('bg-muted/40', className)}
        {...props}
      >
        {children}
        <BaseCodeBlockContent lineNumbers={showLineNumbers} className="text-xs">
          {!showLineNumbers &&
          (filename || (language && language !== 'text')) &&
          code.length <= 50_000 ? (
            <HighlightedCode
              key={JSON.stringify([code, language, filename])}
              code={code}
              language={language}
              filename={filename}
            />
          ) : (
            code
          )}
        </BaseCodeBlockContent>
      </BaseCodeBlock>
    </CodeBlockContext.Provider>
  );
}

export function CodeBlockHeader({
  className,
  ...props
}: ComponentProps<typeof BaseCodeBlockHeader>) {
  return (
    <BaseCodeBlockHeader
      className={cn('border-b border-border pb-2.5', className)}
      {...props}
    />
  );
}

export function CodeBlockTitle({
  className,
  ...props
}: ComponentProps<typeof BaseCodeBlockTitle>) {
  return (
    <BaseCodeBlockTitle
      className={cn('flex items-center gap-2 font-mono text-xs', className)}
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
        'inline-flex items-center gap-1.5 text-foreground',
        className,
      )}
      {...props}
    >
      <TerminalIcon
        className="size-3.5 text-muted-foreground"
        aria-hidden="true"
      />
      {children}
    </span>
  );
}

export function CodeBlockActions({
  className,
  ...props
}: ComponentProps<typeof BaseCodeBlockActions>) {
  return (
    <BaseCodeBlockActions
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
      data-slot="code-block-copy-button"
      type="button"
      variant="ghost"
      size="icon-xs"
      aria-label={copied ? 'Copied' : 'Copy code'}
      onClick={copy}
      className={cn('text-muted-foreground hover:text-foreground', className)}
      {...props}
    >
      {children ??
        (copied ? (
          <CheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
        ) : (
          <CopyIcon className="size-3.5" />
        ))}
    </Button>
  );
}
