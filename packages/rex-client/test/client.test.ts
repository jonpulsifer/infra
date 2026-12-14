import { expect, test } from 'bun:test';
import { connectRex, REX_PROTOCOL } from '../src/index.ts';

function fixture(revision = 31) {
  const requests: Array<{ method: string; payload: unknown }> = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req, s) {
      if (
        !s.upgrade(req, { headers: { 'sec-websocket-protocol': REX_PROTOCOL } })
      )
        return new Response('bad upgrade', { status: 400 });
    },
    websocket: {
      message(ws, raw) {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'hello') {
          ws.send(
            JSON.stringify({
              type: 'welcome',
              protocol: REX_PROTOCOL,
              api_revision: revision,
            }),
          );
          return;
        }
        const { method, payload, id } = msg;
        requests.push({ method, payload });
        let result: unknown = {};
        if (method === 'session.list')
          result = { sessions: [{ session_id: 's', label: 'old' }] };
        if (method === 'session.create')
          result = { session_id: 's', initial_windows: [{ block_ids: ['b'] }] };
        if (method === 'session.list_blocks')
          result = {
            blocks: [
              { creator_name: 'file', block_id: 'a' },
              {
                creator_name: 'com.superlogical.terminal',
                block_id: 'b',
                label: 'shell',
              },
            ],
          };
        if (payload?.method === 'format')
          result = { id: 'blob', total: 100000 };
        if (payload?.method === 'blob_read')
          result = { data: 'partial\nscreen' };
        ws.send(JSON.stringify({ type: 'event', seq: 1 }));
        ws.send(JSON.stringify({ type: 'response', id, payload: result }));
      },
    },
  });
  const abort = new AbortController();
  const open = () =>
    connectRex(
      new WebSocket(server.url.href.replace('http:', 'ws:'), REX_PROTOCOL),
      1000,
      abort.signal,
    );
  return {
    open,
    requests,
    stop: async () => {
      abort.abort();
      await server.stop(true);
    },
  };
}

test('session creation, ordered input, detach and reattach use the same Rex control protocol', async () => {
  const f = fixture();
  try {
    const client = await f.open();
    await expect(client.create('echo no\nmore')).rejects.toThrow();
    expect(await client.create('echo yes')).toEqual({ id: 'b', session: 's' });
    expect(f.requests[2]?.payload).toEqual({
      session_id: 's',
      block_id: 'b',
      method: 'write',
      args: { data: 'echo yes\r' },
    });
    expect(await client.sessions()).toEqual([{ id: 's', label: 'old' }]);
    expect(await client.blocks('s')).toEqual([{ id: 'b', label: 'shell' }]);
    const [, screen] = await Promise.all([
      client.resize('b', 100, 30),
      client.screen('b'),
    ]);
    expect(screen).toBe('screen');
    expect(f.requests.map((r) => r.method)).toEqual([
      'session.create',
      'session.attach',
      'block.method',
      'session.detach',
      'session.list',
      'session.attach',
      'session.list_blocks',
      'block.method',
      'block.method',
      'block.method',
    ]);
    expect(f.requests[9]?.payload).toMatchObject({
      method: 'blob_read',
      args: { id: 'blob', offset: 4000 },
    });
  } finally {
    await f.stop();
  }
});

test('an incompatible welcome never starts a session', async () => {
  const f = fixture(0);
  try {
    await expect(f.open()).rejects.toThrow();
    expect(f.requests).toHaveLength(0);
  } finally {
    await f.stop();
  }
});
