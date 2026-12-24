self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || request.mode !== 'navigate' || request.destination !== 'document') return;
  const { origin, pathname } = new URL(request.url);
  if (origin !== self.location.origin || !(pathname === '/' || pathname === '/mate' || pathname.startsWith('/mate/'))) return;
  event.respondWith(fetch(request).catch(offline));
});

function offline() {
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#150b22"><title>Crew · Offline</title>
<style>
body{margin:0;display:grid;min-height:100svh;place-items:center;background:#150b22;color:#faf5ff;font:1rem/1.5 system-ui}
main{max-width:23rem;padding:2rem}b{font:700 1.25rem monospace;color:#ff69bb}h1{line-height:1.1;letter-spacing:-.04em}p{color:#ded4ed}
a{display:inline-block;margin-top:1rem;padding:.8rem 1.4rem;border-radius:2rem;background:#c3fa63;color:#150b22;font-weight:700;text-decoration:none}
</style><main><b>Crew</b><h1>Can’t reach Crew</h1><p>Check your internet connection and make sure Tailscale is connected, then try again.</p><a href="">Try again</a></main></html>`, {
    status: 503,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}
