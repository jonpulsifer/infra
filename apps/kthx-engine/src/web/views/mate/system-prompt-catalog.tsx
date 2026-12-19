import { useCallback, useEffect, useState } from 'react';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Card, CardContent, CardHeader, CardTitle } from '../../ui/card.tsx';
import { ApiError, api } from './lib/api.ts';
import type { SystemPromptEntry } from './lib/types.ts';

export function SystemPromptCatalog() {
  const [entries, setEntries] = useState<SystemPromptEntry[]>([]);
  const [selected, select] = useState('');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [conflict, setConflict] = useState(false);
  const [preview, setPreview] = useState(false);
  const entry = entries.find(({ key }) => key === selected);
  const groups = [...new Set(entries.map(({ group }) => group))];
  const dirty = Boolean(entry && draft !== (entry.text ?? entry.defaultText));

  const accept = useCallback((rows: SystemPromptEntry[], key?: string) => {
    const current = rows.find((row) => row.key === key) ?? rows[0];
    setEntries(rows);
    select(current?.key ?? '');
    setDraft(current?.text ?? current?.defaultText ?? '');
    setConflict(false);
  }, []);

  const reload = useCallback(
    async (key?: string) => {
      setBusy(true);
      setError('');
      setNotice('');
      try {
        accept(await api.systemPrompts(), key);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setBusy(false);
      }
    },
    [accept],
  );

  useEffect(() => {
    void reload();
  }, [reload]);

  async function save(text: string | null) {
    if (!entry || busy || conflict) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      accept(
        await api.changeSystemPrompt({
          key: entry.key,
          expectedRevision: entry.revision,
          text,
        }),
        entry.key,
      );
      setNotice(
        text === null
          ? 'Inherited default restored.'
          : 'Override saved for subsequent model requests.',
      );
    } catch (cause) {
      setConflict(cause instanceof ApiError && cause.status === 409);
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>System prompts</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Edit Crew’s inherited prompt text. Permissions, mandatory protections,
          and live session facts stay in force. Agent and personal overrides
          still take precedence where applicable.
        </p>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="text-sm text-muted-foreground">
            {notice}
          </p>
        )}
        {busy && !entry && <p role="status">Loading prompts…</p>}
        {entry && (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-sm">
                Prompt
                <select
                  className="rounded-md border bg-background p-2"
                  value={selected}
                  disabled={busy || dirty || conflict}
                  onChange={(event) => {
                    accept(entries, event.target.value);
                    setNotice('');
                    setError('');
                    setPreview(false);
                  }}
                >
                  {groups.map((group) => (
                    <optgroup key={group} label={group}>
                      {entries
                        .filter((row) => row.group === group)
                        .map((row) => (
                          <option key={row.key} value={row.key}>
                            {row.label}
                            {row.text !== null ? ' •' : ''}
                          </option>
                        ))}
                    </optgroup>
                  ))}
                </select>
              </label>
              <Badge>{entry.text === null ? 'Inherited' : 'Override'}</Badge>
              <span className="text-xs text-muted-foreground">
                Revision {entry.revision}
              </span>
            </div>
            <label className="block text-sm">
              {entry.label}
              <textarea
                className="mt-2 block min-h-40 w-full rounded-md border bg-background p-3 font-mono text-sm"
                value={draft}
                maxLength={entry.key === 'realtimeVoice' ? 8_000 : 16_000}
                onChange={(event) => setDraft(event.target.value)}
                readOnly={busy || conflict}
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={busy || conflict || !dirty || !draft.trim()}
                onClick={() => void save(draft)}
              >
                Save override
              </Button>
              <Button
                variant="outline"
                disabled={busy || conflict || entry.text === null || dirty}
                onClick={() => void save(null)}
              >
                Restore inherited default
              </Button>
              <Button
                variant="outline"
                aria-expanded={preview}
                onClick={() => setPreview(!preview)}
              >
                {preview ? 'Hide preview' : 'Preview text'}
              </Button>
              {dirty && !conflict && (
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => setDraft(entry.text ?? entry.defaultText)}
                >
                  Discard draft
                </Button>
              )}
            </div>
            {entry.key === 'realtimeVoice' && (
              <p className="text-sm text-muted-foreground">
                A saved persona in Voice settings takes precedence over this
                inherited persona.
              </p>
            )}
            {preview && (
              <div className="grid gap-3 md:grid-cols-2">
                {[
                  ['Inherited default', entry.defaultText],
                  ['Draft prompt fragment', draft.trim()],
                ].map(([label, text]) => (
                  <div
                    key={label}
                    className="min-w-0 space-y-2 rounded-md border p-3"
                  >
                    <h3 className="text-sm font-medium">{label}</h3>
                    <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words text-sm">
                      {text || 'No text'}
                    </pre>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
        {error && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void reload(selected)}
          >
            {dirty ? 'Reload and discard draft' : 'Reload prompts'}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
