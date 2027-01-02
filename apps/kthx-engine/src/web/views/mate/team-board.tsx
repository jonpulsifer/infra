import {
  Check,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Send,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { api } from './lib/api.ts';
import type { Me, TeamMessage, TeamTask, TeamTaskStatus } from './lib/types.ts';

const STATUS_TONE: Record<
  TeamTaskStatus,
  'idle' | 'accent' | 'success' | 'destructive'
> = {
  open: 'idle',
  claimed: 'accent',
  blocked: 'idle',
  review: 'accent',
  done: 'success',
  failed: 'destructive',
};

const STATUS_OPTIONS: readonly {
  readonly value: TeamTaskStatus | 'all';
  readonly label: string;
}[] = [
  { value: 'all', label: 'All' },
  { value: 'open', label: 'Open' },
  { value: 'claimed', label: 'Claimed' },
  { value: 'blocked', label: 'Blocked' },
  { value: 'review', label: 'Review' },
  { value: 'done', label: 'Done' },
  { value: 'failed', label: 'Failed' },
];

export function TeamBoard({ me }: { readonly me: Me }) {
  const [tasks, setTasks] = useState<TeamTask[]>([]);
  const [filter, setFilter] = useState<TeamTaskStatus | 'all'>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [messages, setMessages] = useState<TeamMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newOwner, setNewOwner] = useState('');
  const [replyText, setReplyText] = useState('');

  const loadTasks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await api.teamTasks(
        filter === 'all' ? undefined : { status: filter },
      );
      setTasks(list);
      setSelectedId((prev) =>
        prev && list.some((t) => t.id === prev) ? prev : (list[0]?.id ?? null),
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed loading team tasks.',
      );
    } finally {
      setLoading(false);
    }
  }, [filter]);

  const loadMessages = useCallback(async (taskId: string | null) => {
    if (!taskId) {
      setMessages([]);
      return;
    }
    try {
      const detail = await api.teamTaskDetail(taskId);
      setMessages(detail.messages);
      setTasks((prev) =>
        prev.map((t) => (t.id === detail.task.id ? detail.task : t)),
      );
    } catch {
      setMessages([]);
    }
  }, []);

  useEffect(() => {
    void loadTasks();
  }, [loadTasks]);

  useEffect(() => {
    void loadMessages(selectedId);
  }, [selectedId, loadMessages]);

  const selected = tasks.find((t) => t.id === selectedId) ?? null;

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    const title = newTitle.trim();
    if (!title) return;
    setBusy(true);
    setError(null);
    try {
      const created = await api.createTeamTask({
        title,
        description: newDesc.trim() || undefined,
        ownerAgentId: newOwner.trim() || null,
      });
      setNewTitle('');
      setNewDesc('');
      setNewOwner('');
      setCreating(false);
      await loadTasks();
      setSelectedId(created.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed creating task.');
    } finally {
      setBusy(false);
    }
  };

  const handleAction = async (
    action: 'approve' | 'pause' | 'resume' | 'cancel' | 'message',
    text?: string,
  ) => {
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await api.teamTaskAction(selected.id, {
        action,
        text: text?.trim() || undefined,
      });
      setTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
      if (action === 'message') setReplyText('');
      await loadMessages(selected.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1">
          {STATUS_OPTIONS.map((option) => (
            <Button
              key={option.value}
              type="button"
              size="sm"
              variant={filter === option.value ? 'default' : 'ghost'}
              className="h-7 px-2 text-xs"
              onClick={() => setFilter(option.value)}
            >
              {option.label}
            </Button>
          ))}
        </div>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 px-2 text-xs"
            onClick={() => setCreating((v) => !v)}
          >
            <Plus aria-hidden="true" className="size-3.5" />
            New task
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label="Refresh team board"
            disabled={loading}
            onClick={() => {
              void loadTasks();
              void loadMessages(selectedId);
            }}
          >
            <RefreshCw aria-hidden="true" className="size-3.5" />
          </Button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-sm border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-destructive"
        >
          {error}
        </div>
      )}

      {creating && (
        <form
          className="space-y-2 rounded-sm border border-border bg-background p-2.5"
          onSubmit={(event) => void handleCreate(event)}
        >
          <input
            type="text"
            aria-label="Task title"
            placeholder="Task title"
            value={newTitle}
            onChange={(event) => setNewTitle(event.target.value)}
            className="h-8 w-full rounded-sm border border-input bg-card px-2 text-xs text-foreground"
            required
          />
          <textarea
            aria-label="Task description"
            placeholder="Description or acceptance criteria"
            value={newDesc}
            onChange={(event) => setNewDesc(event.target.value)}
            rows={2}
            className="w-full rounded-sm border border-input bg-card px-2 py-1.5 text-xs text-foreground"
          />
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Assign agent"
              value={newOwner}
              onChange={(event) => setNewOwner(event.target.value)}
              className="h-8 rounded-sm border border-input bg-card px-2 text-xs text-foreground"
            >
              <option value="">Unassigned (open)</option>
              {me.profiles.map((profile) => (
                <option key={profile} value={profile}>
                  {me.profileNames?.[profile] ?? profile}
                </option>
              ))}
            </select>
            <Button
              type="submit"
              size="sm"
              disabled={busy || !newTitle.trim()}
              className="h-8 px-3 text-xs"
            >
              Create
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setCreating(false)}
              className="h-8 px-2 text-xs"
            >
              Cancel
            </Button>
          </div>
        </form>
      )}

      {tasks.length === 0 ? (
        <p className="rounded-sm border border-border p-3 text-muted-foreground">
          {loading ? 'Loading team tasks…' : 'No team tasks match this filter.'}
        </p>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 @xl:grid-cols-5">
          <div className="min-h-0 space-y-1.5 overflow-y-auto @xl:col-span-2">
            {tasks.map((task) => (
              <button
                key={task.id}
                type="button"
                onClick={() => setSelectedId(task.id)}
                className={`w-full rounded-sm border p-2 text-left transition-colors ${
                  selectedId === task.id
                    ? 'border-primary bg-primary/5'
                    : 'border-border bg-background hover:bg-muted/40'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="font-medium leading-snug">{task.title}</span>
                  <Badge tone={STATUS_TONE[task.status]}>{task.status}</Badge>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[10px] text-muted-foreground">
                  <span>{task.id}</span>
                  {task.ownerAgentId && <span>@{task.ownerAgentId}</span>}
                  {task.sandboxName && <span>{task.sandboxName}</span>}
                </div>
              </button>
            ))}
          </div>

          {selected && (
            <div className="flex min-h-0 flex-col gap-2 rounded-sm border border-border bg-background p-2.5 @xl:col-span-3">
              <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border pb-2">
                <div className="min-w-0">
                  <h3 className="font-semibold">{selected.title}</h3>
                  <p className="mt-0.5 font-mono text-[10px] text-muted-foreground">
                    {selected.id} · by {selected.createdBy}
                    {selected.ownerAgentId
                      ? ` · @${selected.ownerAgentId}`
                      : ''}
                    {selected.hopCount > 0
                      ? ` · ${selected.hopCount} hops`
                      : ''}
                  </p>
                </div>
                <Badge tone={STATUS_TONE[selected.status]}>
                  {selected.status}
                </Badge>
              </div>

              {selected.description && (
                <p className="whitespace-pre-wrap text-muted-foreground">
                  {selected.description}
                </p>
              )}

              {(selected.branch || selected.prUrl) && (
                <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                  {selected.branch && (
                    <Badge tone="idle">{selected.branch}</Badge>
                  )}
                  {selected.prUrl && (
                    <a
                      href={selected.prUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-primary underline"
                    >
                      PR
                    </a>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-1">
                {(selected.status === 'review' ||
                  selected.status === 'blocked') && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    className="h-7 px-2 text-xs"
                    onClick={() => void handleAction('approve')}
                  >
                    <Check aria-hidden="true" className="size-3.5" />
                    Approve
                  </Button>
                )}
                {selected.status === 'claimed' && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    className="h-7 px-2 text-xs"
                    onClick={() => void handleAction('pause')}
                  >
                    <Pause aria-hidden="true" className="size-3.5" />
                    Pause
                  </Button>
                )}
                {selected.status === 'blocked' && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    className="h-7 px-2 text-xs"
                    onClick={() => void handleAction('resume')}
                  >
                    <Play aria-hidden="true" className="size-3.5" />
                    Resume
                  </Button>
                )}
                {selected.status !== 'done' && selected.status !== 'failed' && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    className="h-7 px-2 text-xs text-destructive hover:bg-destructive/10"
                    onClick={() => void handleAction('cancel')}
                  >
                    <XCircle aria-hidden="true" className="size-3.5" />
                    Cancel
                  </Button>
                )}
              </div>

              <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto border-t border-border pt-2">
                {messages.length === 0 ? (
                  <p className="text-muted-foreground">No messages yet.</p>
                ) : (
                  messages.map((msg) => (
                    <div
                      key={msg.id}
                      className="rounded-sm border border-border bg-card p-2"
                    >
                      <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-muted-foreground">
                        <span>{msg.author}</span>
                        <span>
                          {new Date(msg.createdAt).toLocaleTimeString()}
                        </span>
                      </div>
                      <p className="mt-1 whitespace-pre-wrap">{msg.body}</p>
                    </div>
                  ))
                )}
              </div>

              <form
                className="flex items-center gap-1.5 border-t border-border pt-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!replyText.trim()) return;
                  void handleAction('message', replyText);
                }}
              >
                <input
                  type="text"
                  aria-label="Message task owner"
                  placeholder="Post a note or instruction…"
                  value={replyText}
                  onChange={(event) => setReplyText(event.target.value)}
                  className="h-8 min-w-0 flex-1 rounded-sm border border-input bg-card px-2 text-xs text-foreground"
                />
                <Button
                  type="submit"
                  size="sm"
                  disabled={busy || !replyText.trim()}
                  className="h-8 px-2.5 text-xs"
                >
                  <Send aria-hidden="true" className="size-3.5" />
                  Send
                </Button>
              </form>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
