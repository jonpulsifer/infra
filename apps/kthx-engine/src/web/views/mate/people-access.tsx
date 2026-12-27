import { ArrowLeft, ChevronRight, Search } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { formatTimestamp } from './lib/admin.ts';
import { ApiError, call } from './lib/api.ts';

type Access = { superAdmin: boolean; agentGrants: string[] };
type Person = Access & {
  id: string;
  name: string;
  logins: string[];
  owner: boolean;
  profile: string;
  admin: boolean;
  registryAdmin: boolean;
  canManageAgents: boolean;
  registryAgentManager: boolean;
  superAdminSource: 'owner' | 'default' | 'registry' | 'override';
  turnsToday: number | null;
  lastChatAt: string | null;
  revision: number;
  history: {
    revision: number;
    actor: string;
    at: number;
    before: Access;
    after: Access;
  }[];
};
type Directory = {
  canEdit: boolean;
  people: Person[];
  targets: { key: string; name: string; coordinator?: string }[];
};
const path = '/api/mate/admin/people';
const role = (person: Person) =>
  person.owner
    ? 'Owner'
    : person.superAdmin
      ? 'Superadmin'
      : person.admin
        ? 'Admin'
        : 'Member';
const source = {
  owner: 'Installation owner',
  default: 'Household default',
  registry: 'Household registry',
  override: 'Individual override',
};

function diff(before: Access, after: Access, directory: Directory) {
  const changes: string[] = [];
  if (before.superAdmin !== after.superAdmin)
    changes.push(after.superAdmin ? 'Grant superadmin' : 'Remove superadmin');
  for (const [keys, other, action] of [
    [after.agentGrants, before.agentGrants, 'Add'],
    [before.agentGrants, after.agentGrants, 'Remove'],
  ] as const) {
    for (const key of keys)
      if (!other.includes(key)) {
        const target = directory.targets.find((t) => t.key === key);
        changes.push(`${action} ${target ? `${target.name} (${key})` : key}`);
      }
  }
  return changes.join(' · ');
}

