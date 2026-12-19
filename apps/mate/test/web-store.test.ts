import { describe, expect, test } from 'bun:test';
import { threadKey } from '../src/channel.ts';
import { discordCallRef } from '../src/discord-call.ts';
import { PostgresThreadStore } from '../src/store.ts';
import { PostgresWakeStore } from '../src/wakes.ts';
import { webRef } from '../src/web.ts';
import {
  MemoryWebStore,
  PostgresWebStore,
  type WebStore,
} from '../src/web-store.ts';
import { withDatabase } from './db.ts';
import { FakeClock } from './support.ts';

const database = withDatabase();

async function webThread(clock?: FakeClock): Promise<string> {
  const id = crypto.randomUUID();
  await new PostgresThreadStore(database().sql, clock).create(
    webRef(id),
    'operator',
    'jo',
  );
  return id;
}

const stores: [string, (clock: FakeClock) => WebStore][] = [
  ['postgres', (clock) => new PostgresWebStore(database().sql, clock)],
  ['memory', (clock) => new MemoryWebStore(clock)],
];

for (const [kind, storeOf] of stores) {
  describe(`the ${kind} web store`, () => {
    test('stores a message with its tools, steps and outcome, and reads it back', async () => {
      const clock = new FakeClock();
      const store = storeOf(clock);
      const thread = await webThread();
      const stored = await store.add(thread, {
        role: 'assistant',
        author: 'mate',
        text: 'done',
        tools: [{ id: 't1', title: 'kubectl', state: 'complete' }],
        steps: ['looked'],
        outcome: 'done',
      });
      expect(stored).toMatchObject({
        role: 'assistant',
        author: 'mate',
        text: 'done',
        tools: [{ id: 't1', title: 'kubectl', state: 'complete' }],
        steps: ['looked'],
        outcome: 'done',
        createdAt: new Date(clock.now()).toISOString(),
      });
      expect(await store.page(thread, { limit: 10 })).toEqual([stored]);
    });

    test('returns image names in history and scopes image bytes to the thread', async () => {
      const store = storeOf(new FakeClock());
      const thread = await webThread();
      const image = {
        name: 'pixel.png',
        mimeType: 'image/png' as const,
        data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/9uoAAAAASUVORK5CYII=',
      };
      const message = await store.add(thread, {
        role: 'user',
        author: 'jo',
        text: '',
        image,
      });
      expect(message.imageName).toBe(image.name);
      expect(await store.page(thread, { limit: 10 })).toEqual([message]);
      expect(await store.image(thread, message.id)).toEqual(image);
      expect(await store.image(await webThread(), message.id)).toBeNull();
      const second = { ...image, name: 'second.png' };
      const multiple = await store.add(thread, {
        role: 'user',
        author: 'jo',
        text: '',
        images: [image, second],
      });
      expect(multiple.imageNames).toEqual([image.name, second.name]);
      expect(await store.page(thread, { limit: 10 })).toEqual([
        multiple,
        message,
      ]);
      expect(await store.image(thread, multiple.id, 1)).toEqual(second);
      expect(await store.image(thread, multiple.id, 2)).toBeNull();
    });

    test('pages newest first, before an id, within one thread', async () => {
      const store = storeOf(new FakeClock());
      const thread = await webThread();
      const other = await webThread();
      const ids: string[] = [];
      for (let n = 0; n < 5; n += 1) {
        ids.push(
          (
            await store.add(thread, {
              role: 'user',
              author: 'jo',
              text: `${n}`,
            })
          ).id,
        );
        await store.add(other, { role: 'user', author: 'kid', text: 'x' });
      }
      const texts = async (before?: string) =>
        (await store.page(thread, { limit: 2, before })).map((m) => m.text);
      expect(await texts()).toEqual(['4', '3']);
      expect(await texts(ids[3])).toEqual(['2', '1']);
      expect(await texts(ids[1])).toEqual(['0']);
      expect(Number(ids[4])).toBeGreaterThan(Number(ids[0]));
    });

    test("finds each thread's first user message for its title", async () => {
      const store = storeOf(new FakeClock());
      const [a, b, c] = [
        await webThread(),
        await webThread(),
        await webThread(),
      ];
      await store.add(a, { role: 'notice', author: 'mate', text: 'notice' });
      await store.add(a, { role: 'user', author: 'jo', text: 'first a' });
      await store.add(a, { role: 'user', author: 'jo', text: 'second a' });
      await store.add(b, { role: 'user', author: 'jo', text: 'first b' });
      await store.add(c, { role: 'assistant', author: 'mate', text: 'c' });
      const firsts = await store.firsts([a, b, c]);
      expect(Object.fromEntries(firsts)).toEqual({
        [a]: 'first a',
        [b]: 'first b',
      });
      expect(await store.firsts([])).toEqual(new Map());
    });
  });
}

