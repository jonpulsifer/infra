import { useCallback, useSyncExternalStore } from 'react';

function subscribe(onChange: () => void): () => void {
  addEventListener('hashchange', onChange);
  return () => removeEventListener('hashchange', onChange);
}

function currentPath(): string {
  const raw = location.hash.replace(/^#/, '');
  return raw.startsWith('/') ? raw : `/${raw}`;
}

function serverPath(): string {
  return '/';
}

export interface Route {
  readonly path: string;
  readonly segments: readonly string[];
  navigate(path: string): void;
}

export function useRoute(): Route {
  const path = useSyncExternalStore(subscribe, currentPath, serverPath);

  const navigate = useCallback((next: string) => {
    location.hash = next;
  }, []);

  return {
    path,
    segments: path.split('/').filter(Boolean),
    navigate,
  };
}
