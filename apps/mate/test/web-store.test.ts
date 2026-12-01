/** `mate_web_messages`, and the memory store that keeps the same contract. */
import { describe, expect, test } from 'bun:test';
import {
  MemoryWebStore,
  PostgresWebStore,
  type WebStore,
} from '../src/web-store.ts';
import { withDatabase } from './db.ts';
import { FakeClock } from './support.ts';

const database = withDatabase();

const stores: [string, (clock: FakeClock) => WebStore][] = [
  ['postgres', (clock) => new PostgresWebStore(database().sql, clock)],
  ['memory', (clock) => new MemoryWebStore(clock)],
];

for (const [kind, storeOf] of stores) {
  describe(`the ${kind} web store`, () => {
    test('stores a message with its tools, steps and outcome, and reads it back', async () => {
      const clock = new FakeClock();
      const store = storeOf(clock);
      const thread = crypto.randomUUID();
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

    test('pages newest first, before an id, within one thread', async () => {
      const store = storeOf(new FakeClock());
      const thread = crypto.randomUUID();
      const other = crypto.randomUUID();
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
        crypto.randomUUID(),
        crypto.randomUUID(),
        crypto.randomUUID(),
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
