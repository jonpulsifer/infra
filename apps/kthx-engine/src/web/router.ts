import { useCallback, useSyncExternalStore } from 'react';
import { AGENTS_PATH } from './agents-path.ts';

export const ELEVENLABS_SIGN_IN = '/settings/mate/connections/elevenlabs';

function subscribe(onChange: () => void): () => void {
  addEventListener('hashchange', onChange);
  return () => removeEventListener('hashchange', onChange);
}

export function canonicalAgentsPath(path: string): string {
  return path.replace(/^\/(?:settings\/mate\/)?agents\/?(?=\?|$)/, AGENTS_PATH);
}

export function routePath(pathname = '/', hash = '', search = ''): string {
  const raw = hash.replace(/^#/, '');
  if (pathname === '/mate' && !raw.startsWith('/')) {
    const roster = /^settings\/agents\/?(?=\?|$)/;
    if (roster.test(raw)) return raw.replace(roster, AGENTS_PATH);
    if (raw === 'settings' || raw.startsWith('settings/'))
      return raw === 'settings'
        ? '/settings/account'
        : `/settings/mate/${raw.slice('settings/'.length)}`;
    return raw ? `/mate/${raw}` : '/mate';
  }
  if (!raw && canonicalAgentsPath(pathname) === AGENTS_PATH)
    return `${AGENTS_PATH}${search}`;
  return canonicalAgentsPath(raw.startsWith('/') ? raw : `/${raw}`);
}

function currentPath(): string {
  return routePath(location.pathname, location.hash, location.search);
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
