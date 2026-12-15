import { useCallback, useSyncExternalStore } from 'react';

export const ELEVENLABS_SIGN_IN = '/settings/mate/connections/elevenlabs';

function subscribe(onChange: () => void): () => void {
  addEventListener('hashchange', onChange);
  return () => removeEventListener('hashchange', onChange);
}

export function routePath(pathname: string, hash: string): string {
  const raw = hash.replace(/^#/, '');
  if (pathname === '/mate' && !raw.startsWith('/')) {
    if (raw === 'settings' || raw.startsWith('settings/'))
      return '/settings/mate';
    return raw ? `/mate/${raw}` : '/mate';
  }
  return raw.startsWith('/') ? raw : `/${raw}`;
}

function currentPath(): string {
  return routePath(location.pathname, location.hash);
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
