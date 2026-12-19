import { useEffect, useState } from 'react';
import { consolePath } from '../../impersonation.ts';
import { Button } from '../../ui/button.tsx';
import { Card, CardContent, CardHeader, CardTitle } from '../../ui/card.tsx';

type Scope = 'user' | 'agent' | 'workflow';
type Note = {
  text: string;
  revision: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
  paused: boolean;
  lastIncludedAt: string | null;
  maxLength: number;
  contextLimit?: number;
};
const audience: Record<Scope, string> = {
  user: 'Only you can open this note. When active, it goes into personal chat turns that identify you as the speaker. Replies in shared threads may reflect these facts.',
  agent: 'This note can inform replies to anyone who uses this agent.',
  workflow:
    'Authorized workflow steps can read this note by workflow definition name. They cannot read your private memory.',
};
class StaleMemory extends Error {}

async function requestMemory(
  path: string,
  signal: AbortSignal,
  update?:
    | { text: string; expectedRevision: string | null }
    | { paused: boolean; expectedRevision: string | null },
): Promise<Note> {
  const response = await fetch(consolePath(path), {
    signal,
    cache: 'no-store',
    credentials: 'same-origin',
    ...(update === undefined
      ? {}
      : {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(update),
        }),
  });
  if (response.status === 409) throw new StaleMemory();
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'Memory is unavailable.');
  if (
    typeof data.text !== 'string' ||
    !(typeof data.revision === 'string' || data.revision === null) ||
    !Number.isInteger(data.maxLength)
  )
    throw new Error('Memory inspection unavailable.');
  return data;
}

export function ScopedMemory({
  superAdmin,
  canManageTeams = false,
  canManageShared = false,
  profiles = [],
}: {
  canManageTeams?: boolean;
  canManageShared?: boolean;
  superAdmin: boolean;
  profiles?: readonly string[];
}) {
  const [dirty, setDirty] = useState(false);
  function leave() {
    if (dirty && !window.confirm('Discard the unsaved memory draft?'))
      return false;
    setDirty(false);
    return true;
  }
  const [scope, setScope] = useState<Scope>('user');
  const [id, setId] = useState('');
  const [selected, setSelected] = useState('');
  const path =
    scope === 'user'
      ? '/api/mate/memory?inspect=1'
      : selected &&
        `/api/mate/memory?inspect=1&scope=${scope}&id=${encodeURIComponent(selected)}`;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Memory</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Save facts, not secrets or instructions. Source and inclusion apply to
          the whole note, not individual facts.
        </p>
        <p className="rounded-md border p-3 text-sm">{audience[scope]}</p>
        {superAdmin && (
          <div className="flex flex-wrap items-end gap-2">
            <label className="grid gap-1">
              Memory scope
              <select
                value={scope}
                onChange={(event) => {
                  if (!leave()) return;
                  setScope(event.target.value as Scope);
                  setSelected('');
                  setId('');
                }}
              >
                <option value="user">My private memory</option>
                <option value="agent">Agent memory</option>
                <option value="workflow">Workflow memory</option>
              </select>
            </label>
            {scope !== 'user' && (
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (id.trim() === selected || !leave()) return;
                  setSelected(id.trim());
                }}
              >
                <label className="grid gap-1">
                  {scope === 'agent' ? 'Agent ID' : 'Workflow definition name'}
                  <input
                    className="rounded border bg-transparent px-2 py-1"
                    value={id}
                    list={scope === 'agent' ? 'memory-agent-ids' : undefined}
                    maxLength={80}
                    onChange={(event) => setId(event.target.value)}
                  />
                </label>
                {scope === 'agent' && (
                  <datalist id="memory-agent-ids">
                    {profiles.map((profile) => (
                      <option key={profile} value={profile} />
                    ))}
                  </datalist>
                )}
                <Button type="submit" disabled={!id.trim()}>
                  Open memory
                </Button>
              </form>
            )}
          </div>
        )}
        {path && (scope === 'user' || superAdmin) && (
          <MemoryEditor
            key={path}
            onDirty={setDirty}
            personal={scope === 'user'}
            path={path}
            label={
              scope === 'user' ? 'My private memory' : `${scope}: ${selected}`
            }
          />
        )}
        <details className="text-sm text-muted-foreground">
          <summary className="cursor-pointer">Other sources of context</summary>
          <div className="mt-2 grid gap-2">
            <p>
              Agent notes follow the agent. Workflow notes go to authorized
              steps. Neither draws from your personal note.
            </p>
            <p>
              Teams have their own shared notes and approval process.{' '}
              {canManageTeams && (
                <a className="underline" href="#/agents?section=teams">
                  Manage teams
                </a>
              )}
            </p>
            <p>
              Global shared memory applies to eligible built-in agents, not
              personal chats or teams.{' '}
              {canManageShared && (
                <a className="underline" href="#/settings/controls">
                  Shared memory controls
                </a>
              )}
            </p>
          </div>
        </details>
      </CardContent>
    </Card>
  );
}