export function PeopleAccess({
  onSaved,
  onDirtyChange,
}: {
  onSaved: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [directory, setDirectory] = useState<Directory | null>(null);
  const [id, select] = useState<string | null>(null);
  const [query, search] = useState('');
  const [draft, edit] = useState<Access | null>(null);
  const [busy, setBusy] = useState(true);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const person = directory?.people.find((p) => p.id === id);
  const changes =
    directory && person && draft ? diff(person, draft, directory) : '';
  useEffect(() => {
    onDirtyChange(!!changes);
  }, [changes, onDirtyChange]);
  const load = useCallback(async (signal?: AbortSignal) => {
    setBusy(true);
    try {
      const data = await call<Directory>(path, { signal });
      if (signal?.aborted) return;
      setDirectory(data);
      edit(null);
      setConflict(false);
      setError('');
      setMessage('');
    } catch (error) {
      if (!signal?.aborted)
        setError(
          error instanceof Error ? error.message : 'Could not load people.',
        );
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);
  function leave() {
    if (changes && !window.confirm('Discard unsaved access changes?')) return;
    edit(null);
    select(null);
    setMessage('');
    setError('');
    if (conflict) void load();
  }
  async function save() {
    if (
      !person ||
      !draft ||
      !changes ||
      busy ||
      conflict ||
      !directory?.canEdit ||
      person.owner
    )
      return;
    if (
      draft.superAdmin !== person.superAdmin &&
      !window.confirm(
        draft.superAdmin
          ? `Give ${person.name} superadmin access to all agents, teams and Crew administration?`
          : `Remove superadmin from ${person.name}? Individual grants and registry permissions will still apply.`,
      )
    )
      return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const next = await call<Directory>(
        `${path}/${encodeURIComponent(person.id)}`,
        {
          method: 'PUT',
          body: {
            expectedRevision: person.revision,
            superAdmin: draft.superAdmin,
            agentGrants: draft.agentGrants,
          },
        },
      );
      setDirectory(next);
      edit(null);
      setMessage(`Access saved for ${person.name}.`);
      onSaved();
    } catch (error) {
      const stale = error instanceof ApiError && error.status === 409;
      setConflict(stale);
      setError(
        stale
          ? 'Access changed elsewhere. Your draft is still here. Reload and review the latest access before saving.'
          : error instanceof Error
            ? error.message
            : 'Could not confirm the change. Reload to check current access.',
      );
    } finally {
      setBusy(false);
    }
  }
  const problem = error && (
    <p role="alert" className="text-sm text-destructive">
      {error}
    </p>
  );
  if (!directory)
    return busy ? (
      <p role="status">Loading people…</p>
    ) : (
      <div className="space-y-2">
        {problem}
        <Button onClick={() => void load()}>Retry</Button>
      </div>
    );
  const readOnly = !directory.canEdit && (
    <p className="text-sm text-muted-foreground">
      Read only. Only the signed-in installation owner can change access.
    </p>
  );
  if (!person) {
    const needle = query.trim().toLowerCase();
    const results = directory.people.filter((p) =>
      [p.name, p.id, role(p), ...p.logins].some((value) =>
        value.toLowerCase().includes(needle),
      ),
    );
    return (
      <section className="space-y-3" aria-label="People directory">
        {readOnly}
        <div className="flex min-w-0 items-center gap-2">
          <label className="flex min-w-0 flex-1 items-center gap-2 rounded-md border bg-background px-3">
            <Search
              className="size-4 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <input
              type="search"
              aria-label="Find a person"
              placeholder="Name, login or role"
              value={query}
              onChange={(e) => search(e.target.value)}
              className="min-w-0 flex-1 bg-transparent py-2 text-sm"
            />
          </label>
          <Button disabled={busy} variant="outline" onClick={() => void load()}>
            Refresh
          </Button>
        </div>
        {problem}
        <div className="divide-y rounded-lg border">
          {!results.length && <p className="p-4 text-sm">No people found.</p>}
          {results.map((p) => (
            <button
              type="button"
              key={p.id}
              className="flex w-full min-w-0 items-center gap-2 px-3 py-3 text-left hover:bg-muted sm:gap-4 sm:p-4"
              aria-label={`Review ${p.name} (@${p.id})`}
              disabled={busy}
              onClick={() => {
                select(p.id);
                setMessage('');
                setError('');
              }}
            >
              <div className="min-w-0 flex-1">
                <span className="block truncate font-medium">{p.name}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {p.logins[0] ?? `@${p.id}`}
                </span>
              </div>
              <span className="hidden text-sm text-muted-foreground sm:block">
                {p.superAdmin
                  ? 'All agents'
                  : p.agentGrants.length
                    ? `${p.agentGrants.length} assigned`
                    : 'Personal only'}
              </span>
              <Badge
                tone={p.owner ? 'success' : p.superAdmin ? 'accent' : 'idle'}
              >
                {role(p)}
              </Badge>
              <ChevronRight aria-hidden="true" className="size-4 shrink-0" />
            </button>
          ))}
        </div>
      </section>
    );
  }
  const access = draft ?? person;
  const locked = person.owner || !directory.canEdit;
  const inactive = busy || conflict;
  function change(next: Access) {
    edit(next);
    setMessage('');
    setError('');
  }
  return (
    <section
      aria-label="Person access"
      className="space-y-4 wrap-anywhere text-sm"
    >
      <Button variant="ghost" disabled={busy} onClick={leave}>
        <ArrowLeft aria-hidden="true" />
        All people
      </Button>
      <header className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-xl font-semibold">{person.name}</h3>
          <Badge>{role(person)}</Badge>
        </div>
        <p className="text-muted-foreground">
          @{person.id} · {person.logins.join(' · ')}
        </p>
        <p className="text-xs text-muted-foreground">
          {person.turnsToday !== null &&
            `${person.turnsToday} turns today (UTC) · `}
          {person.lastChatAt
            ? `Last chat ${formatTimestamp(person.lastChatAt)}`
            : 'No recent chat recorded'}
        </p>
      </header>
      {readOnly}
      <div className="space-y-2 rounded-lg border bg-muted/30 p-4">
        <h4 className="font-semibold">Current access</h4>
        <p>
          {source[person.superAdminSource]} ·{' '}
          {person.admin ? 'Crew administration' : 'No Crew administration'} ·{' '}
          {person.canManageAgents
            ? 'Can manage agents'
            : 'Cannot manage agents'}
        </p>
        <p>
          {person.superAdmin
            ? 'Personal chat and all agents and teams.'
            : `Personal chat and ${person.agentGrants.length} individual assignments.`}
        </p>
        {person.owner && <p>Owner access is fixed.</p>}
      </div>
      {!person.owner && (
        <fieldset disabled={locked || inactive} className="min-w-0 space-y-3">
          <label className="flex items-start gap-3">
            <input
              className="mt-0.5 size-4 shrink-0"
              type="checkbox"
              checked={access.superAdmin}
              onChange={(e) =>
                change({
                  superAdmin: e.target.checked,
                  agentGrants: access.agentGrants,
                })
              }
            />
            <span>
              <strong>Superadmin</strong>
              <span className="block text-muted-foreground">
                All agents, teams and Crew administration. Does not grant
                installation ownership.
              </span>
            </span>
          </label>
          <h4 className="font-semibold">Individual assignments</h4>
          {access.superAdmin ? (
            <p className="text-muted-foreground">
              All targets are included. {access.agentGrants.length} saved
              assignments will apply if superadmin is removed.
            </p>
          ) : (
            <>
              <p className="text-muted-foreground">
                Personal chat is included. Assigning a chat target does not
                grant management rights.
              </p>
              <div className="grid gap-2 sm:grid-cols-2">
                {directory.targets.map((t) => {
                  const checked = access.agentGrants.includes(t.key);
                  return (
                    <label
                      key={t.key}
                      className="flex min-w-0 items-center gap-3 rounded-md border px-3 py-2 has-checked:border-primary has-checked:bg-accent/30"
                    >
                      <input
                        type="checkbox"
                        className="size-4 shrink-0"
                        checked={checked}
                        onChange={() =>
                          change({
                            superAdmin: false,
                            agentGrants: checked
                              ? access.agentGrants.filter(
                                  (key) => key !== t.key,
                                )
                              : [...access.agentGrants, t.key],
                          })
                        }
                      />
                      <span>
                        {t.name}
                        <span className="block text-xs text-muted-foreground">
                          {t.coordinator
                            ? `Team · ${t.coordinator}`
                            : `Agent · ${t.key}`}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </>
          )}
        </fieldset>
      )}
      {changes && (
        <div className="space-y-2 rounded-md border p-3">
          <strong>Review changes</strong>
          <p>{changes}</p>
          {person.superAdmin && !access.superAdmin && (
            <p>
              After saving: {person.registryAdmin ? 'Admin' : 'Member'} ·{' '}
              {person.registryAgentManager
                ? 'Can manage agents'
                : 'Cannot manage agents'}{' '}
              · {access.agentGrants.length} assignments
            </p>
          )}
        </div>
      )}
      {problem}
      {message && (
        <p role="status" className="text-status-live">
          {message}
        </p>
      )}
      {!locked && (
        <div className="flex flex-wrap gap-2">
          {conflict ? (
            <Button
              disabled={busy}
              onClick={() => {
                if (
                  window.confirm(
                    'Discard this draft and reload current access?',
                  )
                )
                  void load();
              }}
            >
              Reload latest
            </Button>
          ) : (
            <>
              <Button
                disabled={inactive || !changes}
                onClick={() => void save()}
              >
                {busy ? 'Saving…' : 'Save access'}
              </Button>
              <Button
                variant="outline"
                disabled={inactive || !changes}
                onClick={() => {
                  edit(null);
                  setError('');
                }}
              >
                Discard edits
              </Button>
            </>
          )}
        </div>
      )}
      <details className="rounded-md border p-3">
        <summary className="cursor-pointer font-medium">
          Access history ({person.history.length})
        </summary>
        {!person.history.length && (
          <p className="pt-2 text-muted-foreground">No changes recorded.</p>
        )}
        {person.history.map((entry) => (
          <div className="mt-3 space-y-1 border-t pt-2" key={entry.revision}>
            <p className="text-xs text-muted-foreground">
              {formatTimestamp(new Date(entry.at).toISOString())} · @
              {entry.actor} · Revision {entry.revision}
            </p>
            <p>{diff(entry.before, entry.after, directory)}</p>
          </div>
        ))}
      </details>
    </section>
  );
}
