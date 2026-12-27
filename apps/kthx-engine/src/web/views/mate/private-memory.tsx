import { useCallback, useEffect, useState } from 'react';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { formatTimestamp } from './lib/admin.ts';
import { ApiError, call } from './lib/api.ts';

type Item = {
  id: string;
  revision: string;
  text: string;
  source: 'chat' | 'settings' | 'legacy';
  paused: boolean;
  pending: boolean;
  updatedAt: string | null;
  updatedBy?: string | null;
  lastIncludedAt: string | null;
};
type Result = { items: Item[] };
const origin = {
  legacy: 'Original private note',
  settings: 'Added in Settings',
  chat: 'From /remember',
};
const path = '/api/mate/memories';
type Action =
  'edit' | 'add' | 'pause' | 'resume' | 'delete' | 'approve' | 'reject';

export function PrivateMemories({
  onDirtyChange,
}: {
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [text, setText] = useState('');
  const [id, select] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const current = items?.find((item) => item.id === id);
  const dirty = text.trim() !== (current?.text ?? '');
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [onDirtyChange, dirty]);
  const reload = useCallback(async (signal?: AbortSignal) => {
    setBusy(true);
    try {
      const data = await call<Result>(path, { signal, cache: 'no-store' });
      if (signal?.aborted) return;
      setItems(data.items);
      setError('');
      setConflict(false);
    } catch {
      if (!signal?.aborted)
        setError('Could not load your memories. Try again.');
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void reload(controller.signal);
    return () => controller.abort();
  }, [reload]);
  function edit(item?: Item) {
    setText(item?.text ?? '');
    select(item?.id ?? null);
    setError('');
    setStatus('');
  }
  async function save(action: Action, item?: Item) {
    if (busy || conflict || !items) return;
    if (
      action === 'delete' &&
      !window.confirm(
        'Delete this memory? Earlier conversations will not change.',
      )
    )
      return;
    setBusy(true);
    setStatus('');
    setError('');
    try {
      const result = await call<Result>(path, {
        method: 'POST',
        body: {
          action,
          ...(item ? { id: item.id, revision: item.revision } : {}),
          ...(action === 'edit' || action === 'add'
            ? { text: text.trim() }
            : {}),
        },
      });
      setItems(result.items);
      edit();
      setStatus(
        {
          add: 'Memory saved.',
          edit: 'Memory saved.',
          approve: 'Memory approved.',
          reject: 'Suggestion dismissed.',
          delete: 'Memory deleted.',
          pause: 'Memory paused.',
          resume: 'Memory resumed.',
        }[action],
      );
    } catch (error) {
      const stale = error instanceof ApiError && error.status === 409;
      setConflict(stale);
      setError(
        stale
          ? 'This memory changed elsewhere. Reload to compare before saving.'
          : error instanceof Error
            ? error.message
            : 'Could not confirm the change.',
      );
    } finally {
      setBusy(false);
    }
  }
  const saved = items?.filter((item) => !item.pending) ?? [];
  const pending = items?.filter((item) => item.pending) ?? [];
  const locked = busy || conflict || dirty || id !== null;
  const editor = (
    <form
      className="grid min-w-0 gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty && text.trim() && (!id || current))
          void save(current ? 'edit' : 'add', current);
      }}
    >
      <label className="grid min-w-0 gap-2 font-medium">
        {id ? 'Edit memory' : 'Add a memory'}
        <textarea
          className="min-w-0 resize-y rounded-lg border bg-background p-3 text-sm font-normal"
          rows={3}
          maxLength={16000}
          autoComplete="off"
          placeholder="For example: My time zone is Atlantic."
          value={text}
          disabled={busy || !items}
          onChange={(e) => {
            setText(e.target.value);
            setStatus('');
          }}
        />
      </label>
      {id && !current && (
        <p>This memory no longer exists. Copy any edits before discarding.</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          disabled={
            busy || conflict || !dirty || !text.trim() || !!(id && !current)
          }
        >
          Save memory
        </Button>
        {(dirty || id) && (
          <Button
            type="button"
            variant="outline"
            disabled={busy || conflict}
            onClick={() => edit()}
          >
            Discard edits
          </Button>
        )}
      </div>
    </form>
  );
  return (
    <section
      className="space-y-5 text-sm wrap-anywhere"
      aria-label="My private memory"
    >
      <div className="space-y-2 rounded-lg border bg-muted/30 p-4">
        <h3 className="font-semibold">Only in your private personal chats</h3>
        <p>
          Active memories can inform replies in unshared personal web chats.
          Shared chats, calls, named agents and workflows don’t use them. Save
          facts, not secrets.
        </p>
        <p className="text-muted-foreground">
          Pause or delete to stop future use. This doesn't erase prior
          transcripts, change a turn in progress or clear separate chat recall.
        </p>
      </div>
      {error && (
        <div className="space-y-2">
          <p role="alert" className="text-destructive">
            {error}
          </p>
          {(conflict || !items) && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void reload()}
            >
              {conflict ? 'Load latest and keep draft' : 'Retry'}
            </Button>
          )}
        </div>
      )}
      {(busy || status) && (
        <p role="status">{busy ? 'Updating memories…' : status}</p>
      )}
      {!current && editor}
      <section className="space-y-2">
        <h3 className="font-semibold">Suggestions ({pending.length})</h3>
        <p className="text-muted-foreground">
          Type <code>/remember</code> followed by a fact in personal chat to
          send it here for review, not to the model. Only approved suggestions
          become memories.
        </p>
        {pending.map((item) => (
          <div className="space-y-2 rounded-lg border p-3" key={item.id}>
            <p className="whitespace-pre-wrap">{item.text}</p>
            <p className="text-xs text-muted-foreground">
              {origin[item.source]} ·{' '}
              {item.updatedAt && formatTimestamp(item.updatedAt)}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={locked}
                onClick={() => void save('approve', item)}
              >
                Approve
              </Button>
              <Button
                variant="outline"
                disabled={locked}
                onClick={() => void save('reject', item)}
              >
                Dismiss
              </Button>
            </div>
          </div>
        ))}
      </section>
      <section className="space-y-3">
        <h3 className="font-semibold">Saved memories ({saved.length})</h3>
        {items && !saved.length && (
          <p className="text-muted-foreground">No saved memories.</p>
        )}
        {saved.map((item) => (
          <div key={item.id} className="space-y-3 rounded-lg border p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">
                {origin[item.source]}
              </span>
              <Badge tone={item.paused ? 'idle' : 'success'}>
                {item.paused ? 'Paused' : 'Active'}
              </Badge>
            </div>
            <p className="whitespace-pre-wrap">{item.text}</p>
            <p className="text-xs text-muted-foreground">
              {item.updatedAt
                ? `Updated ${formatTimestamp(item.updatedAt)}`
                : 'Last edit unknown'}
              {item.updatedBy ? ` by ${item.updatedBy}` : ''} · Last recorded
              inclusion:{' '}
              {item.lastIncludedAt
                ? formatTimestamp(item.lastIncludedAt)
                : 'Unknown'}
            </p>
            {id === item.id ? (
              editor
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  disabled={locked}
                  onClick={() => edit(item)}
                >
                  Edit
                </Button>
                <Button
                  variant="outline"
                  disabled={locked}
                  onClick={() =>
                    void save(item.paused ? 'resume' : 'pause', item)
                  }
                >
                  {item.paused ? 'Resume' : 'Pause'}
                </Button>
                <Button
                  variant="destructive"
                  disabled={locked}
                  onClick={() => void save('delete', item)}
                >
                  Delete
                </Button>
              </div>
            )}
          </div>
        ))}
      </section>
    </section>
  );
}
