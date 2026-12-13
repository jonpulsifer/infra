import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

interface FunctionHandler {
  fetch(
    request: Request,
    env: Readonly<Record<string, string>>,
  ): Response | Promise<Response>;
}

export async function serveFunction(file: string, port = 0) {
  const { default: handler } = (await import(
    pathToFileURL(resolve(file)).href
  )) as { default?: FunctionHandler };
  if (typeof handler?.fetch !== 'function') {
    throw new Error('Expected export default { fetch(request, env) }');
  }

  return Bun.serve({
    hostname: '127.0.0.1',
    port,
    fetch: (request) => handler.fetch(request, Object.freeze({})),
    error(error) {
      console.error(error);
      return new Response('Function failed; see the dev server logs.', {
        status: 500,
      });
    },
  });
}

if (import.meta.main) {
  const file = Bun.argv[2];
  if (!file) {
    throw new Error('Usage: bun --watch serve.ts <function file> [port]');
  }
  const port = Number(Bun.argv[3] ?? '8787');
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('Expected a port between 1 and 65535');
  }
  const server = await serveFunction(file, port);
  console.log(server.url.href);
}
