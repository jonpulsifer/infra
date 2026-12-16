import type { MouseEvent } from 'react';
import { api } from './api.ts';

export function siteLink(
  site: string,
  visibility: string | null,
  href: string,
  origin = globalThis.location?.origin,
): string {
  if (!origin || (visibility !== 'household' && visibility !== 'private'))
    return href;
  const { pathname, search, hash } = new URL(href, origin);
  const next = pathname + search + hash;
  return (
    origin +
    '/#/open-site/' +
    encodeURIComponent(site) +
    (next === '/' ? '' : '?next=' + encodeURIComponent(next))
  );
}

export function openSiteWithHandoff(
  event: MouseEvent<HTMLAnchorElement>,
  site: string,
  href: string,
): void {
  if (event.currentTarget.getAttribute('href') !== href) return;
  const tab = window.open('', '_blank');
  if (!tab) return;
  event.preventDefault();
  tab.opener = null;
  void api
    .siteHandoff(site, { next: '/' })
    .then(({ url }) => tab.location.replace(url || href))
    .catch(() => tab.location.replace(href));
}
