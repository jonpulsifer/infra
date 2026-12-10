import { Brain, ChevronDown } from 'lucide-react';
import { type ComponentProps, createContext, useContext } from 'react';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '../collapsible.tsx';
import { cn } from '../utils.ts';
import { MessageResponse } from './message.tsx';
import { Shimmer } from './shimmer.tsx';

const ReasoningContext = createContext<{
  isStreaming: boolean;
  duration?: number;
}>({ isStreaming: false });

export function Reasoning({
  isStreaming = false,
  duration,
  className,
  ...props
}: ComponentProps<typeof Collapsible> & {
  isStreaming?: boolean;
  duration?: number;
}) {
  return (
    <ReasoningContext.Provider value={{ isStreaming, duration }}>
      <Collapsible
        data-slot="reasoning"
        className={cn(
          'w-full rounded-lg border border-border-soft bg-secondary/35 px-3 py-2',
          className,
        )}
        {...props}
      />
    </ReasoningContext.Provider>
  );
}

export function ReasoningTrigger({
  label,
  className,
  ...props
}: ComponentProps<typeof CollapsibleTrigger> & {
  label?: string;
}) {
  const { isStreaming, duration } = useContext(ReasoningContext);
  const text =
    label ??
    (isStreaming
      ? 'Thinking…'
      : duration !== undefined
        ? `Thought for ${duration}s`
        : 'View thinking');

  return (
    <CollapsibleTrigger
      data-slot="reasoning-trigger"
      className={cn(
        'flex w-full items-center gap-2 text-left text-caption font-medium text-muted-foreground transition-colors hover:text-foreground',
        '[&[data-state=open]_svg.reasoning-chevron]:rotate-180',
        className,
      )}
      {...props}
    >
      <Brain className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">
        {isStreaming ? <Shimmer duration={1.5}>{text}</Shimmer> : text}
      </span>
      <ChevronDown
        aria-hidden="true"
        className="reasoning-chevron size-3.5 shrink-0 transition-transform duration-150"
      />
    </CollapsibleTrigger>
  );
}

export function ReasoningContent({
  children,
  className,
  ...props
}: ComponentProps<typeof CollapsibleContent> & {
  children: string;
}) {
  return (
    <CollapsibleContent
      data-slot="reasoning-content"
      className={cn(
        'mt-2 border-t border-border-soft pt-2.5 text-caption text-muted-foreground',
        className,
      )}
      {...props}
    >
      <MessageResponse className="text-caption text-muted-foreground">
        {children}
      </MessageResponse>
    </CollapsibleContent>
  );
}
