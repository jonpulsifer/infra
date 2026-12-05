import { expect, test } from 'bun:test';
import { Drafts } from '../src/lib/drafts.ts';
import { readRoute, routeHash } from '../src/lib/navigation.ts';

test('chat, archived thread, settings and new chat hashes restore the same routes', () => {
  for (const route of [
    { thread: null, tab: null },
    { thread: 'slack:C123:1760000000.000002', tab: null },
    { thread: null, tab: 'general' },
    { thread: null, tab: 'controls' },
  ] as const)
    expect(readRoute(routeHash(route))).toEqual(route);
  expect(readRoute('#%invalid')).toEqual({ thread: null, tab: null });
  expect(readRoute('#settings/missing')).toEqual({
    thread: null,
    tab: 'general',
  });
});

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
