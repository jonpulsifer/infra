import { BookOpen, ChevronDown, ExternalLink } from 'lucide-react';
import type { ComponentProps } from 'react';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '../collapsible.tsx';
import { cn } from '../utils.ts';

export function Sources({
  className,
  ...props
}: ComponentProps<typeof Collapsible>) {
  return (
    <Collapsible
      data-slot="sources"
      className={cn(
        'w-fit max-w-full rounded-lg border border-border-soft bg-card px-3 py-1.5 text-caption',
        className,
      )}
      {...props}
    />
  );
}

export function SourcesTrigger({
  count,
  label,
  className,
  ...props
}: ComponentProps<typeof CollapsibleTrigger> & {
  count: number;
  label?: string;
}) {
  return (
    <CollapsibleTrigger
      data-slot="sources-trigger"
      className={cn(
        'inline-flex items-center gap-2 font-medium text-muted-foreground transition-colors hover:text-foreground',
        '[&[data-state=open]_svg.sources-chevron]:rotate-180',
        className,
      )}
      {...props}
    >
      <BookOpen className="size-3.5 shrink-0" aria-hidden="true" />
      <span>{label ?? `Used ${count} source${count === 1 ? '' : 's'}`}</span>
      <ChevronDown
        aria-hidden="true"
        className="sources-chevron size-3.5 shrink-0 transition-transform duration-150"
      />
    </CollapsibleTrigger>
  );
}

export function SourcesContent({
  className,
  ...props
}: ComponentProps<typeof CollapsibleContent>) {
  return (
    <CollapsibleContent
      data-slot="sources-content"
      className={cn(
        'mt-2 flex flex-col gap-1.5 border-t border-border-soft pt-2',
        className,
      )}
      {...props}
    />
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
        'inline-flex items-center gap-1.5 text-caption text-accent-foreground hover:underline',
        className,
      )}
    >
      <ExternalLink className="size-3 shrink-0" aria-hidden="true" />
      <span className="truncate">{title ?? href}</span>
    </a>
  );
}