describe('a web thread whose row goes', () => {
  test('takes its messages with it, by retention or by a delete', async () => {
    const clock = new FakeClock();
    const rows = new PostgresThreadStore(database().sql, clock);
    const messages = new PostgresWebStore(database().sql, clock);
    const [swept, deleted, kept] = [
      await webThread(clock),
      await webThread(clock),
      await webThread(clock),
    ];
    for (const thread of [swept, deleted, kept]) {
      await messages.add(thread, { role: 'user', author: 'jo', text: 'hi' });
    }
    await clock.advance(1_000);
    expect(await rows.deleteClosed(`web:${swept}`, clock.now())).toBeDefined();
    await rows.delete(`web:${deleted}`);
    expect(await messages.page(swept, { limit: 10 })).toEqual([]);
    expect(await messages.page(deleted, { limit: 10 })).toEqual([]);
    expect(await messages.page(kept, { limit: 10 })).toHaveLength(1);
  });

  test('a message for a thread with no row is refused', async () => {
    const messages = new PostgresWebStore(database().sql);
    await expect(
      messages.add(crypto.randomUUID(), {
        role: 'user',
        author: 'jo',
        text: 'orphan',
      }),
    ).rejects.toThrow();
  });
});

test('Discord call messages use their own thread key and follow row retention', async () => {
  const clock = new FakeClock();
  const rows = new PostgresThreadStore(database().sql, clock);
  const calls = new PostgresWebStore(database().sql, clock, (id) =>
    threadKey(discordCallRef(id)),
  );
  const ref = discordCallRef(crypto.randomUUID());
  await rows.create(ref, 'operator', 'jo');
  const line = await calls.add(ref.thread, {
    role: 'user',
    author: 'jo',
    text: 'hello',
  });
  expect(await calls.page(ref.thread, { limit: 10 })).toEqual([line]);
  expect(await calls.firsts([ref.thread])).toEqual(
    new Map([[ref.thread, 'hello']]),
  );
  await clock.advance(1_000);
  expect(await rows.deleteClosed(threadKey(ref), clock.now())).toBeDefined();
  expect(await calls.page(ref.thread, { limit: 10 })).toEqual([]);
});

test('indexes each pull URL once and scopes lookup to the requested threads', async () => {
  const store = new PostgresWebStore(database().sql);
  const thread = await webThread();
  const other = await webThread();
  const url = 'https://github.com/example/project/pull/42';
  for (const id of [thread, thread, other]) {
    await store.add(id, {
      role: 'assistant',
      author: 'mate',
      text: `[change](${url})`,
    });
  }
  expect(await store.pullLinks([thread])).toEqual(new Map([[thread, [url]]]));
});

test('sidebar waits track the pending wake and latest exchange', async () => {
  const id = await webThread();
  const store = new PostgresWebStore(database().sql);
  const wakes = new PostgresWakeStore(database().sql);
  const ref = webRef(id);
  const key = threadKey(ref);
  const status = async () => (await store.waits([id])).get(id);
  await store.add(id, {
    role: 'assistant',
    author: 'mate',
    text: 'Confirm: Continue?\n\nYour move',
  });
  expect(await status()).toBe('reply');
  await wakes.put({
    key,
    ref,
    asker: 'jo',
    note: 'check',
    dueAt: Date.now() + 600000,
    createdAt: Date.now(),
    pr: null,
  });
  expect(await status()).toBe('timer');
  await wakes.cancel(key);
  expect(await status()).toBe('reply');
  await store.add(id, { role: 'user', author: 'jo', text: 'Yes' });
  expect(await status()).toBeUndefined();
});
