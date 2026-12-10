import { cn } from './utils.ts';

export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      data-slot="skeleton"
      aria-hidden="true"
      className={cn(
        'motion-safe:animate-pulse rounded-md bg-secondary',
        'h-4 w-full',
        className,
      )}
    />
  );
}

export function SkeletonText({ lines = 3 }: { lines?: number }) {
  return (
    <div className="flex flex-col gap-2">
      {Array.from({ length: Math.max(1, lines) }, (_, index) => (
        <Skeleton
          key={index}
          className={index === lines - 1 ? 'h-3 w-2/5' : 'h-3'}
        />
      ))}
    </div>
  );
}

export function SkeletonRows({ rows = 6 }: { rows?: number }) {
  return (
    <div className="flex flex-col divide-y divide-border-soft">
      {Array.from({ length: Math.max(1, rows) }, (_, index) => (
        <div key={index} className="flex items-center gap-4 px-3 py-2.5">
          <Skeleton className="h-3 w-1/4" />
          <Skeleton className="h-3 w-1/3" />
          <Skeleton className="ml-auto h-3 w-16" />
        </div>
      ))}
    </div>
  );
}
