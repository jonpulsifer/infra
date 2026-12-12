import { AlertTriangle, CheckCircle2, Info, XCircle } from 'lucide-react';
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { Button } from './button.tsx';
import { cn } from './utils.ts';

export type Tone = 'success' | 'warning' | 'destructive' | 'accent';

export interface Toast {
  readonly id: string;
  readonly tone: Tone;
  readonly title: string;
  readonly detail?: string;
  readonly action?: { readonly label: string; readonly onSelect: () => void };
}

const DWELL_MS = 6_000;

const DWELL_DESTRUCTIVE_MS = 12_000;

let toasts: readonly Toast[] = [];
const listeners = new Set<() => void>();

const NONE: readonly Toast[] = [];

let sequence = 0;

export function notify(toast: Omit<Toast, 'id'>): void {
  sequence += 1;
  toasts = [...toasts, { ...toast, id: `toast:${sequence}` }];
  for (const listener of listeners) listener();
}

export function dismissToast(id: string): void {
  const remaining = toasts.filter((toast) => toast.id !== id);
  if (remaining.length === toasts.length) return;
  toasts = remaining;
  for (const listener of listeners) listener();
}

export function activeToasts(): readonly Toast[] {
  return toasts;
}

export function onToastChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function ToastIcon({ tone }: { tone: Tone }) {
  switch (tone) {
    case 'success':
      return (
        <CheckCircle2
          aria-hidden="true"
          className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
        />
      );
    case 'warning':
      return (
        <AlertTriangle
          aria-hidden="true"
          className="size-4 shrink-0 text-amber-600 dark:text-amber-400"
        />
      );
    case 'destructive':
      return (
        <XCircle
          aria-hidden="true"
          className="size-4 shrink-0 text-destructive"
        />
      );
    case 'accent':
      return (
        <Info
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
      );
  }
}

export function ToastHost() {
  const items = useSyncExternalStore(onToastChange, activeToasts, () => NONE);

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Recent results"
      className="pointer-events-none fixed inset-x-0 bottom-0 z-50 flex flex-col items-center gap-2 p-4 sm:items-end"
    >
      {items.map((toast) => (
        <ToastRow key={toast.id} toast={toast} />
      ))}
    </div>
  );
}

function ToastRow({ toast }: { toast: Toast }) {
  const dismiss = useCallback(() => dismissToast(toast.id), [toast.id]);

  useEffect(() => {
    const timer = setTimeout(
      dismiss,
      toast.tone === 'destructive' ? DWELL_DESTRUCTIVE_MS : DWELL_MS,
    );
    return () => clearTimeout(timer);
  }, [dismiss, toast.tone]);

  return (
    <div
      className={cn(
        'pointer-events-auto w-full max-w-sm rounded-lg border border-border bg-card px-4 py-3 text-card-foreground shadow-lg',
        'motion-safe:animate-rise',
      )}
    >
      <div className="flex items-start gap-2.5">
        <div className="mt-0.5">
          <ToastIcon tone={toast.tone} />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-foreground">{toast.title}</p>
          {toast.detail ? (
            <p className="mt-0.5 text-xs text-muted-foreground">
              {toast.detail}
            </p>
          ) : null}
        </div>
      </div>
      <div className="mt-2.5 flex items-center gap-2">
        {toast.action ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              toast.action?.onSelect();
              dismiss();
            }}
          >
            {toast.action.label}
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" className="ml-auto" onClick={dismiss}>
          Dismiss
        </Button>
      </div>
    </div>
  );
}
