import { CircleAlertIcon } from 'lucide-react';
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '../trace.tsx';
import { CodeBlock } from './code-block.tsx';

export function StackTrace({ trace }: { readonly trace: string }) {
  return (
    <Trace data-slot="stack-trace" className="mt-1">
      <TraceCollapsible defaultOpen>
        <TraceCollapsibleTrigger className="text-xs">
          <TraceLine status="error" className="text-xs">
            <TraceIcon>
              <CircleAlertIcon />
            </TraceIcon>
            <TraceTitle>Failure details</TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <CodeBlock code={trace} className="max-h-48 text-destructive" />
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}
