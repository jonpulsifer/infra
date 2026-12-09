import { describe, expect, test } from 'bun:test';
import { SDK_PATH } from '@repo/kthx/assets';
import { type SocketData, websocket } from '../../server/realtime.ts';

function fakeBus() {
  const subscribers = new Map<string, Set<ReturnType<typeof makeSocket>>>();

  function makeSocket(data: SocketData) {
    const sent: Record<string, unknown>[] = [];
    const sock = {
      data,
      sent,
      send(raw: string | BufferSource) {
        sent.push(JSON.parse(String(raw)) as Record<string, unknown>);
      },
      subscribe(topic: string) {
        const set = subscribers.get(topic) ?? new Set();
        subscribers.set(topic, set);
        set.add(sock);
      },
      unsubscribe(topic: string) {
        subscribers.get(topic)?.delete(sock);
      },
      publish(topic: string, raw: string | BufferSource) {
        for (const peer of subscribers.get(topic) ?? []) {
          if (peer !== sock) peer.send(raw);
        }
      },
    };
    return sock;
  }

  return { makeSocket };
}

function makeState(
  site: string,
  me: string,
  person?: { id: string; name: string },
): SocketData {
  return {
    kind: 'kthx',
    site,
    me,
    ...(person === undefined ? {} : { person }),
    address: null,
    rooms: new Set(),
    subscriptions: new Set(),
    budget: { tokens: 20, at: Date.now() },
  };
}

interface SdkMock {
  ready: Promise<void>;
  me: { id: string | null; person: { id: string; name: string } | null };
  site: { name: string | null; url: string | null };
  db: { collection(name: string): { get(id: string): Promise<unknown> } };
  live: {
    join(name: string): {
      send(data: unknown): void;
      on(event: string, fn: (payload: unknown) => void): unknown;
      peers(): string[];
      peerInfo(id: string): { id: string; name: string } | null;
      leave(): void;
    };
  };
}

describe('realtime household peer metadata', () => {
  test('omits person and peerInfo for anonymous visitors', () => {
    const bus = fakeBus();
    const a = bus.makeSocket(makeState('anon-site', 'peer-a'));
    const b = bus.makeSocket(makeState('anon-site', 'peer-b'));
    type WsArg = Parameters<typeof websocket.open>[0];

    websocket.open(a as unknown as WsArg);
    websocket.open(b as unknown as WsArg);
    websocket.message(
      a as unknown as WsArg,
      JSON.stringify({ t: 'join', room: 'lobby' }),
    );
    websocket.message(
      b as unknown as WsArg,
      JSON.stringify({ t: 'join', room: 'lobby' }),
    );
    websocket.message(
      b as unknown as WsArg,
      JSON.stringify({ t: 'send', room: 'lobby', data: 'hello' }),
    );
    websocket.close(b as unknown as WsArg);
    websocket.close(a as unknown as WsArg);

    expect(a.sent).toEqual([
      { t: 'peers', room: 'lobby', peers: ['peer-a'] },
      { t: 'join', room: 'lobby', peer: 'peer-b' },
      { t: 'msg', room: 'lobby', from: 'peer-b', data: 'hello' },
      { t: 'leave', room: 'lobby', peer: 'peer-b' },
    ]);
    expect(b.sent).toEqual([
      { t: 'peers', room: 'lobby', peers: ['peer-a', 'peer-b'] },
    ]);
  });

  test('includes person on join and msg and peerInfo on peers for authenticated visitors', () => {
    const bus = fakeBus();
    const alice = bus.makeSocket(
      makeState('house-site', 'peer-alice', { id: 'alice', name: 'Alice' }),
    );
    const bob = bus.makeSocket(
      makeState('house-site', 'peer-bob', { id: 'bob', name: 'Bob' }),
    );
    type WsArg = Parameters<typeof websocket.open>[0];

    websocket.open(alice as unknown as WsArg);
    websocket.open(bob as unknown as WsArg);
    websocket.message(
      alice as unknown as WsArg,
      JSON.stringify({ t: 'join', room: 'room1' }),
    );
    websocket.message(
      bob as unknown as WsArg,
      JSON.stringify({ t: 'join', room: 'room1' }),
    );
    websocket.message(
      bob as unknown as WsArg,
      JSON.stringify({ t: 'send', room: 'room1', data: { x: 1 } }),
    );
    websocket.close(bob as unknown as WsArg);
    websocket.close(alice as unknown as WsArg);

    expect(alice.sent).toEqual([
      {
        t: 'peers',
        room: 'room1',
        peers: ['peer-alice'],
        peerInfo: { 'peer-alice': { id: 'alice', name: 'Alice' } },
      },
      {
        t: 'join',
        room: 'room1',
        peer: 'peer-bob',
        person: { id: 'bob', name: 'Bob' },
      },
      {
        t: 'msg',
        room: 'room1',
        from: 'peer-bob',
        data: { x: 1 },
        person: { id: 'bob', name: 'Bob' },
      },
      { t: 'leave', room: 'room1', peer: 'peer-bob' },
    ]);
    expect(bob.sent).toEqual([
      {
        t: 'peers',
        room: 'room1',
        peers: ['peer-alice', 'peer-bob'],
        peerInfo: {
          'peer-alice': { id: 'alice', name: 'Alice' },
          'peer-bob': { id: 'bob', name: 'Bob' },
        },
      },
    ]);
  });
});

