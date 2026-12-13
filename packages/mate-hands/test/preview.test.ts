import { afterEach, expect, test } from 'bun:test';
import { Hands, removeScratch } from './support.ts';

afterEach(removeScratch);

test('preview requests stay on the sandbox dev server and bound the result', async () => {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 8787,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === '/redirect') {
        return Response.redirect('http://127.0.0.1:8787/large');
      }
      if (path === '/large') return new Response('x'.repeat(70_000));
      return Response.json({
        body: await request.text(),
        method: request.method,
        cookie: request.headers.get('cookie'),
      });
    },
  });
  const hands = new Hands();
  try {
    expect(
      await hands.result('previewRequest', {
        path: '/test',
        method: 'POST',
        body: 'fixture',
        headers: { cookie: 'must-not-forward' },
      }),
    ).toEqual({
      status: 200,
      contentType: 'application/json;charset=utf-8',
      body: '{"body":"fixture","method":"POST","cookie":null}',
      truncated: false,
    });
    for (const path of ['//example.test', '/\\example.test']) {
      expect(
        await hands.error('previewRequest', { path, method: 'GET' }),
      ).toMatchObject({ kind: 'protocol', code: 'bad_request' });
    }
    expect(
      await hands.result('previewRequest', {
        path: '/redirect',
        method: 'GET',
      }),
    ).toMatchObject({ status: 302 });
    expect(
      await hands.result('previewRequest', { path: '/large', method: 'GET' }),
    ).toMatchObject({ body: 'x'.repeat(65_536), truncated: true });
  } finally {
    hands.end();
    await hands.exited;
    await server.stop(true);
  }
});
