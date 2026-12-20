import { z } from 'zod';

const page = z.object({ totalCount: z.int().nonnegative() });

// Only trusted deployment configuration supplies the controller and site.
export function unifiReader(
  {
    origin,
    siteId,
    readOnlyKey,
  }: { origin: string; siteId: string; readOnlyKey: string },
  request: (
    url: string,
    init: RequestInit & { tls: { rejectUnauthorized: true } },
  ) => Promise<Response> = fetch,
) {
  if (
    !URL.canParse(origin) ||
    new URL(origin).origin !== origin ||
    !origin.startsWith('https://') ||
    !z.guid().safeParse(siteId).success ||
    !/^[!-~]+$/.test(readOnlyKey)
  ) {
    throw new Error('Invalid UniFi configuration');
  }
  const url = `${origin}/proxy/network/integration/v1/sites/${siteId}/devices?limit=1`;
  return {
    async deviceCount() {
      try {
        const response = await request(url, {
          method: 'GET',
          redirect: 'error',
          tls: { rejectUnauthorized: true },
          headers: { 'X-API-Key': readOnlyKey },
          signal: AbortSignal.timeout(5000),
        });
        if (response.status === 200)
          return page.parse(await response.json()).totalCount;
      } catch {
        // Transport and parser errors may contain credentials or inventory.
      }
      throw new Error('UniFi device count unavailable');
    },
  };
}
