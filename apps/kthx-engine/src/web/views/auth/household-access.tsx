import { useCallback, useEffect, useState } from 'react';
import type {
  CreatedInvite,
  HouseholdUserSummary,
  MemberInviteSummary,
} from '../../../auth/invites.ts';
import {
  createInvite,
  listHouseholdUsers,
  listInvites,
  revokeInvite,
  setUserDisabled,
} from '../../auth-client.ts';
import { Button } from '../../ui/button.tsx';
import { Field } from '../../ui/field.tsx';

export function HouseholdAccess() {
  const [users, setUsers] = useState<readonly HouseholdUserSummary[]>([]);
  const [invites, setInvites] = useState<readonly MemberInviteSummary[]>([]);
  const [created, setCreated] = useState<CreatedInvite | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [personId, setPersonId] = useState('');
  const [login, setLogin] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [role, setRole] = useState<'member' | 'admin'>('member');

  const refresh = useCallback(async () => {
    const [u, i] = await Promise.all([listHouseholdUsers(), listInvites()]);
    if (u.ok) setUsers(u.value);
    else setError(u.failure.message);
    if (i.ok) setInvites(i.value);
    else setError(i.failure.message);
  }, []);

  useEffect(() => {
    void refresh().catch(() => {
      setError('Could not load household accounts.');
    });
  }, [refresh]);

  const submitInvite = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setCreated(null);
    try {
      const result = await createInvite({
        personId: personId.trim(),
        login: login.trim(),
        displayName: displayName.trim(),
        role,
      });
      if (!result.ok) {
        setError(result.failure.message);
      } else {
        setCreated(result.value);
        setPersonId('');
        setLogin('');
        setDisplayName('');
        setRole('member');
        await refresh();
      }
    } catch {
      setError('Could not create invite link.');
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      const result = await revokeInvite(id);
      if (!result.ok) setError(result.failure.message);
      else await refresh();
    } finally {
      setBusy(false);
    }
  };

  const handleToggleDisabled = async (user: HouseholdUserSummary) => {
    setBusy(true);
    setError(null);
    try {
      const result = await setUserDisabled(user.id, user.disabledAt === null);
      if (!result.ok) setError(result.failure.message);
      else await refresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-4" aria-label="Household passkeys and invites">
      <div>
        <h2 className="text-2xl font-semibold tracking-tight">
          Household passkeys &amp; invites
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Create a one-time invite link so a household member can enrol a
          passkey on this console.
        </p>
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {created && (
        <div className="space-y-2 rounded-md border border-border bg-secondary/40 p-3 text-sm">
          <p className="font-medium">
            Invite created for {created.displayName} ({created.login})
          </p>
          <p className="break-all font-mono text-xs">{created.inviteUrl}</p>
          <p className="text-xs text-muted-foreground">
            Expires {new Date(created.expiresAt).toLocaleString()}. Shown once —
            copy and share it directly.
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              void navigator.clipboard?.writeText(created.inviteUrl)
            }
          >
            Copy link
          </Button>
        </div>
      )}

      <form
        className="grid gap-3 rounded-md border border-border p-4 sm:grid-cols-2"
        onSubmit={(event) => void submitInvite(event)}
      >
        <Field
          name="invite-person-id"
          label="Person ID"
          placeholder="e.g. alice"
          value={personId}
          onChange={(event) => setPersonId(event.currentTarget.value)}
        />
        <Field
          name="invite-login"
          label="Email / login"
          type="email"
          placeholder="alice@example.com"
          value={login}
          onChange={(event) => setLogin(event.currentTarget.value)}
        />
        <Field
          name="invite-display-name"
          label="Display name"
          placeholder="Alice"
          value={displayName}
          onChange={(event) => setDisplayName(event.currentTarget.value)}
        />
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          <span>Role</span>
          <select
            className="h-9 rounded-md border border-input bg-background px-3 text-sm"
            value={role}
            onChange={(event) =>
              setRole(
                event.currentTarget.value === 'admin' ? 'admin' : 'member',
              )
            }
          >
            <option value="member">Member</option>
            <option value="admin">Admin</option>
          </select>
        </label>
        <div className="sm:col-span-2">
          <Button
            type="submit"
            disabled={
              busy || !personId.trim() || !login.trim() || !displayName.trim()
            }
          >
            Create invite link
          </Button>
        </div>
      </form>

      {invites.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-base font-semibold">Pending invites</h3>
          <ul className="divide-y divide-border border-y border-border">
            {invites.map((invite) => (
              <li
                key={invite.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
              >
                <div>
                  <span className="font-medium">{invite.displayName}</span>{' '}
                  <span className="font-mono text-xs text-muted-foreground">
                    @{invite.personId} · {invite.login} · {invite.role}
                  </span>
                  <p className="text-xs text-muted-foreground">
                    Expires {new Date(invite.expiresAt).toLocaleString()}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void handleRevoke(invite.id)}
                >
                  Revoke
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {users.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-base font-semibold">Accounts</h3>
          <ul className="divide-y divide-border border-y border-border">
            {users.map((user) => (
              <li
                key={user.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
              >
                <div>
                  <span className="font-medium">{user.displayName}</span>{' '}
                  <span className="font-mono text-xs text-muted-foreground">
                    {user.personId ? `@${user.personId} · ` : ''}
                    {user.login ?? 'unnamed'} ·{' '}
                    {user.isOwner ? 'owner' : user.role}
                    {user.disabledAt ? ' · disabled' : ''}
                  </span>
                </div>
                {!user.isOwner && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void handleToggleDisabled(user)}
                  >
                    {user.disabledAt ? 'Re-enable' : 'Disable'}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
