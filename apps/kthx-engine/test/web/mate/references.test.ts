import { expect, test } from 'bun:test';
import {
  classifyReference,
  messageReferences,
} from '../../../src/web/views/mate/lib/references.ts';

test('recognizes only approved HTTPS reference destinations', () => {
  for (const url of [
    'http://demo.kthx.dev',
    'https://demo.kthx.dev.example',
    'https://user:pass@demo.kthx.dev',
    'https://demo.kthx.dev:8080',
    'https://chatgpt.com.example/share/123',
    'https://kthx.dev',
    'https://x.y.kthx.dev',
  ])
    expect(classifyReference(url)).toBeNull();
  expect(classifyReference('https://demo.kthx.dev')?.provider).toBe('kthx');
  expect(classifyReference('https://chatgpt.com/share/123')?.provider).toBe(
    'ChatGPT',
  );
  expect(
    classifyReference('https://gemini.google.com/share/123')?.provider,
  ).toBe('Gemini');
});

test('collects distinct links from prose and markdown while skipping code', () => {
  const refs = messageReferences(
    [
      '[Demo](https://demo.kthx.dev/page_(new)).',
      'Also https://demo.kthx.dev/page_(new).',
      '`https://code.kthx.dev`',
      '```txt\nhttps://sample.kthx.dev\n```',
    ].join('\n'),
  );
  expect(refs.map((ref) => ref.href)).toEqual([
    'https://demo.kthx.dev/page_(new)',
  ]);
});
