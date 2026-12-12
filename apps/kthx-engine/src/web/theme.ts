import { useCallback, useEffect, useSyncExternalStore } from 'react';

export type Theme = 'system' | 'light' | 'dark';

const KEY = 'kthx-engine.theme';
const OLD_KEY = 'spindrift.theme';

const listeners = new Set<() => void>();

function isTheme(value: string | null): value is Theme {
  return value === 'system' || value === 'light' || value === 'dark';
}

function read(): Theme {
  let stored = localStorage.getItem(KEY);
  if (stored === null) {
    stored = localStorage.getItem(OLD_KEY);
    if (isTheme(stored)) {
      localStorage.setItem(KEY, stored);
      localStorage.removeItem(OLD_KEY);
    }
  }
  return isTheme(stored) ? stored : 'dark';
}

function readOnServer(): Theme {
  return 'dark';
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}

function prefersDark(): boolean {
  if (
    typeof window === 'undefined' ||
    typeof window.matchMedia !== 'function'
  ) {
    return true;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  const isDark = theme === 'dark' || (theme === 'system' && prefersDark());
  root.classList.remove('light', 'dark');
  root.classList.add(isDark ? 'dark' : 'light');
  root.removeAttribute('data-theme');
}

export function restoreTheme(): void {
  applyTheme(read());
}

export function useTheme(): [Theme, (theme: Theme) => void] {
  const theme = useSyncExternalStore(subscribe, read, readOnServer);

  useEffect(() => {
    if (
      theme !== 'system' ||
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function'
    ) {
      return;
    }
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => applyTheme('system');
    query.addEventListener?.('change', onChange);
    return () => query.removeEventListener?.('change', onChange);
  }, [theme]);

  const set = useCallback((next: Theme) => {
    localStorage.setItem(KEY, next);
    localStorage.removeItem(OLD_KEY);
    applyTheme(next);
    for (const listener of listeners) listener();
  }, []);

  return [theme, set];
}
