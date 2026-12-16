import { afterEach, expect, test } from 'bun:test';
import { api } from '../../../src/web/views/mate/lib/api.ts';
import { watchThread } from '../../../src/web/views/mate/lib/useThreadView.ts';

const originalFetch = globalThis.fetch;
const originalSource = globalThis.EventSource;
const originalTimeout = AbortSignal.timeout;
afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.EventSource = originalSource;
  AbortSignal.timeout = originalTimeout;
});

test('create and reply bound the wait for confirmation without replaying a POST', async () => {
  const attempts: number[] = [];
  AbortSignal.timeout = (ms) => {
    attempts.push(ms);
    return originalTimeout(5);
  };
  globalThis.fetch = (async (_input, init) => {
    const signal = init?.signal;
    if (!signal) throw new Error('missing deadline');
    return new Promise<Response>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
    });
  }) as typeof fetch;
  await expect(api.createThread({ text: 'test' })).rejects.toThrow(
    'Check the conversation',
  );
  await expect(api.send('one', { text: 'test' })).rejects.toThrow(
    'Check the conversation',
  );
  expect(attempts).toEqual([30_000, 30_000]);
});

test('a closed or silent stream reconnects; native retries and cleanup do not duplicate it', async () => {
  const sources: Source[] = [];
  class Source extends EventTarget {
    static CLOSED = 2;
    readyState = 0;
    constructor() {
      super();
      sources.push(this);
    }
    close() {
      this.readyState = Source.CLOSED;
    }
  }
  globalThis.EventSource = Source as unknown as typeof EventSource;
  let opens = 0;
  const status: boolean[] = [];
  const stop = watchThread(
    'one',
    () => opens++,
    (offline) => status.push(offline),
    () => {},
    80,
    2,
  );
  try {
    const first = sources[0]!;
    first.dispatchEvent(new Event('error'));
    await Bun.sleep(10);
    expect(sources.length).toBe(1);
    first.close();
    first.dispatchEvent(new Event('error'));
    await Bun.sleep(10);
    expect(sources.length).toBe(2);
    sources[1]!.dispatchEvent(new Event('open'));
    expect(opens).toBe(1);
    expect(status.at(-1)).toBe(false);
    await Bun.sleep(95);
    expect(sources[1]!.readyState).toBe(Source.CLOSED);
    expect(sources.length).toBe(3);
  } finally {
    stop();
  }
  expect(sources.at(-1)?.readyState).toBe(Source.CLOSED);
});
