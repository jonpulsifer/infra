import { notify } from '../../../ui/toast.tsx';
import { api } from './api.ts';
import { updateMateThreadPreferences } from './sessions-store.ts';
import type { Thread } from './types.ts';

export async function setSessionArchived(
  thread: Pick<Thread, 'id' | 'title'>,
  archived: boolean,
): Promise<boolean> {
  const updated = await api.patchThread(thread.id, { archived });
  const saved = updated.archived ?? false;
  updateMateThreadPreferences(thread.id, { archived: saved });
  if (saved && archived)
    notify({
      tone: 'success',
      title: 'Session archived',
      detail: thread.title,
      action: {
        label: 'Undo',
        onSelect: async () => {
          try {
            await setSessionArchived(thread, false);
          } catch {
            notify({
              tone: 'destructive',
              title: 'Could not restore session',
              detail: thread.title,
            });
          }
        },
      },
    });
  return saved;
}
