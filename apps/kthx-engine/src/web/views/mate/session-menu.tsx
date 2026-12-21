import {
  Archive,
  ArchiveRestore,
  Ellipsis,
  Link2,
  Pencil,
  SquarePen,
  Star,
} from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../ui/button.tsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '../../ui/dialog.tsx';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../../ui/dropdown-menu.tsx';
import { Input } from '../../ui/input.tsx';
import { notify } from '../../ui/toast.tsx';
import { api } from './lib/api.ts';
import { setSessionArchived } from './lib/session-actions.ts';
import { updateMateThreadPreferences } from './lib/sessions-store.ts';
import type { Thread } from './lib/types.ts';

export function SessionMenu({
  thread,
  header = false,
  onNavigate,
}: {
  thread: Thread;
  header?: boolean;
  onNavigate: (path: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const owner = !thread.source && thread.role === 'owner';
  const path = `/mate/${encodeURIComponent(thread.id)}`;
  async function run(action: () => Promise<void>, failure: string) {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch {
      notify({ tone: 'destructive', title: failure, detail: thread.title });
    } finally {
      setBusy(false);
    }
  }
  async function rename() {
    const title = draft?.trim();
    if (!title) return;
    const saved = await api.patchThread(thread.id, { title });
    updateMateThreadPreferences(thread.id, {
      title: saved.title,
      topicPending: false,
    });
    setDraft(null);
  }
  async function archive() {
    const archived = await setSessionArchived(thread, !thread.archived);
    if (archived && location.pathname === path) onNavigate('/mate');
  }
  async function copy() {
    await navigator.clipboard.writeText(location.origin + path);
    notify({ tone: 'success', title: 'Session link copied' });
  }
  async function pin() {
    const result = await api.setThreadFavourite(thread.id, !thread.favourite);
    updateMateThreadPreferences(thread.id, result);
  }
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          disabled={busy}
          aria-label={`Actions for ${thread.title || 'Untitled session'}`}
          className={
            header
              ? 'flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-muted data-[state=open]:bg-muted md:hidden'
              : 'absolute right-0 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground focus-visible:opacity-100 group-hover/menu-item:opacity-100 group-focus-within/menu-item:opacity-100 data-[state=open]:opacity-100 max-md:size-11 md:pointer-fine:opacity-0'
          }
        >
          <Ellipsis className="size-4" aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          collisionPadding={8}
          className="max-md:min-w-48 max-md:[&_[role=menuitem]]:min-h-11 max-md:[&_[role=menuitem]]:text-base"
        >
          {header && (
            <DropdownMenuItem
              className="sm:hidden"
              onSelect={() => onNavigate('/mate')}
            >
              <SquarePen />
              New chat
            </DropdownMenuItem>
          )}
          {thread.favourite !== undefined && (
            <DropdownMenuItem
              onSelect={() => void run(pin, 'Could not update favourite')}
            >
              <Star />
              {thread.favourite ? 'Unpin' : 'Pin to top'}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            onSelect={() => void run(copy, 'Could not copy link')}
          >
            <Link2 />
            Copy link
          </DropdownMenuItem>
          {owner && (
            <>
              <DropdownMenuItem onSelect={() => setDraft(thread.title)}>
                <Pencil />
                Rename
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => void run(archive, 'Could not update archive')}
              >
                {thread.archived ? <ArchiveRestore /> : <Archive />}
                {thread.archived ? 'Unarchive' : 'Archive'}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {draft !== null && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !busy) setDraft(null);
          }}
        >
          <DialogContent className="sm:max-w-sm">
            <DialogTitle>Rename session</DialogTitle>
            <DialogDescription>
              Everyone with access will see the new name.
            </DialogDescription>
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                void run(rename, 'Could not rename session');
              }}
            >
              <Input
                aria-label="Session name"
                value={draft}
                maxLength={120}
                required
                disabled={busy}
                onChange={(event) => setDraft(event.target.value)}
              />
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setDraft(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={
                    busy || !draft.trim() || draft.trim() === thread.title
                  }
                >
                  Save
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
