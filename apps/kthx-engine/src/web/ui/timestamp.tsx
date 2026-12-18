import { useSyncExternalStore } from 'react';
import { elapsedSince } from '../../domain/elapsed.ts';

const TICK_MS = 30_000;

let now = Date.now();
let timer: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (timer === null) {
    timer = setInterval(() => {
      now = Date.now();
      for (const each of listeners) each();
    }, TICK_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0 || timer === null) return;
    clearInterval(timer);
    timer = null;
  };
}

function browserNow(): number | null {
  return now;
}

function serverNow(): number | null {
  return null;
}

export function Timestamp({
  at,
  when,
  compact = false,
  localTitle = false,
  className,
}: {
  readonly at: string;
  readonly compact?: boolean;
  readonly localTitle?: boolean;
  readonly when?: string;
  readonly className?: string;
}) {
  const clock = useSyncExternalStore(subscribe, browserNow, serverNow);
  const parsed = Date.parse(at);

  if (Number.isNaN(parsed)) {
    return when ? <span className={className}>{when}</span> : null;
  }

  const instant = new Date(parsed);
  const label =
    clock === null
      ? (when ?? (compact ? '' : instant.toISOString()))
      : elapsedSince(instant, new Date(clock), compact);

  return (
    <time
      dateTime={instant.toISOString()}
      title={
        localTitle && clock !== null
          ? instant.toLocaleString(undefined, {
              dateStyle: 'medium',
              timeStyle: 'long',
            })
          : instant.toISOString()
      }
      className={className}
    >
      {label}
    </time>
  );
}
