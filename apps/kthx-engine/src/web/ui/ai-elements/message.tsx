import {
  Children,
  type ComponentProps,
  isValidElement,
  type ReactNode,
} from 'react';
import Markdown from 'react-markdown';
import { Bubble, BubbleContent } from '../bubble.tsx';
import { Button } from '../button.tsx';
import {
  Message as BaseMessage,
  MessageContent as BaseMessageContent,
  MessageHeader as BaseMessageHeader,
  MessageFooter,
} from '../message.tsx';
import { parseGfm } from '../parse-gfm.ts';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '../tooltip.tsx';
import { cn, normaliseUrl } from '../utils.ts';
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockCopyButton,
  CodeBlockFilename,
  CodeBlockHeader,
  CodeBlockTitle,
} from './code-block.tsx';

export type MessageRole = 'user' | 'assistant' | 'system';

function extractCodeBlock(children: ReactNode): {
  language: string;
  code: string;
} {
  for (const child of Children.toArray(children)) {
    if (!isValidElement<{ className?: string; children?: ReactNode }>(child)) {
      continue;
    }
    const cls = child.props.className ?? '';
    const match = /language-([^\s]+)/.exec(cls);
    const raw = Children.toArray(child.props.children)
      .map((item) => (typeof item === 'string' ? item : ''))
      .join('');
    return {
      language: match?.[1] ?? 'text',
      code: raw.replace(/\n$/, ''),
    };
  }
  return { language: 'text', code: '' };
}

export function Message({
  from,
  className,
  ...props
}: ComponentProps<'div'> & {
  from: MessageRole;
}) {
  return (
    <BaseMessage
      data-from={from}
      align={from === 'user' ? 'end' : 'start'}
      className={className}
      {...props}
    />
  );
}

export function MessageHeader({
  className,
  ...props
}: ComponentProps<typeof BaseMessageHeader>) {
  return <BaseMessageHeader className={className} {...props} />;
}

export function MessageContent({
  className,
  from = 'assistant',
  children,
  ...props
}: ComponentProps<'div'> & {
  from?: MessageRole;
}) {
  if (from === 'user') {
    return (
      <BaseMessageContent {...props}>
        <Bubble align="end" variant="muted">
          <BubbleContent className={cn('flex flex-col gap-2', className)}>
            {children}
          </BubbleContent>
        </Bubble>
      </BaseMessageContent>
    );
  }
  return (
    <BaseMessageContent className={className} {...props}>
      {children}
    </BaseMessageContent>
  );
}

export function MessageActions({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="message-actions"
      className={cn(
        'flex items-center gap-1 opacity-80 transition-opacity group-hover/message:opacity-100',
        className,
      )}
      {...props}
    />
  );
}

export function MessageAction({
  label,
  tooltip,
  className,
  children,
  ...props
}: ComponentProps<typeof Button> & {
  label?: string;
  tooltip?: string;
}) {
  const button = (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      aria-label={label ?? tooltip}
      className={cn('text-muted-foreground hover:text-foreground', className)}
      {...props}
    >
      {children}
    </Button>
  );

  if (!tooltip) return button;
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>{button}</TooltipTrigger>
        <TooltipContent>{tooltip}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

export function MessageToolbar({ className, ...props }: ComponentProps<'div'>) {
  return (
    <MessageFooter
      data-slot="message-toolbar"
      className={cn('px-0 pt-0.5', className)}
      {...props}
    />
  );
}

export function MessageResponse({
  children,
  className,
}: {
  children: string;
  className?: string;
}) {
  if (!children.trim()) return null;
  return (
    <div
      data-slot="message-response"
      className={cn(
        'min-w-0 space-y-2.5 break-words text-sm leading-relaxed',
        '[&_a]:underline [&_a]:underline-offset-4 [&_a:hover]:text-primary',
        '[&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground',
        '[&_code]:rounded-sm [&_code]:bg-muted [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.88em]',
        '[&_pre_code]:bg-transparent [&_pre_code]:p-0',
        '[&_ol]:list-decimal [&_ol]:space-y-1 [&_ol]:pl-5',
        '[&_ul]:list-disc [&_ul]:space-y-1 [&_ul]:pl-5',
        '[&_h1]:text-lg [&_h1]:font-semibold [&_h2]:text-base [&_h2]:font-semibold [&_h3]:text-sm [&_h3]:font-semibold',
        '[&_table]:w-full [&_table]:border-collapse [&_th]:border [&_th]:border-border [&_th]:bg-muted/60 [&_th]:px-2.5 [&_th]:py-1.5 [&_th]:text-left [&_th]:text-xs [&_td]:border [&_td]:border-border [&_td]:px-2.5 [&_td]:py-1.5',
        className,
      )}
    >
      <Markdown
        remarkPlugins={[parseGfm]}
        skipHtml
        components={{
          img: ({ alt }: { alt?: string }): ReactNode => (
            <span className="font-mono text-xs text-muted-foreground">
              {alt ?? ''}
            </span>
          ),
          pre: ({ children: preChildren }) => {
            const { language, code } = extractCodeBlock(preChildren);
            return (
              <CodeBlock code={code} language={language} className="my-3">
                <CodeBlockHeader>
                  <CodeBlockTitle>
                    <CodeBlockFilename>{language}</CodeBlockFilename>
                  </CodeBlockTitle>
                  <CodeBlockActions>
                    <CodeBlockCopyButton />
                  </CodeBlockActions>
                </CodeBlockHeader>
              </CodeBlock>
            );
          },
          a: ({ href, children: linkChildren }) => {
            const safe = href ? normaliseUrl(href) : '#';
            const external =
              safe.startsWith('http://') || safe.startsWith('https://');
            return (
              <a
                href={safe}
                target={external ? '_blank' : undefined}
                rel={external ? 'noreferrer noopener' : undefined}
              >
                {linkChildren}
              </a>
            );
          },
        }}
      >
        {children}
      </Markdown>
    </div>
  );
}
