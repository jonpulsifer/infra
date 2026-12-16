import { useEffect, useState } from 'react';
import { ApiError, api } from '../mate/lib/api.ts';

export function OpenSite({ site, next }: { site: string; next: string }) {
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    void api
      .siteHandoff(site, { next, restricted: true })
      .then(({ url }) => {
        if (!cancelled) location.replace(url);
      })
      .catch((cause) => {
        if (!cancelled)
          setError(
            cause instanceof ApiError && cause.status === 403
              ? 'Only the signed-in owner can open this private site.'
              : 'Could not open this site. Check the name and your sign-in, then reload.',
          );
      });
    return () => {
      cancelled = true;
    };
  }, [site, next]);
  return (
    <main className="mx-auto max-w-md p-8" role="status">
      {error || `Opening ${site}…`}
    </main>
  );
}
