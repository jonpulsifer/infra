import { useEffect, useState } from 'react';
import { consolePath } from '../../impersonation.ts';
import { Button } from '../../ui/button.tsx';
import { Card, CardContent, CardHeader, CardTitle } from '../../ui/card.tsx';

type Scope = 'user' | 'agent' | 'workflow';
const LIMIT = 16_000;

async function requestMemory(path: string, signal: AbortSignal, text?: string) {
  const response = await fetch(consolePath(path), {
    signal,
    cache: 'no-store',
    credentials: 'same-origin',
    ...(text === undefined
      ? {}
      : {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text }),
        }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'Memory is unavailable.');
  return data.text as string;
}

export function ScopedMemory({ superAdmin }: { superAdmin: boolean }) {
  const [scope, setScope] = useState<Scope>('user');
  const [id, setId] = useState('');
  const [selected, setSelected] = useState('');
  const path =
    scope === 'user'
      ? '/api/mate/memory'
      : selected &&
        `/api/mate/memory?scope=${scope}&id=${encodeURIComponent(selected)}`;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Memory</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Save facts or context, not personal response instructions. Private
          memory belongs only to you. Nothing is promoted between scopes or to
          global dream memory.
        </p>
        {superAdmin && (
          <div className="flex flex-wrap items-end gap-2">
            <label className="grid gap-1">
              Memory scope
              <select
                value={scope}
                onChange={(event) => {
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
                className="flex items-end gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  setSelected(id.trim());
                }}
              >
                <label className="grid gap-1">
                  {scope === 'agent' ? 'Agent ID' : 'Workflow definition name'}
                  <input
                    className="rounded border bg-transparent px-2 py-1"
                    value={id}
                    maxLength={80}
                    onChange={(event) => setId(event.target.value)}
                  />
                </label>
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
            path={path}
            label={
              scope === 'user' ? 'My private memory' : `${scope}: ${selected}`
            }
          />
        )}
      </CardContent>
    </Card>
  );
}

function MemoryEditor({ path, label }: { path: string; label: string }) {
  const [saved, setSaved] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [controller] = useState(() => ({ current: new AbortController() }));
  useEffect(() => {
    const active = new AbortController();
    controller.current = active;
    void requestMemory(path, active.signal).then(
      (value) => {
        if (active.signal.aborted) return;
        setSaved(value);
        setText(value);
      },
      () => {
        if (!active.signal.aborted) setMessage('Could not load memory.');
      },
    );
    return () => active.abort();
  }, [path, controller]);

  async function save() {
    const { signal } = controller.current;
    setBusy(true);
    setMessage('');
    try {
      const value = await requestMemory(path, signal, text);
      if (signal.aborted) return;
      setSaved(value);
      setText(value);
      setMessage(value ? 'Memory saved.' : 'Memory cleared.');
    } catch {
      if (!signal.aborted) setMessage('Could not save memory.');
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <form
      className="grid gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <label className="grid gap-1">
        {label}
        <textarea
          className="rounded border bg-transparent p-2"
          autoComplete="off"
          rows={8}
          maxLength={LIMIT}
          value={text}
          disabled={saved === null || busy}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <div>
        <Button
          type="submit"
          disabled={saved === null || text.trim() === saved || busy}
        >
          {text.trim() ? 'Save memory' : 'Clear memory'}
        </Button>
      </div>
      <p role="status" className="text-sm text-muted-foreground">
        {message || (saved === null ? 'Loading memory…' : '')}
      </p>
    </form>
  );
}
