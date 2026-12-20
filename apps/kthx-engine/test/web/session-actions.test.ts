import { expect, spyOn, test } from 'bun:test';
import { activeToasts, dismissToast } from '../../src/web/ui/toast.tsx';
import { api } from '../../src/web/views/mate/lib/api.ts';
import { setSessionArchived } from '../../src/web/views/mate/lib/session-actions.ts';
import type { Thread } from '../../src/web/views/mate/lib/types.ts';

test('Undo restores the archived session by ID without a second archive toast', async () => {
  const thread: Thread = {
    id: 's42',
    title: 'Notes',
    state: 'idle',
    profile: 'operator',
    updatedAt: new Date().toISOString(),
  };
  const patch = spyOn(api, 'patchThread')
    .mockResolvedValueOnce({ ...thread, archived: true })
    .mockResolvedValueOnce({ ...thread, archived: false });
  const before = activeToasts().length;
  try {
    expect(await setSessionArchived(thread, true)).toBe(true);
    const undo = activeToasts()[before]?.action;
    expect(undo?.label).toBe('Undo');
    await undo?.onSelect();
    expect(patch.mock.calls).toEqual([
      ['s42', { archived: true }],
      ['s42', { archived: false }],
    ]);
    expect(activeToasts()).toHaveLength(before + 1);
  } finally {
    patch.mockRestore();
    for (const toast of activeToasts().slice(before)) dismissToast(toast.id);
  }
});
