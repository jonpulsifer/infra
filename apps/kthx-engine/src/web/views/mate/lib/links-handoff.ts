import type { MouseEvent } from 'react';
import { isCrewHost } from '../../../crew.ts';
import { memberView } from '../../../impersonation.ts';
import { notify } from '../../../ui/toast.tsx';
import { api } from './api.ts';

export function internalSiteUrl(site: string, href: string): string {
  const url = URL.parse(href);
  if (
    !url?.hostname.startsWith(`${site}.`) ||
    url.hostname.startsWith(`${site}.internal.`)
  )
    return href;
  url.hostname = `${site}.internal.${url.hostname.slice(site.length + 1)}`;
  return url.href;
}

export function siteLink(
  site: string,
  visibility: string | null,
  href: string,
  origin = globalThis.location?.origin,
): string {
  if (visibility === 'household') return internalSiteUrl(site, href);
  if (!origin || visibility !== 'private') return href;
  if (memberView) return `/sites/${encodeURIComponent(site)}`;
  if (isCrewHost(origin)) return href;
  const { pathname, search, hash } = new URL(href, origin);
  const next = pathname + search + hash;
  return (
    origin +
    '/open-site/' +
    encodeURIComponent(site) +
    (next === '/' ? '' : '?next=' + encodeURIComponent(next))
  );
}

export function openSiteWithHandoff(
  event: MouseEvent<HTMLAnchorElement>,
  site: string,
  href: string,
): void {
  if (URL.parse(href)?.hostname.startsWith(`${site}.internal.`)) return;
  if (memberView) {
    event.preventDefault();
    notify({
      tone: 'warning',
      title: 'Stop impersonating to open a site in another tab.',
    });
    return;
  }
  if (isCrewHost() || event.currentTarget.getAttribute('href') !== href) return;
  const tab = window.open('', '_blank');
  if (!tab) return;
  event.preventDefault();
  tab.opener = null;
  void api
    .siteHandoff(site, { next: '/' })
    .then(({ url }) => tab.location.replace(url || href))
    .catch(() => tab.location.replace(href));
}
