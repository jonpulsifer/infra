import { useSyncExternalStore } from 'react';
import { AGENTS_PATH } from './agents-path.ts';

export const ELEVENLABS_SIGN_IN = '/settings/mate/connections/elevenlabs';

function subscribe(onChange: () => void): () => void {
  addEventListener('popstate', onChange);
  return () => removeEventListener('popstate', onChange);
}

export function canonicalAgentsPath(path: string): string {
  return path.replace(/^\/(?:settings\/mate\/)?agents\/?(?=\?|$)/, AGENTS_PATH);
}

export function routePath(pathname: string, search = ''): string {
  return canonicalAgentsPath(pathname + search);
}

function currentPath(): string {
  const draft = globalThis.history?.state?.mateSearch;
  return routePath(
    location.pathname,
    location.pathname === '/mate' && typeof draft === 'string'
      ? draft
      : location.search,
  );
}

export function historyEntry(next: string) {
  if (next.startsWith('/mate?')) {
    const search = next.slice('/mate'.length);
    const params = new URLSearchParams(search);
    if (params.has('ask') || params.has('context')) {
      params.delete('ask');
      params.delete('context');
      const query = params.toString();
      return {
        state: { mateSearch: search },
        url: query ? '/mate?' + query : '/mate',
      };
    }
  }
  return { state: null, url: next };
}

export function navigate(next: string): void {
  if (!next.startsWith('/') || next.startsWith('//') || next === currentPath())
    return;
  const { state, url } = historyEntry(next);
  history.pushState(state, '', url);
  window.dispatchEvent(new PopStateEvent('popstate'));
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

  return {
    path,
    segments: path.split('/').filter(Boolean),
    navigate,
  };
}
