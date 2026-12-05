export const SETTINGS_TABS = [
  'general',
  'connections',
  'controls',
  'channels',
] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];
export type Route =
  | { thread: string | null; tab: null }
  | { thread: null; tab: SettingsTab };

export function readRoute(hash: string): Route {
  let value: string;
  try {
    value = decodeURIComponent(hash.slice(1));
  } catch {
    return { thread: null, tab: null };
  }
  if (value === 'settings') return { thread: null, tab: 'general' };
  if (value.startsWith('settings/')) {
    const tab = SETTINGS_TABS.find(
      (item) => item === value.slice('settings/'.length),
    );
    return { thread: null, tab: tab ?? 'general' };
  }
  return { thread: value || null, tab: null };
}

export function routeHash(route: Route): string {
  if (route.tab)
    return route.tab === 'general' ? '#settings' : `#settings/${route.tab}`;
  return route.thread ? `#${encodeURIComponent(route.thread)}` : '';
}
