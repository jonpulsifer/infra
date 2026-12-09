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
