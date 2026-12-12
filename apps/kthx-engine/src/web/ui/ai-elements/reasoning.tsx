import { BrainIcon, LoaderCircleIcon } from 'lucide-react';
import { type ComponentProps, createContext, useContext } from 'react';
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '../trace.tsx';
import { cn } from '../utils.ts';
import { MessageResponse } from './message.tsx';

const ReasoningContext = createContext<{
  isStreaming: boolean;
  duration?: number;
}>({ isStreaming: false });

export function Reasoning({
  isStreaming = false,
  duration,
  className,
  children,
  ...props
}: ComponentProps<typeof TraceCollapsible> & {
  isStreaming?: boolean;
  duration?: number;
}) {
  return (
    <ReasoningContext.Provider value={{ isStreaming, duration }}>
      <Trace data-slot="reasoning" className={className}>
        <TraceCollapsible {...props}>{children}</TraceCollapsible>
      </Trace>
    </ReasoningContext.Provider>
  );
}

export function ReasoningTrigger({
  label,
  className,
  ...props
}: ComponentProps<typeof TraceCollapsibleTrigger> & {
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
    <TraceCollapsibleTrigger
      data-slot="reasoning-trigger"
      className={cn('text-xs', className)}
      {...props}
    >
      <TraceLine status={isStreaming ? 'running' : undefined}>
        <TraceIcon>
          {isStreaming ? (
            <LoaderCircleIcon className="animate-spin" />
          ) : (
            <BrainIcon />
          )}
        </TraceIcon>
        <TraceTitle>{text}</TraceTitle>
      </TraceLine>
    </TraceCollapsibleTrigger>
  );
}

export function ReasoningContent({
  children,
  className,
  ...props
}: ComponentProps<typeof TraceCollapsibleContent> & {
  children: string;
}) {
  return (
    <TraceCollapsibleContent
      data-slot="reasoning-content"
      className={cn('text-xs', className)}
      {...props}
    >
      <MessageResponse className="text-xs text-muted-foreground">
        {children}
      </MessageResponse>
    </TraceCollapsibleContent>
  );
}