describe('sdk.js household bridge', () => {
  test('works in minimal win={} harness and populates me.person + room.peerInfo', async () => {
    const source = await Bun.file(SDK_PATH).text();
    const createdSockets: MockWebSocket[] = [];

    class MockWebSocket {
      static OPEN = 1;
      readyState = 1;
      onopen?: () => void;
      onmessage?: (ev: { data: string }) => void;
      onclose?: () => void;
      constructor(_url: string) {
        createdSockets.push(this);
      }
      send(_data: string) {}
      close() {}
    }

    const win: { kthx?: SdkMock } = {};
    const evaluate = new Function(
      'window',
      'location',
      'fetch',
      'WebSocket',
      'setInterval',
      'clearInterval',
      source,
    );
    evaluate(
      win,
      {
        origin: 'https://chores.kthx.dev',
        protocol: 'https:',
        host: 'chores.kthx.dev',
      },
      async (path: string) => {
        if (path === '/api/me') {
          return Response.json({
            id: 'visitor-1',
            site: { name: 'chores', url: 'https://chores.kthx.dev' },
            person: { id: 'alice', name: 'Alice' },
          });
        }
        return Response.json({});
      },
      MockWebSocket,
      () => 0,
      () => undefined,
    );

    const sdk = win.kthx!;
    await sdk.ready;
    expect(sdk.me).toEqual({
      id: 'visitor-1',
      person: { id: 'alice', name: 'Alice' },
    });

    const received: unknown[] = [];
    const room = sdk.live.join('board');
    room.on('message', (msg) => received.push(msg));
    await sdk.ready;
    await Bun.sleep(5);
    const createdSocket = createdSockets[0];
    expect(createdSocket).toBeDefined();
    createdSocket?.onopen?.();
    createdSocket?.onmessage?.({
      data: JSON.stringify({
        t: 'peers',
        room: 'board',
        peers: ['visitor-1', 'visitor-2'],
        peerInfo: {
          'visitor-1': { id: 'alice', name: 'Alice' },
          'visitor-2': { id: 'bob', name: 'Bob' },
        },
      }),
    });
    expect(room.peerInfo('visitor-2')).toEqual({ id: 'bob', name: 'Bob' });

    createdSocket?.onmessage?.({
      data: JSON.stringify({
        t: 'join',
        room: 'board',
        peer: 'visitor-3',
        person: { id: 'carol', name: 'Carol' },
      }),
    });
    expect(room.peerInfo('visitor-3')).toEqual({ id: 'carol', name: 'Carol' });

    createdSocket?.onmessage?.({
      data: JSON.stringify({
        t: 'msg',
        room: 'board',
        from: 'visitor-3',
        data: 'hi',
      }),
    });
    expect(received[0]).toEqual({
      from: 'visitor-3',
      data: 'hi',
      person: { id: 'carol', name: 'Carol' },
    });

    createdSocket?.onmessage?.({
      data: JSON.stringify({ t: 'leave', room: 'board', peer: 'visitor-3' }),
    });
    expect(room.peerInfo('visitor-3')).toBeNull();
  });

  test('sets me.person to null when anonymous and posts embedded error + auth-expired frames', async () => {
    const source = await Bun.file(SDK_PATH).text();
    const listeners = new Map<string, ((event: unknown) => void)[]>();
    const posted: unknown[] = [];

    const win: {
      kthx?: SdkMock;
      parent?: unknown;
      addEventListener?: (type: string, fn: (event: unknown) => void) => void;
    } = {
      parent: {
        postMessage(payload: unknown) {
          posted.push(payload);
        },
      },
      addEventListener(type: string, fn: (event: unknown) => void) {
        listeners.set(type, [...(listeners.get(type) ?? []), fn]);
      },
    };

    const evaluate = new Function(
      'window',
      'location',
      'fetch',
      'WebSocket',
      'setInterval',
      'clearInterval',
      source,
    );
    evaluate(
      win,
      {
        origin: 'https://pub.kthx.dev',
        protocol: 'https:',
        host: 'pub.kthx.dev',
      },
      async (path: string) => {
        if (path === '/api/me') {
          return Response.json({
            id: 'visitor-9',
            site: { name: 'pub', url: 'https://pub.kthx.dev' },
          });
        }
        return Response.json(
          { code: 'UNAUTHENTICATED', message: 'expired' },
          { status: 401 },
        );
      },
      class {
        static OPEN = 1;
        readyState = 0;
        close() {}
        send() {}
      },
      () => 0,
      () => undefined,
    );

    const sdk = win.kthx!;
    await sdk.ready;
    expect(sdk.me).toEqual({ id: 'visitor-9', person: null });

    for (const fn of listeners.get('error') ?? []) {
      fn({
        message: 'ReferenceError: x is not defined',
        error: { stack: 'trace' },
      });
    }
    expect(posted[0]).toEqual({
      type: 'kthx:error',
      site: 'pub',
      message: 'ReferenceError: x is not defined',
      stack: 'trace',
    });

    await expect(sdk.db.collection('items').get('1')).rejects.toThrow(
      'expired',
    );
    expect(posted[1]).toEqual({
      type: 'kthx:auth-expired',
      site: 'pub',
    });
  });
});
