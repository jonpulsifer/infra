import { ArrowUpRightIcon, GlobeIcon } from 'lucide-react';
import type { ComponentProps } from 'react';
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

export function Sources({
  className,
  children,
  ...props
}: ComponentProps<typeof TraceCollapsible>) {
  return (
    <Trace data-slot="sources" className={className}>
      <TraceCollapsible {...props}>{children}</TraceCollapsible>
    </Trace>
  );
}

export function SourcesTrigger({
  count,
  label,
  className,
  ...props
}: ComponentProps<typeof TraceCollapsibleTrigger> & {
  count: number;
  label?: string;
}) {
  return (
    <TraceCollapsibleTrigger
      data-slot="sources-trigger"
      className={cn('text-xs', className)}
      {...props}
    >
      <TraceLine>
        <TraceIcon>
          <GlobeIcon />
        </TraceIcon>
        <TraceTitle>
          {label ?? `Used ${count} source${count === 1 ? '' : 's'}`}
        </TraceTitle>
      </TraceLine>
    </TraceCollapsibleTrigger>
  );
}

export function SourcesContent({
  className,
  children,
  ...props
}: ComponentProps<typeof TraceCollapsibleContent>) {
  return (
    <TraceCollapsibleContent
      data-slot="sources-content"
      className={className}
      {...props}
    >
      <Trace className="gap-1.5">{children}</Trace>
    </TraceCollapsibleContent>
  );
}

export function Source({
  href,
  title,
  onClick,
  className,
}: {
  href: string;
  title?: string;
  onClick?: ComponentProps<'a'>['onClick'];
  className?: string;
}) {
  const external = href.startsWith('http://') || href.startsWith('https://');
  return (
    <a
      data-slot="source"
      href={href}
      target={external ? '_blank' : undefined}
      rel={external ? 'noreferrer noopener' : undefined}
      onClick={onClick}
      className={cn(
        'text-xs text-muted-foreground hover:text-foreground',
        className,
      )}
    >
      <TraceLine className="text-xs">
        <TraceTitle>{title ?? href}</TraceTitle>
        <TraceIcon>
          <ArrowUpRightIcon />
        </TraceIcon>
      </TraceLine>
    </a>
  );
}
