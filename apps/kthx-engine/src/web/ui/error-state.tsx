import { RotateCcw, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { Alert, AlertDescription, AlertTitle } from './alert.tsx';
import { Button } from './button.tsx';
import { cn } from './utils.ts';

export function ErrorState({
  title,
  code,
  message,
  onRetry,
  secondary,
  className,
}: {
  readonly title: string;
  readonly code?: string;
  readonly message: ReactNode;
  readonly onRetry?: () => void;
  readonly secondary?: ReactNode;
  readonly className?: string;
}) {
  return (
    <Alert variant="destructive" className={cn('p-4', className)}>
      <TriangleAlert aria-hidden="true" />
      <AlertTitle className="flex items-center gap-2 text-sm">
        <span>{title}</span>
        {code ? (
          <span className="font-mono text-xs font-normal text-muted-foreground">
            {code}
          </span>
        ) : null}
      </AlertTitle>
      <AlertDescription className="mt-1 gap-3 text-sm text-foreground/85">
        <p>{message}</p>
        {onRetry || secondary ? (
          <div className="flex flex-wrap items-center gap-2">
            {onRetry ? (
              <Button size="sm" variant="outline" onClick={onRetry}>
                <RotateCcw aria-hidden="true" className="size-3.5" />
                Try again
              </Button>
            ) : null}
            {secondary}
          </div>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