function MemoryEditor({
  personal,
  path,
  label,
  onDirty,
}: {
  personal: boolean;
  path: string;
  label: string;
  onDirty: (value: boolean) => void;
}) {
  const [saved, setSaved] = useState<Note | null>(null);
  const [text, setText] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [controller] = useState(() => ({ current: new AbortController() }));
  const dirty = saved !== null && text.trim() !== saved.text;
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  const [review, setReview] = useState(false);
  useEffect(() => {
    const active = new AbortController();
    controller.current = active;
    void requestMemory(path, active.signal).then(
      (note) => {
        if (active.signal.aborted) return;
        setSaved(note);
        setText(note.text);
      },
      () => {
        if (!active.signal.aborted) setMessage('Could not load memory.');
      },
    );
    return () => active.abort();
  }, [path, controller]);

  async function save(next: string, paused?: boolean) {
    if (
      !saved ||
      busy ||
      conflict ||
      (paused === undefined && next === saved.text)
    )
      return;
    if (
      !next &&
      !window.confirm(
        'Forget ' +
          label +
          '? This deletes the stored note, not earlier replies or transcripts.',
      )
    )
      return;
    const { signal } = controller.current;
    setBusy(true);
    setMessage('');
    try {
      const note = await requestMemory(path, signal, {
        ...(paused === undefined ? { text: next } : { paused }),
        expectedRevision: saved.revision,
      });
      if (signal.aborted) return;
      setSaved(note);
      setText(note.text);
      setReview(false);
      setMessage(
        paused !== undefined
          ? note.paused
            ? 'Note paused.'
            : 'Note resumed.'
          : note.text
            ? 'Memory saved.'
            : 'Memory cleared.',
      );
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof StaleMemory) {
        setConflict(true);
        setMessage('Memory changed elsewhere. Your draft has not been saved.');
      } else setMessage('Could not save memory.');
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  async function compare() {
    const { signal } = controller.current;
    setBusy(true);
    try {
      const latest = await requestMemory(path, signal);
      if (signal.aborted) return;
      setSaved(latest);
      setConflict(false);
      setReview(true);
      setMessage(
        'Latest saved note loaded. Review it against your draft before saving.',
      );
    } catch {
      if (!signal.aborted)
        setMessage('Could not load the latest note. Your draft is unchanged.');
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <form
      className="grid min-w-0 gap-3 [overflow-wrap:anywhere]"
      onSubmit={(event) => {
        event.preventDefault();
        void save(text.trim());
      }}
    >
      {saved && (
        <div className="space-y-1 text-xs text-muted-foreground">
          <p>
            {!saved.text ? (
              'No stored note.'
            ) : saved.updatedAt ? (
              <span>
                Original source unknown · Last edit ·{' '}
                <time dateTime={saved.updatedAt}>
                  {new Date(saved.updatedAt).toLocaleString()}
                </time>
                {saved.updatedBy
                  ? ` · by ${saved.updatedBy}`
                  : ' · editor unknown'}
              </span>
            ) : (
              'Last edit unknown · origin unknown.'
            )}
          </p>
          {saved.text && (
            <>
              <p>
                Last recorded inclusion in request context ·{' '}
                {saved.lastIncludedAt ? (
                  <time dateTime={saved.lastIncludedAt}>
                    {new Date(saved.lastIncludedAt).toLocaleString()}
                  </time>
                ) : (
                  'Unknown'
                )}
                . This does not show whether it influenced an answer.
              </p>
              {personal && (
                <p className="font-medium text-foreground">
                  {saved.paused ? 'Paused · edits stay paused' : 'Active'}
                </p>
              )}
            </>
          )}
          {saved.contextLimit !== undefined && (
            <p>
              Workflow steps use only the first{' '}
              {saved.contextLimit.toLocaleString('en-US')} characters.
            </p>
          )}
        </div>
      )}
      <label className="grid gap-1">
        {label}
        <textarea
          className="rounded border bg-transparent p-2"
          autoComplete="off"
          rows={8}
          maxLength={saved?.maxLength}
          value={text}
          disabled={!saved || busy}
          onChange={(event) => {
            setText(event.target.value);
            if (!conflict) setMessage('');
          }}
        />
      </label>
      {saved && (
        <p className="text-xs text-muted-foreground">
          {text.length} / {saved.maxLength} characters
          {dirty ? ' · Unsaved changes' : ''}
        </p>
      )}
      {dirty && saved && (
        <details open={review}>
          <summary className="cursor-pointer text-sm">
            Compare with saved note
          </summary>
          <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded border p-2 text-xs">
            {saved.text || 'No stored note.'}
          </pre>
        </details>
      )}
      <div className="flex flex-wrap gap-2">
        {conflict ? (
          <Button type="button" disabled={busy} onClick={() => void compare()}>
            Load latest and keep draft
          </Button>
        ) : (
          <Button type="submit" disabled={!dirty || busy}>
            {text.trim() ? 'Save memory' : 'Clear memory'}
          </Button>
        )}
        {saved && dirty && !conflict && (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => {
              setText(saved.text);
              setMessage('');
            }}
          >
            Discard draft
          </Button>
        )}
        {personal &&
          saved?.text &&
          typeof saved.paused === 'boolean' &&
          !dirty &&
          !conflict && (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => void save(saved.text, !saved.paused)}
            >
              {saved.paused ? 'Resume note' : 'Pause note'}
            </Button>
          )}
        {saved?.text && !dirty && !conflict && (
          <Button
            type="button"
            variant="destructive"
            disabled={busy}
            onClick={() => void save('')}
          >
            Forget note
          </Button>
        )}
      </div>
      {personal && (
        <p className="text-xs text-muted-foreground">
          Pause keeps the note but skips it on new turns. Forget deletes it.
          Neither changes turns in progress, prior transcripts or separate
          recall from chat history.
        </p>
      )}
      <p role="status" className="text-sm text-muted-foreground">
        {message || (!saved ? 'Loading memory…' : '')}
      </p>
    </form>
  );
}
