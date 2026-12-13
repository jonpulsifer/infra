import { RotateCcw, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { Octopus } from '../components/identity.tsx';
import { Wordmark } from '../components/wordmark.tsx';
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
  layout = 'inline',
}: {
  readonly title: string;
  readonly code?: string;
  readonly message: ReactNode;
  readonly onRetry?: () => void;
  readonly secondary?: ReactNode;
  readonly className?: string;
  readonly layout?: 'inline' | 'screen';
}) {
  const actions =
    onRetry || secondary ? (
      <div className="flex flex-wrap items-center gap-2">
        {onRetry ? (
          <Button
            type="button"
            size={layout === 'screen' ? 'default' : 'sm'}
            variant={layout === 'screen' ? 'default' : 'outline'}
            onClick={onRetry}
          >
            <RotateCcw aria-hidden="true" className="size-3.5" />
            Try again
          </Button>
        ) : null}
        {secondary}
      </div>
    ) : null;

  if (layout === 'screen') {
    return (
      <div
        role="alert"
        className={cn(
          'relative isolate mx-auto w-full max-w-2xl overflow-hidden rounded-2xl border border-brand/25 bg-card p-6 text-card-foreground sm:p-10',
          className,
        )}
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_top_right,var(--color-brand),transparent_65%)] opacity-15"
        />
        <div className="flex items-center justify-between gap-4">
          <Wordmark setting="rail" />
          <span className="rounded-full border border-brand/25 bg-background/60 p-3">
            <Octopus className="size-8" />
          </span>
        </div>
        <div className="mt-6 space-y-2">
          <div className="font-mono text-xs tracking-widest text-muted-foreground">
            {code ?? 'ERROR'}
          </div>
          <h1 className="break-words font-display text-3xl font-bold tracking-tight sm:text-4xl">
            {title}
          </h1>
          <div className="max-w-prose break-words text-sm leading-relaxed text-muted-foreground">
            {message}
          </div>
        </div>
        {actions ? <div className="mt-6">{actions}</div> : null}
      </div>
    );
  }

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
        {actions}
      </AlertDescription>
    </Alert>
  );
}
