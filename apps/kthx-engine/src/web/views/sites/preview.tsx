import { useEffect, useRef, useState } from 'react';
import { isCrewHost } from '../../crew.ts';
import { memberView } from '../../impersonation.ts';
import { cn } from '../../ui/utils.ts';
import { api } from '../mate/lib/api.ts';

export const ARTIFACT_IFRAME_SANDBOX =
  'allow-scripts allow-same-origin allow-forms allow-popups allow-downloads';
export const ARTIFACT_IFRAME_ALLOW = 'clipboard-write';

export function previewPathWithBust(version: number, nonce: number): string {
  return nonce > 0
    ? `/?_preview=${version}&_r=${nonce}`
    : `/?_preview=${version}`;
}

export function directPreviewUrl(
  url: string,
  version: number,
  nonce: number,
): string {
  const clean = url.replace(/\/+$/, '');
  return `${clean}${previewPathWithBust(version, nonce)}`;
}

export function SitePreview({
  site,
  url,
  version,
  authenticated,
  mobile,
  nonce,
}: {
  readonly site: string;
  readonly url: string;
  readonly version: number;
  readonly authenticated: boolean;
  readonly mobile: boolean;
  readonly nonce: number;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [retry, setRetry] = useState(0);
  const [previewSrc, setPreviewSrc] = useState('');
  const reloadNonce = nonce + retry;
  useEffect(() => {
    if (memberView) return;
    const fallback = directPreviewUrl(url, version, reloadNonce);
    if (!authenticated || isCrewHost()) {
      setPreviewSrc(fallback);
      return;
    }
    let cancelled = false;
    void api
      .siteHandoff(site, { next: previewPathWithBust(version, reloadNonce) })
      .then((res) => {
        if (!cancelled) setPreviewSrc(res.url || fallback);
      })
      .catch(() => {
        if (!cancelled) setPreviewSrc(fallback);
      });
    return () => {
      cancelled = true;
    };
  }, [site, url, version, reloadNonce, authenticated]);
  useEffect(() => {
    function renew(event: MessageEvent) {
      if (
        event.data?.type !== 'kthx:auth-expired' ||
        event.origin !== new URL(url).origin ||
        (event.source && event.source !== frame.current?.contentWindow) ||
        (event.data.site && event.data.site !== site) ||
        retry >= 2
      )
        return;
      setPreviewSrc('');
      setRetry((n) => Math.min(n + 1, 2));
    }
    addEventListener('message', renew);
    return () => removeEventListener('message', renew);
  }, [site, url, retry]);
  if (memberView)
    return (
      <p className="text-sm text-muted-foreground p-4">
        Site previews use a separate sign-in and are unavailable during
        impersonation.
      </p>
    );
  return (
    <iframe
      ref={frame}
      title={`${site} preview`}
      src={previewSrc || undefined}
      sandbox={ARTIFACT_IFRAME_SANDBOX}
      allow={ARTIFACT_IFRAME_ALLOW}
      className={cn(
        'block min-h-0 border-0 bg-white',
        mobile ? 'w-[390px] max-w-full' : 'w-full',
      )}
    />
  );
}
