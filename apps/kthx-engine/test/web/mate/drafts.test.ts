import { expect, test } from 'bun:test';
import { Drafts } from '../../../src/web/views/mate/lib/drafts.ts';

test('a sent message clears only its draft, not newer edits or another form', () => {
  const drafts = new Drafts('jo');
  drafts.write('thread:one', 'first draft');
  drafts.write('thread:two', 'other chat');
  drafts.write('instructions', '');
  drafts.write('thread:one', 'newer draft');
  drafts.sent('thread:one', 'first draft');
  expect(drafts.read('thread:one')).toBe('newer draft');
  drafts.sent('thread:one', ' newer draft ');
  expect(drafts.read('thread:one')).toBeNull();
  expect(drafts.read('thread:two')).toBe('other chat');
  expect(drafts.read('instructions')).toBe('');
});

test('tab storage restores unsent text after reload only for the same person', () => {
  const previous = Object.getOwnPropertyDescriptor(
    globalThis,
    'sessionStorage',
  );
  const items = new Map<string, string>();
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => items.set(key, value),
      removeItem: (key: string) => items.delete(key),
    },
  });
  try {
    new Drafts('jo').write('thread:one', 'Not sent');
    expect(new Drafts('other').read('thread:one')).toBeNull();
    const restored = new Drafts('jo');
    expect(restored.read('thread:one')).toBe('Not sent');
    restored.sent('thread:one', 'Not sent');
    expect(new Drafts('jo').read('thread:one')).toBeNull();
  } finally {
    if (previous) Object.defineProperty(globalThis, 'sessionStorage', previous);
    else Reflect.deleteProperty(globalThis, 'sessionStorage');
  }
});
