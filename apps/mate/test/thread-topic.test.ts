import { expect, test } from 'bun:test';
import type { ThreadTopic } from '../src/thread-topic.ts';
import { cleanTopicText, ThreadTopics } from '../src/thread-topic.ts';
import { RecordingLog } from './support.ts';

test('cleans source markup, links, pasted code and token-shaped text', () => {
  expect(
    cleanTopicText(
      '<@U1234> Talk about DNS https://example.com/a\n```txt\nprivate logs here\n```\nBearer secret123456',
    ),
  ).toBe('Talk about DNS [redacted]');
});

test('coalesces concurrent reads and saves one topic from bounded clean excerpts', async () => {
  const topic: ThreadTopic = {
    title: 'DNS incident',
    summary: 'Trace the lookup failures.',
  };
  const saved = Promise.withResolvers<{ key: string; value: ThreadTopic }>();
  const seen: (readonly string[])[] = [];
  const topics = new ThreadTopics(
    { setTopic: async (key, value) => saved.resolve({ key, value }) },
    async (lines) => {
      seen.push(lines);
      return topic;
    },
    new RecordingLog(),
  );
  expect(
    topics.enqueue('slack:C1:1.1', async () => [
      '<@U123> DNS failed',
      'DNS failed',
      'x '.repeat(300),
    ]),
  ).toBe(true);
  expect(topics.enqueue('slack:C1:1.1', async () => ['not read twice'])).toBe(
    true,
  );
  expect(await saved.promise).toEqual({ key: 'slack:C1:1.1', value: topic });
  expect(seen).toHaveLength(1);
  expect(seen[0]?.[0]).toBe('DNS failed');
  expect(seen[0]?.[1]).toHaveLength(320);
});
