import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serveFunction } from '../../../.agents/skills/author-function/serve.ts';

test('the loopback dev server forwards HTTP requests and uses empty bindings', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mate-function-'));
  try {
    const file = join(dir, 'function.mjs');
    await Bun.write(
      file,
      `export default { async fetch(request, env) {
        if (request.method !== 'POST') return new Response(null, { status: 405 });
        return Response.json({
          path: new URL(request.url).pathname,
          header: request.headers.get('x-test'),
          body: await request.text(),
          bindings: Object.keys(env),
        }, { status: 201 });
      } };`,
    );
    const server = await serveFunction(file);
    try {
      expect(server.url.hostname).toBe('127.0.0.1');
      const response = await fetch(new URL('/items', server.url), {
        method: 'POST',
        headers: { 'x-test': 'fixture' },
        body: 'hello',
      });
      expect(response.status).toBe(201);
      expect(await response.json()).toEqual({
        path: '/items',
        header: 'fixture',
        body: 'hello',
        bindings: [],
      });
      expect((await fetch(server.url)).status).toBe(405);
    } finally {
      await server.stop(true);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
