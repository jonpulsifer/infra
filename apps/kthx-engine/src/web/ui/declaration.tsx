import { ChevronDown } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from './collapsible.tsx';
import { CopyButton } from './copy.tsx';
import { cn } from './utils.ts';

export function Declaration({
  title = 'Declaration',
  label,
  note,
  caveat,
  text,
}: {
  title?: string;
  label: string;
  note?: ReactNode;
  caveat?: string;
  text: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="flex w-full items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground">
        <span>{title}</span>
        <span className="ml-auto inline-flex items-center gap-1 font-mono">
          {open ? 'hide' : label}
          <ChevronDown
            aria-hidden="true"
            className={cn(
              'size-3.5 transition-transform duration-150',
              open && 'rotate-180',
            )}
          />
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-2 flex flex-col gap-2">
        {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}
        <pre className="overflow-x-auto rounded-md border border-border bg-muted/50 px-3 py-2 font-mono text-xs text-foreground">
          {text}
        </pre>
        {caveat ? (
          <p className="text-xs text-amber-600 dark:text-amber-400">{caveat}</p>
        ) : null}
        <div>
          <CopyButton value={text} label={label} />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
