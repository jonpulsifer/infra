import type { MouseEvent } from 'react';
import { api } from './api.ts';

export function openSiteWithHandoff(
  event: MouseEvent<HTMLAnchorElement>,
  site: string,
  href: string,
): void {
  const tab = window.open('', '_blank');
  if (!tab) return;
  event.preventDefault();
  tab.opener = null;
  void api
    .siteHandoff(site, { next: '/' })
    .then(({ url }) => tab.location.replace(url || href))
    .catch(() => tab.location.replace(href));
}
