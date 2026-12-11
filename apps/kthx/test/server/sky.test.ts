import { afterEach, describe, expect, test } from 'bun:test';
import { websocket } from '../../server/realtime.ts';
import {
  createSkySocketData,
  MAX_SKY_PER_ADDRESS,
  resetSkyForTest,
  sanitizePilotFrame,
  skyFull,
} from '../../server/sky.ts';

function connect(url: string): {
  ws: WebSocket;
  next: () => Promise<Record<string, unknown>>;
  close: () => Promise<void>;
} {
  const ws = new WebSocket(url);
  const queue: Record<string, unknown>[] = [];
  const waiters: ((msg: Record<string, unknown>) => void)[] = [];

  ws.addEventListener('message', (event) => {
    const parsed = JSON.parse(String(event.data)) as Record<string, unknown>;
    const waiter = waiters.shift();
    if (waiter !== undefined) waiter(parsed);
    else queue.push(parsed);
  });

  const opened = new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', () => reject(new Error('ws failed')), {
      once: true,
    });
  });

  return {
    ws,
    async next() {
      await opened;
      const queued = queue.shift();
      if (queued !== undefined) return queued;
      return await new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('timed out waiting for ws frame')),
          5000,
        );
        waiters.push((msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
      });
    },
    async close() {
      if (ws.readyState === WebSocket.CLOSED) return;
      await new Promise<void>((resolve) => {
        ws.addEventListener('close', () => resolve(), { once: true });
        ws.close();
      });
    },
  };
}

describe('sanitizePilotFrame', () => {
  test('clamps, rounds, normalizes flags, and strips unknown keys', () => {
    const clean = sanitizePilotFrame({
      x: 1.5,
      y: -0.2,
      vx: -3.123456,
      vy: 0.456789,
      a: 9.9999,
      th: true,
      st: 1,
      sc: 420.9,
      name: 'evil-xss',
      extra: { nested: true },
    });
    expect(clean).toEqual({
      x: 1,
      y: 0,
      vx: -2,
      vy: 0.4568,
      a: 1.6,
      th: 1,
      st: 1,
      sc: 420,
    });
  });

  test('rejects non-objects and non-finite numbers', () => {
    expect(sanitizePilotFrame(null)).toBeNull();
    expect(sanitizePilotFrame([])).toBeNull();
    expect(
      sanitizePilotFrame({
        x: Number.NaN,
        y: 0.5,
        vx: 0,
        vy: 0,
        a: 0,
      }),
    ).toBeNull();
    expect(
      sanitizePilotFrame({
        x: 0.5,
        y: Number.POSITIVE_INFINITY,
        vx: 0,
        vy: 0,
        a: 0,
      }),
    ).toBeNull();
  });

  test('normalizes invalid st and negative sc', () => {
    expect(
      sanitizePilotFrame({
        x: 0.5,
        y: 0.5,
        vx: 0,
        vy: 0,
        a: 0,
        th: 0,
        st: 99,
        sc: -50,
      }),
    ).toEqual({
      x: 0.5,
      y: 0.5,
      vx: 0,
      vy: 0,
      a: 0,
      th: 0,
      st: 0,
      sc: 0,
    });
  });
});

describe('sky websocket room', () => {
  let server: Bun.Server<unknown> | null = null;

  afterEach(() => {
    server?.stop(true);
    server = null;
    resetSkyForTest();
  });

  function startSkyServer() {
    server = Bun.serve({
      port: 0,
      fetch(request, srv) {
        const address = request.headers.get('x-test-addr') ?? '198.51.100.1';
        if (skyFull(address)) {
          return new Response('full', { status: 429 });
        }
        const ok = srv.upgrade(request, {
          data: createSkySocketData(address),
        });
        return ok ? undefined : new Response('bad', { status: 400 });
      },
      websocket,
    });
    return `ws://127.0.0.1:${server.port}/api/sky`;
  }

  test('greets pilots, broadcasts sanitized states, answers pings, and removes on close', async () => {
    const url = startSkyServer();
    const p1 = connect(url);
    const hello1 = await p1.next();
    expect(hello1.t).toBe('hello');
    expect(hello1.pilots).toEqual([]);
    const id1 = hello1.id as string;

    p1.ws.send('{"t":"ping"}');
    expect(await p1.next()).toEqual({ t: 'pong' });

    const p2 = connect(url);
    const hello2 = await p2.next();
    expect(hello2.t).toBe('hello');
    expect(hello2.pilots).toHaveLength(1);
    expect((hello2.pilots as { id: string }[])[0]?.id).toBe(id1);

    const joinNotice = await p1.next();
    expect(joinNotice).toMatchObject({ t: 'join', id: hello2.id });

    p1.ws.send(
      JSON.stringify({
        t: 's',
        x: 0.34567,
        y: 0.5,
        vx: 0.1,
        vy: -0.2,
        a: 0.25,
        th: 1,
        st: 1,
        sc: 300,
        evil: 'ignored',
      }),
    );

    const stateAt2 = await p2.next();
    expect(stateAt2).toEqual({
      t: 's',
      id: id1,
      c: hello1.c,
      x: 0.3457,
      y: 0.5,
      vx: 0.1,
      vy: -0.2,
      a: 0.25,
      th: 1,
      st: 1,
      sc: 300,
    });

    await p1.close();
    expect(await p2.next()).toEqual({ t: 'leave', id: id1 });
    await p2.close();
  });

  test('enforces MAX_SKY_PER_ADDRESS and releases slot on close', async () => {
    const url = startSkyServer();
    const clients = [];
    for (let i = 0; i < MAX_SKY_PER_ADDRESS; i += 1) {
      const client = connect(url);
      await client.next();
      clients.push(client);
    }
    expect(skyFull('198.51.100.1')).toBe(true);
    expect(skyFull('198.51.100.2')).toBe(false);

    await clients[0]?.close();
    await Bun.sleep(25);
    expect(skyFull('198.51.100.1')).toBe(false);

    for (const client of clients.slice(1)) {
      await client.close();
    }
  });
});
