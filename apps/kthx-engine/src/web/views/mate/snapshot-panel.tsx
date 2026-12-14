import {
  Camera,
  GitBranch,
  HardDrive,
  PauseCircle,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import type { SandboxState, Thread, ThreadSnapshot } from './lib/types.ts';

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let value = bytes;
  let unit = 'B';
  for (const next of units) {
    if (value < 1024) break;
    value /= 1024;
    unit = next;
  }
  return `${value >= 10 || unit === 'KiB' ? value.toFixed(0) : value.toFixed(1)} ${unit}`;
}

export function sandboxStateMeta(state: SandboxState): {
  label: string;
  tone: 'success' | 'warning' | 'accent' | 'idle';
} {
  switch (state) {
    case 'active':
      return { label: 'Active', tone: 'success' };
    case 'suspended':
      return { label: 'Worker paused', tone: 'warning' };
    case 'snapshotted':
      return { label: 'Snapshotted', tone: 'accent' };
    case 'none':
      return { label: 'No worker', tone: 'idle' };
  }
}

function triggerLabel(snapshot: ThreadSnapshot): string {
  if (snapshot.label) return snapshot.label;
  switch (snapshot.trigger) {
    case 'manual':
      return 'Manual checkpoint';
    case 'quiet':
      return 'Idle snapshot';
    case 'preempted':
      return 'Preempted snapshot';
    case 'suspend-expired':
      return 'Deep-idle archive';
    case 'no-pvc':
      return 'Archive';
  }
}

export function SnapshotSection({
  thread,
  snapshots,
  disabled,
  onSuspend,
  onCapture,
  onRestore,
  onDelete,
}: {
  readonly thread: Thread;
  readonly snapshots: readonly ThreadSnapshot[];
  readonly disabled: boolean;
  onSuspend?(): Promise<void>;
  onCapture?(label: string | null): Promise<void>;
  onRestore?(snapshotId: string): Promise<void>;
  onDelete?(snapshotId: string): Promise<void>;
}) {
  const [label, setLabel] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const state: SandboxState =
    thread.sandboxState ?? (thread.sandbox ? 'active' : 'none');
  const badge = sandboxStateMeta(state);
  const canEdit = thread.canDrive !== false;
  const busy = disabled || pending !== null;
  const canSuspend = canEdit && state === 'active' && Boolean(onSuspend);
  const canCapture =
    canEdit &&
    (state === 'active' || state === 'suspended') &&
    Boolean(onCapture);

  async function run(action: string, fn: () => Promise<void>) {
    setPending(action);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Snapshot action failed.');
    } finally {
      setPending(null);
    }
  }

  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-xs font-semibold [&>svg]:size-3.5 [&>svg]:text-muted-foreground">
          <HardDrive aria-hidden="true" />
          Checkpoints
          {snapshots.length > 0 && (
            <span className="text-muted-foreground">{snapshots.length}</span>
          )}
        </h3>
        <Badge tone={badge.tone}>{badge.label}</Badge>
      </div>
      <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-background/40">
        {canEdit && (canSuspend || canCapture) && (
          <div className="space-y-2 p-2.5">
            {canCapture && (
              <form
                className="flex items-center gap-1.5"
                onSubmit={(event) => {
                  event.preventDefault();
                  const next = label.trim() || null;
                  void run('capture', async () => {
                    await onCapture?.(next);
                    setLabel('');
                  });
                }}
              >
                <input
                  type="text"
                  maxLength={120}
                  value={label}
                  disabled={busy}
                  onChange={(event) => setLabel(event.target.value)}
                  placeholder="Checkpoint label (optional)"
                  aria-label="Checkpoint label"
                  className="h-7 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-xs"
                />
                <Button
                  type="submit"
                  size="xs"
                  variant="outline"
                  disabled={busy}
                >
                  <Camera className="size-3" aria-hidden="true" />
                  {pending === 'capture' ? 'Saving…' : 'Save'}
                </Button>
              </form>
            )}
            {canSuspend && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-muted-foreground">
                  Your next prompt resumes the worker.
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void run('suspend', () => onSuspend!())}
                >
                  <PauseCircle className="size-3" aria-hidden="true" />
                  {pending === 'suspend' ? 'Pausing…' : 'Pause worker'}
                </Button>
              </div>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="px-3 py-2 text-[11px] text-destructive">
            {error}
          </p>
        )}
        {snapshots.length === 0 ? (
          <div className="px-3 py-2.5 text-[11px] text-muted-foreground">
            No workspace snapshots saved yet.
          </div>
        ) : (
          snapshots.map((snap) => {
            const active = thread.activeSnapshotId === snap.id;
            return (
              <div key={snap.id} className="space-y-1.5 px-3 py-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate font-medium">
                        {triggerLabel(snap)}
                      </span>
                      <Badge
                        tone={snap.kind === 'checkpoint' ? 'accent' : 'idle'}
                      >
                        {snap.kind === 'checkpoint' ? 'Checkpoint' : 'Auto'}
                      </Badge>
                      {active && <Badge tone="success">Pending restore</Badge>}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
                      <span>{formatBytes(snap.sizeBytes)}</span>
                      <Timestamp at={snap.createdAt} />
                      {snap.gitBranch && (
                        <span className="inline-flex items-center gap-1 font-mono">
                          <GitBranch className="size-3" aria-hidden="true" />
                          {snap.gitBranch}
                          {snap.gitSha ? ` @ ${snap.gitSha.slice(0, 7)}` : ''}
                          {snap.gitDirty ? '*' : ''}
                        </span>
                      )}
                    </div>
                  </div>
                  {canEdit && (
                    <div className="flex shrink-0 items-center gap-1">
                      {onRestore && (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={busy}
                          aria-label={`Restore ${triggerLabel(snap)}`}
                          onClick={() =>
                            void run(`restore:${snap.id}`, () =>
                              onRestore(snap.id),
                            )
                          }
                        >
                          <RotateCcw className="size-3" aria-hidden="true" />
                          {pending === `restore:${snap.id}`
                            ? 'Restoring…'
                            : 'Restore'}
                        </Button>
                      )}
                      {onDelete && (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={pending !== null}
                          aria-label={`Delete ${triggerLabel(snap)}`}
                          onClick={() =>
                            void run(`delete:${snap.id}`, () =>
                              onDelete(snap.id),
                            )
                          }
                        >
                          <Trash2 className="size-3" aria-hidden="true" />
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
