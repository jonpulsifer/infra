import { Globe, Hash, Lock, Trash2, UserPlus, Users, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Alert, AlertDescription } from '../../ui/alert.tsx';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../../ui/dialog.tsx';
import { api } from './lib/api.ts';
import type {
  PersonSummary,
  SpaceId,
  Thread,
  ThreadMember,
  ThreadVisibility,
} from './lib/types.ts';

export function ShareModal({
  thread,
  meId,
  isAdmin,
  onUpdated,
  onClose,
}: {
  readonly thread: Thread;
  readonly meId: string;
  readonly isAdmin: boolean;
  readonly onUpdated: (next: Thread) => void;
  readonly onClose: () => void;
}) {
  const [visibility, setVisibility] = useState<ThreadVisibility>(
    thread.visibility ?? 'private',
  );
  const [spaceId, setSpaceId] = useState<SpaceId>(
    thread.spaceId ?? 'household',
  );
  const [members, setMembers] = useState<ThreadMember[]>([]);
  const [owner, setOwner] = useState<{
    id: string;
    name: string;
    profile: string;
  } | null>(null);
  const [people, setPeople] = useState<PersonSummary[]>([]);
  const [inviteId, setInviteId] = useState('');
  const [inviteRole, setInviteRole] = useState<'editor' | 'viewer'>('editor');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canManage =
    thread.role === 'owner' || thread.ownerId === meId || isAdmin;

  const load = useCallback(async () => {
    try {
      const [m, p] = await Promise.all([
        api.members(thread.id),
        api.people().catch(() => [] as PersonSummary[]),
      ]);
      setMembers(m.members);
      setOwner(m.owner);
      setPeople(p);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not load collaborators.',
      );
    }
  }, [thread.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const candidates = people.filter(
    (p) =>
      p.id !== (owner?.id ?? thread.ownerId) &&
      !members.some((m) => m.personId === p.id),
  );

  const applyVisibility = async (
    nextVis: ThreadVisibility,
    nextSpace: SpaceId = spaceId,
  ) => {
    setSaving(true);
    setError(null);
    try {
      const updated = await api.patchThread(thread.id, {
        visibility: nextVis,
        ...(nextVis === 'space' ? { spaceId: nextSpace } : { spaceId: null }),
      });
      setVisibility(updated.visibility ?? nextVis);
      if (updated.spaceId) setSpaceId(updated.spaceId);
      onUpdated(updated);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed saving visibility.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleInvite = async () => {
    const personId = inviteId || candidates[0]?.id;
    if (!personId) return;
    setSaving(true);
    setError(null);
    try {
      await api.addMember(thread.id, personId, inviteRole);
      setInviteId('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed adding member.');
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async (personId: string) => {
    setSaving(true);
    setError(null);
    try {
      await api.removeMember(thread.id, personId);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed removing member.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent
        aria-label="Share thread"
        showCloseButton={false}
        className="gap-0 overflow-hidden p-0 sm:max-w-md"
      >
        <DialogHeader className="flex-row items-center justify-between border-b border-border px-4 py-3">
          <div className="flex items-center gap-2">
            <Users aria-hidden="true" className="size-4 text-foreground" />
            <DialogTitle className="text-sm font-semibold">
              Share thread
            </DialogTitle>
          </div>
          <DialogDescription className="sr-only">
            Manage visibility and collaborators for this session
          </DialogDescription>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label="Close share modal"
            onClick={onClose}
            className="size-7"
          >
            <X aria-hidden="true" className="size-4" />
          </Button>
        </DialogHeader>

        <div className="space-y-4 p-4 text-xs">
          {error && (
            <Alert variant="destructive" className="py-2">
              <AlertDescription className="col-start-1 text-destructive">
                {error}
              </AlertDescription>
            </Alert>
          )}

          <div className="space-y-2">
            <p className="text-xs font-medium text-muted-foreground">
              Thread access
            </p>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { id: 'private', label: 'Private', Icon: Lock },
                  { id: 'household', label: 'Household', Icon: Globe },
                  { id: 'space', label: 'Space', Icon: Hash },
                ] as const
              ).map(({ id, label, Icon }) => (
                <button
                  key={id}
                  type="button"
                  disabled={!canManage || saving}
                  aria-pressed={visibility === id}
                  onClick={() => void applyVisibility(id)}
                  className={
                    visibility === id
                      ? 'flex items-center justify-center gap-1.5 rounded-md border border-primary bg-secondary px-2.5 py-2 font-medium text-foreground shadow-xs'
                      : 'flex items-center justify-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-2 text-muted-foreground hover:text-foreground'
                  }
                >
                  <Icon aria-hidden="true" className="size-3.5" />
                  {label}
                </button>
              ))}
            </div>

            {visibility === 'space' && (
              <div className="flex items-center gap-2 pt-1">
                <label
                  htmlFor="share-space-select"
                  className="font-mono text-caption text-muted-foreground"
                >
                  Channel
                </label>
                <select
                  id="share-space-select"
                  aria-label="Share space channel"
                  disabled={!canManage || saving}
                  value={spaceId}
                  onChange={(event) => {
                    const next = event.target.value as SpaceId;
                    setSpaceId(next);
                    void applyVisibility('space', next);
                  }}
                  className="h-8 flex-1 rounded-md border border-input bg-background px-2 font-mono text-xs text-foreground"
                >
                  <option value="household">#household</option>
                  <option value="ops">#ops</option>
                </select>
              </div>
            )}
          </div>

          <div className="space-y-2">
            <p className="text-xs font-medium text-muted-foreground">
              Collaborators
            </p>
            <ul className="divide-y divide-border rounded-md border border-border">
              {owner && (
                <li className="flex items-center justify-between px-3 py-2">
                  <span className="font-medium text-foreground">
                    {owner.name}
                  </span>
                  <Badge tone="idle">owner</Badge>
                </li>
              )}
              {members.length === 0 ? (
                <li className="px-3 py-2 text-muted-foreground">
                  No invited collaborators yet.
                </li>
              ) : (
                members.map((m) => (
                  <li
                    key={m.personId}
                    className="flex items-center justify-between gap-2 px-3 py-2"
                  >
                    <span className="font-medium text-foreground">
                      {m.name}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <Badge tone={m.role === 'editor' ? 'accent' : 'idle'}>
                        {m.role}
                      </Badge>
                      {(canManage || m.personId === meId) && (
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          disabled={saving}
                          aria-label={`Remove ${m.name}`}
                          onClick={() => void handleRemove(m.personId)}
                          className="size-6 text-muted-foreground hover:text-destructive"
                        >
                          <Trash2 aria-hidden="true" className="size-3" />
                        </Button>
                      )}
                    </div>
                  </li>
                ))
              )}
            </ul>

            {canManage && candidates.length > 0 && (
              <div className="flex items-center gap-1.5 pt-1">
                <select
                  aria-label="Invite household member"
                  value={inviteId || candidates[0]?.id || ''}
                  onChange={(event) => setInviteId(event.target.value)}
                  className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                >
                  {candidates.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.profile})
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Member role"
                  value={inviteRole}
                  onChange={(event) =>
                    setInviteRole(event.target.value as 'editor' | 'viewer')
                  }
                  className="h-8 rounded-md border border-input bg-background px-2 font-mono text-xs text-foreground"
                >
                  <option value="editor">editor</option>
                  <option value="viewer">viewer</option>
                </select>
                <Button
                  type="button"
                  size="sm"
                  disabled={saving}
                  onClick={() => void handleInvite()}
                  className="h-8 px-2.5 text-xs"
                >
                  <UserPlus aria-hidden="true" className="size-3.5" />
                  Invite
                </Button>
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
