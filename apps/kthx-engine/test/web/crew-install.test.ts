import { expect, jest, test } from 'bun:test';
import { runInNewContext } from 'node:vm';
import { command } from '../../src/web/client.ts';
import { installCrew, setCrewTheme } from '../../src/web/crew.ts';
import { SESSION_EXPIRED_EVENT } from '../../src/web/session-events.ts';
import { api } from '../../src/web/views/mate/lib/api.ts';
import { watchThread } from '../../src/web/views/mate/lib/useThreadView.ts';
import { installDomShim } from '../harness/dom.ts';

const origin = 'https://crew.kthx.dev';

test('only private Crew advertises the app and registers the offline worker', () => {
  const host = { origin: 'https://console.example.test' };
  const names = new Map<string, string>();
  const workers: string[] = [];
  const shim = installDomShim({
    location: host,
    document: {
      createElement: () => ({}),
      head: {
        append(element: HTMLMetaElement & HTMLLinkElement) {
          names.set(
            element.name ?? element.rel,
            element.content ?? element.href,
          );
        },
      },
      querySelector(selector: string) {
        const key = /name="(.*?)"/.exec(selector)?.[1];
        return key
          ? {
              setAttribute: (_name: string, value: string) =>
                names.set(key, value),
            }
          : null;
      },
    },
  });
  const sw = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register: async (url: string) => workers.push(url) },
  });
  try {
    installCrew();
    expect(names.size).toBe(0);
    expect(workers).toEqual([]);
    host.origin = origin;
    installCrew();
    expect(workers).toEqual(['/crew-sw.js']);
    expect(names.get('manifest')).toBe('/__crew/manifest.webmanifest');
    expect(names.get('apple-touch-icon')).toBe('/__crew/icon-180.png');
    expect(names.get('apple-mobile-web-app-title')).toBe('Crew');
    setCrewTheme(false);
    expect(names.get('theme-color')).toBe('#fbf8fe');
    setCrewTheme(true);
    expect(names.get('theme-color')).toBe('#150b22');
  } finally {
    if (sw) Object.defineProperty(navigator, 'serviceWorker', sw);
    else Reflect.deleteProperty(navigator, 'serviceWorker');
    shim.restore();
  }
});

test('offline fallback is only for failed Crew document loads, never HTTP responses or data', async () => {
  const worker = await Bun.file(
    new URL('../../../kthx-proxy/crew/worker.js', import.meta.url),
  ).text();
  type Event = {
    request: Partial<Request>;
    respondWith(response: Promise<Response>): void;
  };
  let dispatch!: (event: Event) => void;
  let upstream: Response | null = null;
  runInNewContext(worker, {
    self: {
      location: { origin },
      addEventListener(name: string, handler: typeof dispatch) {
        if (name === 'fetch') dispatch = handler;
      },
    },
    Response,
    fetch: async () => {
      if (!upstream) throw Error('offline');
      return upstream;
    },
    URL,
  });
  function visit(path: string, overrides: Partial<Request> = {}) {
    let result: Promise<Response> | undefined;
    dispatch({
      request: {
        url: new URL(path, origin).href,
        mode: 'navigate',
        destination: 'document',
        method: 'GET',
        ...overrides,
      },
      respondWith(value) {
        result = value;
      },
    });
    return result;
  }
  for (const path of [
    '/api/mate/threads',
    '/internal/auth/tailscale/callback',
    '/__crew/login',
    '/talk',
    'https://other.example/mate',
  ])
    expect(visit(path)).toBeUndefined();
  expect(visit('/mate', { method: 'POST' })).toBeUndefined();
  expect(visit('/mate', { mode: 'cors' })).toBeUndefined();
  expect(visit('/mate', { destination: 'iframe' })).toBeUndefined();
  const offline = await visit('/mate/abc');
  expect(offline?.headers.get('cache-control')).toBe('no-store');
  expect(await offline?.text()).toContain('Try again');
  for (const status of [200, 303, 401, 403, 503]) {
    upstream = new Response(null, { status });
    expect(await visit('/')).toBe(upstream);
  }
});

test('Crew resumes one stream, ignores stale events and cancels queued restarts', () => {
  const doc = Object.assign(new EventTarget(), { visibilityState: 'hidden' });
  const streams: Source[] = [];
  class Source extends EventTarget {
    closed = false;
    constructor() {
      super();
      streams.push(this);
    }
    close() {
      this.closed = true;
    }
  }
  const dom = installDomShim({
    document: doc,
    location: { origin },
    EventSource: Source,
  });
  jest.useFakeTimers();
  let opens = 0;
  const stop = watchThread(
    'one',
    () => opens++,
    () => {},
    () => {},
  );
  try {
    window.dispatchEvent(new Event('online'));
    jest.advanceTimersByTime(200);
    expect(streams.length).toBe(1);
    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('online'));
    jest.advanceTimersByTime(200);
    expect(streams.length).toBe(2);
    expect(streams[0]?.closed).toBe(true);
    for (const stream of streams) stream.dispatchEvent(new Event('open'));
    expect(opens).toBe(1);
    window.dispatchEvent(
      Object.assign(new Event('pageshow'), { persisted: true }),
    );
    jest.advanceTimersByTime(200);
    expect(streams.length).toBe(3);
    window.dispatchEvent(new Event('online'));
  } finally {
    stop();
    jest.advanceTimersByTime(50000);
    jest.useRealTimers();
    dom.restore();
  }
  expect(streams.length).toBe(3);
  expect(streams.every((s) => s.closed)).toBe(true);
});

test('proxy 401 signals reauthentication without replaying sends or commands', async () => {
  let calls = 0;
  let expired = 0;
  const expire = () => expired++;
  const shim = installDomShim({
    location: { origin },
    fetch: async () => {
      calls++;
      return Response.json({ error: 'sign in to Crew' }, { status: 401 });
    },
  });
  addEventListener(SESSION_EXPIRED_EVENT, expire);
  try {
    await expect(api.send('one', { text: 'test' })).rejects.toThrow(
      'sign in to Crew',
    );
    expect((await command('getInstallationManifest', {})).ok).toBe(false);
    expect(expired).toBe(2);
    expect(calls).toBe(2);
  } finally {
    removeEventListener(SESSION_EXPIRED_EVENT, expire);
    shim.restore();
  }
});
