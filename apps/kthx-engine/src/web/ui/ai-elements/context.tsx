type ContextUsage = {
  readonly used: number;
  readonly limit: number;
  sizes?: { label: string; tokens: number }[];
};

function contextPercent({ used, limit }: ContextUsage) {
  return Math.round((100 * used) / limit);
}

export function ContextRing(usage: ContextUsage) {
  const percent = contextPercent(usage);
  return (
    <span className="inline-flex shrink-0 items-center gap-1 tabular-nums">
      <span className="sr-only">Context used: </span>
      <svg
        aria-hidden="true"
        viewBox="0 0 20 20"
        className="size-3.5 shrink-0 -rotate-90"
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
      {percent}%
    </span>
  );
}

export function ContextDetails({ used, limit, sizes }: ContextUsage) {
  const percent = contextPercent({ used, limit });
  const remaining = Math.max(0, limit - used);
  return (
    <div className="max-w-64 space-y-1 text-xs">
      <p className="font-medium tabular-nums">
        Context {percent}% · {used.toLocaleString()} / {limit.toLocaleString()}{' '}
        tokens
      </p>
      <p className="text-muted-foreground">
        Last model call · {remaining.toLocaleString()} tokens remaining
      </p>
      {!!sizes?.length && (
        <div className="space-y-1 border-t py-2">
          <p className="font-medium">Estimated input · tokens</p>
          {sizes.map(({ label, tokens }) => (
            <div
              key={label}
              className="flex justify-between gap-3 tabular-nums"
            >
              <span className="break-words">{label}</span>
              <span>{tokens.toLocaleString()}</span>
            </div>
          ))}
          <p className="text-muted-foreground">
            ~4 characters/token. Excludes images and output. Tool sizes are
            definitions only.
          </p>
        </div>
      )}
      <p className="text-muted-foreground">
        Includes cached input and output. Compression can start before the
        window fills.
      </p>
    </div>
  );
}
