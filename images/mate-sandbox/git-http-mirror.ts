import { spawn } from 'node:child_process';

const PORT = Number(Bun.env.PORT ?? 8080);
const GIT_ROOT = Bun.env.GIT_PROJECT_ROOT ?? '/srv/git';
const GIT_HTTP_BACKEND =
  Bun.env.GIT_HTTP_BACKEND ?? '/usr/lib/git-core/git-http-backend';
const REPO_PATH = /^\/[A-Za-z0-9._-]+\.git(\/.*)?$/;
const ALLOWED_METHODS = new Set(['GET', 'HEAD', 'POST']);
const MAX_HEADER_BYTES = 64 * 1024;

function isReceivePack(url: URL): boolean {
  return (
    url.searchParams.get('service') === 'git-receive-pack' ||
    url.pathname.endsWith('/git-receive-pack')
  );
}

function findHeaderEnd(buf: Buffer): { end: number; sepLen: number } | null {
  const crlf = buf.indexOf('\r\n\r\n');
  if (crlf !== -1) return { end: crlf, sepLen: 4 };
  const lf = buf.indexOf('\n\n');
  if (lf !== -1) return { end: lf, sepLen: 2 };
  return null;
}

function parseCgiHeaders(block: string): { status: number; headers: Headers } {
  const headers = new Headers();
  let status = 200;
  for (const rawLine of block.split(/\r?\n/)) {
    const colon = rawLine.indexOf(':');
    if (colon <= 0) continue;
    const key = rawLine.slice(0, colon).trim();
    const value = rawLine.slice(colon + 1).trim();
    if (key.toLowerCase() === 'status') {
      const code = Number.parseInt(value.split(/\s+/)[0] ?? '', 10);
      if (Number.isInteger(code) && code >= 100 && code < 600) status = code;
      continue;
    }
    headers.append(key, value);
  }
  return { status, headers };
}

Bun.serve({
  hostname: '0.0.0.0',
  port: PORT,
  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/healthz') {
      const ready = await Bun.file(`${GIT_ROOT}/ready`).exists();
      return new Response(ready ? 'ok' : 'not ready', {
        status: ready ? 200 : 503,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
    }
    if (!ALLOWED_METHODS.has(req.method)) {
      return new Response('method not allowed', { status: 405 });
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(url.pathname);
    } catch {
      return new Response('bad request', { status: 400 });
    }
    if (decoded.includes('..') || !REPO_PATH.test(decoded)) {
      return new Response('bad request', { status: 400 });
    }
    if (isReceivePack(url)) {
      return new Response('read-only mirror', { status: 403 });
    }

    const proc = spawn(GIT_HTTP_BACKEND, [], {
      env: {
        GIT_PROJECT_ROOT: GIT_ROOT,
        GIT_HTTP_EXPORT_ALL: '1',
        PATH_INFO: decoded,
        QUERY_STRING: url.search.slice(1),
        REQUEST_METHOD: req.method,
        CONTENT_TYPE: req.headers.get('content-type') ?? '',
        CONTENT_LENGTH: req.headers.get('content-length') ?? '',
        REMOTE_ADDR: '127.0.0.1',
        PATH: '/usr/local/bin:/usr/bin:/bin',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    proc.stderr.on('data', (chunk: Buffer) => {
      process.stderr.write(chunk);
    });

    if (req.body) {
      const reader = req.body.getReader();
      void (async () => {
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            proc.stdin.write(value);
          }
        } catch {
        } finally {
          proc.stdin.end();
        }
      })();
    } else {
      proc.stdin.end();
    }

    return new Promise<Response>((resolve) => {
      let headerBuf = Buffer.alloc(0);
      let responded = false;
      let controllerRef: ReadableStreamDefaultController<Uint8Array> | null =
        null;

      const finish = (error?: Error) => {
        if (!responded) {
          responded = true;
          resolve(
            new Response(error ? error.message : 'bad gateway', {
              status: 502,
            }),
          );
          return;
        }
        if (controllerRef) {
          try {
            if (error) controllerRef.error(error);
            else controllerRef.close();
          } catch {}
          controllerRef = null;
        }
      };

      proc.on('error', (error) => finish(error));

      proc.stdout.on('data', (chunk: Buffer) => {
        if (responded) {
          controllerRef?.enqueue(new Uint8Array(chunk));
          return;
        }
        headerBuf = Buffer.concat([headerBuf, chunk]);
        const found = findHeaderEnd(headerBuf);
        if (!found) {
          if (headerBuf.length > MAX_HEADER_BYTES) {
            proc.kill('SIGTERM');
            finish(new Error('CGI header exceeded limit'));
          }
          return;
        }
        const rawHeaders = headerBuf.subarray(0, found.end).toString('latin1');
        const initialBody = headerBuf.subarray(found.end + found.sepLen);
        headerBuf = Buffer.alloc(0);
        const { status, headers } = parseCgiHeaders(rawHeaders);
        responded = true;
        if (req.method === 'HEAD') {
          proc.stdout.resume();
          resolve(new Response(null, { status, headers }));
          return;
        }
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controllerRef = controller;
            if (initialBody.length > 0) {
              controller.enqueue(new Uint8Array(initialBody));
            }
          },
          cancel() {
            controllerRef = null;
            if (proc.exitCode === null && proc.signalCode === null) {
              proc.kill('SIGTERM');
            }
          },
        });
        resolve(new Response(body, { status, headers }));
      });

      proc.stdout.on('end', () => finish());
      proc.stdout.on('error', (error) => finish(error));
    });
  },
});
