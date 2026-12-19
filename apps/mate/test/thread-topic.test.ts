import { expect, test } from 'bun:test';
import { createModels } from '@earendil-works/pi-ai';
import { defaultProviders } from '../src/model.ts';
import type { ThreadTopic } from '../src/thread-topic.ts';
import {
  cleanTopicText,
  ThreadTopics,
  titleRouting,
  topicModel,
} from '../src/thread-topic.ts';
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
    async (lines, key) => {
      expect(key).toBe('slack:C1:1.1');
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

test('turning titles off stops queued excerpts from reaching a model', async () => {
  let enabled = true;
  const sampleStarted = Promise.withResolvers<void>();
  const sample = Promise.withResolvers<string[]>();
  const generate = { count: 0 };
  const topics = new ThreadTopics(
    { setTopic: async () => {} },
    async () => {
      generate.count++;
      return { title: 'DNS incident', summary: 'Trace the lookup failures.' };
    },
    new RecordingLog(),
    Date.now,
    () => enabled,
  );
  expect(
    topics.enqueue('web:queued', () => {
      sampleStarted.resolve();
      return sample.promise;
    }),
  ).toBe(true);
  await sampleStarted.promise;
  enabled = false;
  expect(topics.enqueue('web:new', async () => ['Never read'])).toBe(false);
  sample.resolve(['Investigate DNS']);
  await Bun.sleep(0);
  expect(generate.count).toBe(0);
});

test.each(['valid', 'malformed', 'unavailable'])(
  'tries the next supplied candidate when the first is not usable (%s)',
  async (primary) => {
    const models = createModels();
    for (const provider of defaultProviders()) models.setProvider(provider);
    const flash = models.getModel('opencode-go', 'deepseek-v4.1-flash');
    const luna = models.getModel('openai-codex', 'gpt-6-luna');
    if (!flash || !luna) throw new Error('summary models missing from catalog');
    const calls: string[] = [];
    const topic = { title: 'DNS incident', summary: 'Trace lookup failures.' };
    const generate = topicModel(
      {
        async completeSimple(model) {
          calls.push(model.provider);
          if (model === flash && primary === 'unavailable')
            throw new Error('offline');
          return {
            role: 'assistant',
            content: [
              {
                type: 'text',
                text:
                  model === flash && primary === 'malformed'
                    ? '{}'
                    : JSON.stringify(topic),
              },
            ],
            api: model.api,
            provider: model.provider,
            model: model.id,
            stopReason: 'stop',
            timestamp: 0,
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                total: 0,
              },
            },
          };
        },
      },
      [flash, luna],
    );
    expect(await generate(['Investigate DNS'], 'web:thread')).toEqual(topic);
    expect(calls).toEqual(
      primary === 'valid' ? ['opencode-go'] : ['opencode-go', 'openai-codex'],
    );
  },
);

test('sends a stable, distinct OpenCode routing header per topic thread', async () => {
  const headers: (string | null)[] = [];
  using server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      headers.push(request.headers.get('x-opencode-session'));
      return new Response(null, { status: 400 });
    },
  });
  const models = createModels({
    authContext: {
      env: async () => 'test-key',
      fileExists: async () => false,
    },
  });
  for (const provider of defaultProviders()) models.setProvider(provider);
  const flash = models.getModel('opencode-go', 'deepseek-v4.1-flash');
  if (!flash) throw new Error('topic model missing from catalog');
  const generate = topicModel(models, [
    { ...flash, baseUrl: server.url.origin },
  ]);
  for (const key of ['web:first', 'web:first', 'web:second']) {
    await expect(generate(['Investigate DNS'], key)).rejects.toThrow(
      'no topic model returned a usable topic',
    );
  }
  expect(headers).toHaveLength(3);
  expect(headers[0]).toMatch(/^topic-[0-9a-f]{64}$/);
  expect(headers[1]).toBe(headers[0]);
  expect(headers[2]).toMatch(/^topic-[0-9a-f]{64}$/);
  expect(headers[2]).not.toBe(headers[0]);
});

test('automatic titles use only subscription Luna and explicit choices stay pinned', () => {
  const luna = 'openai-codex/gpt-6-luna';
  const flash = 'opencode-go/deepseek-v4.1-flash';
  const go = 'opencode-go/gpt-6-luna';
  const { titleModelOrder } = titleRouting([flash, go, luna]);
  expect(titleModelOrder(null)).toEqual([luna]);
  expect(titleModelOrder('off')).toEqual([]);
  expect(titleModelOrder(flash)).toEqual([flash]);
  expect(titleModelOrder(go)).toEqual([go]);
  expect(titleRouting([flash, go]).titleModelOrder(null)).toEqual([]);
  expect(titleRouting([luna]).titleModelOrder(flash)).toEqual([]);
});
