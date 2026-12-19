import { useEffect, useState } from 'react';
import {
  impersonate,
  memberView,
  stopImpersonating,
  VIEWS,
} from '../../impersonation.ts';
import { Button } from '../../ui/button.tsx';

type Member = { id: string; name: string; profile: string };

export function MemberPicker() {
  const [members, setMembers] = useState<Member[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void fetch(VIEWS, { cache: 'no-store', signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (!Array.isArray(result.members)) throw new Error();
        setMembers(result.members);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError('Member access is unavailable. Reload to try again.');
      });
    return () => controller.abort();
  }, []);
  async function start(member: Member) {
    if (
      !window.confirm(
        `Impersonate ${member.name} (@${member.id}) in this tab? Messages and changes are real and use their permissions.`,
      )
    )
      return;
    setBusy(true);
    try {
      await impersonate(member.id);
    } catch {
      setError(
        'Could not start impersonation. Check your sign-in and browser storage, then reload.',
      );
      setBusy(false);
    }
  }
  return (
    <section aria-label="Member access" className="space-y-3">
      <h2 className="text-2xl font-semibold tracking-tight">
        Impersonate a member
      </h2>
      <p className="max-w-prose text-sm text-muted-foreground">
        Test the console with a member’s permissions for 15 minutes in this tab.
        Changes affect their account. Activity records both identities. Starting
        a new view ends the previous one.
      </p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {!members && !error && <p role="status">Loading members…</p>}
      {members?.length === 0 && <p>No eligible household members.</p>}
      <ul className="divide-y divide-border">
        {members?.map((member) => (
          <li
            key={member.id}
            className="flex flex-wrap items-center justify-between gap-3 py-3"
          >
            <div>
              <div className="text-sm font-medium">{member.name}</div>
              <div className="font-mono text-xs text-muted-foreground">
                @{member.id} · {member.profile}
              </div>
            </div>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void start(member)}
            >
              Impersonate
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function MemberBanner({ name }: { name?: string }) {
  if (!memberView) return null;
  return (
    <div
      role="status"
      className="sticky top-0 z-40 flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-status-building/40 bg-amber-100 px-4 py-2 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-100"
    >
      <span>
        {name ? (
          <>
            <strong>
              Impersonating {name} (@{memberView.target})
            </strong>{' '}
            · Changes are real · Ends{' '}
            {new Date(memberView.expiresAt).toLocaleTimeString([], {
              hour: 'numeric',
              minute: '2-digit',
            })}
          </>
        ) : (
          'Member view expired or unavailable. Return to your own account.'
        )}
      </span>
      <Button size="sm" onClick={() => void stopImpersonating()}>
        Stop impersonating
      </Button>
    </div>
  );
}
