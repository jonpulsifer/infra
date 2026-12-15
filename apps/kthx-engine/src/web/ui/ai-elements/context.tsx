import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '../tooltip.tsx';

export function Context({
  used,
  limit,
}: {
  readonly used: number;
  readonly limit: number;
}) {
  const percent = Math.round((100 * used) / limit);
  const remaining = Math.max(0, limit - used);
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            data-slot="context"
            className="inline-flex items-center gap-1.5 text-xs tabular-nums text-muted-foreground"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 20 20"
              className="size-4 -rotate-90"
              fill="none"
              stroke="currentColor"
              strokeWidth="3"
            >
              <circle cx="10" cy="10" r="8" opacity=".2" />
              <circle
                cx="10"
                cy="10"
                r="8"
                pathLength="100"
                strokeDasharray={`${Math.min(100, percent)} 100`}
                className={percent >= 90 ? 'text-destructive' : 'text-primary'}
              />
            </svg>
            Context {percent}% · {used.toLocaleString()} /{' '}
            {limit.toLocaleString()}
          </button>
        </TooltipTrigger>
        <TooltipContent>
          Last model call · {remaining.toLocaleString()} tokens remaining
          <br />
          Includes cached input and output. Compression can start before the
          window fills.
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
