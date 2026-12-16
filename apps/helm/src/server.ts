import { join } from 'node:path';

const files = new Map([
  ['/', 'public/index.html'],
  ['/style.css', 'public/style.css'],
  ['/client.js', 'dist/client.js'],
  ['/boot.py', 'keybow/boot.py'],
  ['/code.py', 'keybow/code.py'],
  ['/Deckhand.exe', 'dist/Deckhand.exe'],
  ['/Deckhand.exe.sha256', 'dist/Deckhand.exe.sha256'],
]);

export function serve(request: Request): Response {
  if (request.method !== 'GET' && request.method !== 'HEAD')
    return new Response(null, { status: 405 });
  const { pathname } = new URL(request.url);
  if (pathname === '/healthz') return new Response('ok');
  const file = files.get(pathname);
  if (!file) return new Response(null, { status: 404 });
  const headers = new Headers({
    'Cache-Control': 'no-store',
    'Content-Security-Policy':
      "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    'Permissions-Policy': 'serial=(self), camera=(), microphone=()',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  });
  if (file.startsWith('dist/Deckhand.')) {
    headers.set(
      'Content-Disposition',
      `attachment; filename="${file.slice(5)}"`,
    );
    headers.set(
      'Content-Type',
      file.endsWith('.exe')
        ? 'application/octet-stream'
        : 'text/plain; charset=utf-8',
    );
  }
  if (file.startsWith('keybow/')) {
    headers.set(
      'Content-Disposition',
      `attachment; filename="${file.slice(7)}"`,
    );
    headers.set('Content-Type', 'text/plain; charset=utf-8');
  }
  return new Response(Bun.file(join(import.meta.dir, '..', file)), { headers });
}

if (import.meta.main)
  Bun.serve({ port: Number(Bun.env.PORT ?? 8080), fetch: serve });
