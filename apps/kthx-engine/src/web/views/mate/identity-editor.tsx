import { type ReactNode, useEffect, useEffectEvent, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import { Button } from '../../ui/button.tsx';
import { ApiError, api, type ChatIdentity } from './lib/api.ts';

export function IdentityEditor({
  templateLayout,
  onSaved,
  onDirtyChange,
}: {
  templateLayout?: (
    content: ReactNode,
    busy: boolean,
    dirty: boolean,
  ) => ReactNode;
  onDirtyChange?: (dirty: boolean) => void;
  onSaved?: (name: string) => void;
}) {
  const template = !!templateLayout;
  const [value, setValue] = useState<ChatIdentity | null>(null);
  const [original, setOriginal] = useState<typeof value>(null);
  const limit = template ? 8000 : 12000;
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(false);
  const [message, setMessage] = useState('');
  const [conflict, setConflict] = useState(false);
  const dirty =
    value?.name !== original?.name || value?.soul !== original?.soul;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  async function load(save = false) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      const next = await api.chatIdentity(
        template,
        save && value ? value : undefined,
      );
      if (!next.revision) {
        setMessage(
          'The server cannot confirm this version. Reload when the update is complete.',
        );
        return;
      }
      setConflict(false);
      setValue(next);
      setOriginal(next);
      if (save) {
        onSaved?.(next.name);
        setMessage(
          template
            ? 'Saved for future personal agents.'
            : 'Saved for your next turn.',
        );
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setConflict(true);
        setMessage(
          'Changed elsewhere. Your draft is still here. Copy any edits you want to keep before reloading.',
        );
      } else setMessage(`Could not ${save ? 'save' : 'load'}. Try again.`);
    } finally {
      setBusy(false);
    }
  }
  const start = useEffectEvent(() => void load());
  useEffect(() => {
    start();
  }, []);
  const content = (
    <>
      <p className="my-3 text-sm text-muted-foreground">
        {template
          ? 'Each person gets a private copy on first use. Changes here never overwrite existing agents.'
          : 'Tell your assistant how to respond in personal chat and private calls. Named agents have their own instructions.'}{' '}
        Permissions always come from the signed-in account.
      </p>
      {value ? (
        <fieldset disabled={busy} className="grid min-w-0 gap-3">
          <label className="grid gap-1 text-sm">
            {template ? 'Starting name' : 'Assistant name'}
            <input
              className="min-w-0 rounded border border-border bg-background p-2"
              maxLength={64}
              value={value.name}
              onChange={(e) => {
                setMessage('');
                setValue({ ...value, name: e.target.value });
              }}
            />
          </label>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm">
              Personality & instructions{' '}
              <span className="text-xs text-muted-foreground">(SOUL.md)</span>
            </span>
            <Button
              type="button"
              variant="outline"
              onClick={() => setPreview(!preview)}
            >
              {preview ? 'Edit Markdown' : 'Preview'}
            </Button>
          </div>
          {preview ? (
            <div className="prose max-w-none break-words">
              <ReactMarkdown skipHtml disallowedElements={['img']}>
                {value.soul}
              </ReactMarkdown>
            </div>
          ) : (
            <textarea
              aria-label={template ? 'SOUL.md' : 'Personality and instructions'}
              className="min-w-0 min-h-56 rounded border border-border bg-background p-3 font-mono text-sm"
              value={value.soul}
              maxLength={limit}
              onChange={(e) => {
                setMessage('');
                setValue({ ...value, soul: e.target.value });
              }}
            />
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">
              {value.soul.length} / {limit}
            </span>
            <div className="flex flex-wrap gap-2">
              {conflict ? (
                <Button
                  variant="outline"
                  type="button"
                  onClick={() => {
                    if (
                      window.confirm(
                        'Discard this draft and reload the latest version?',
                      )
                    )
                      void load();
                  }}
                >
                  Reload latest
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={!dirty}
                  onClick={() => {
                    setValue(original);
                    setMessage('');
                    setPreview(false);
                  }}
                >
                  Discard edits
                </Button>
              )}
              <Button
                type="button"
                disabled={
                  conflict ||
                  !dirty ||
                  !value.revision ||
                  !value.name.trim() ||
                  !value.soul.trim() ||
                  value.soul.trim().length > limit
                }
                onClick={() => void load(true)}
              >
                {template ? 'Save template' : 'Save assistant'}
              </Button>
            </div>
          </div>
        </fieldset>
      ) : !busy && message ? (
        <Button type="button" onClick={() => void load()}>
          Retry
        </Button>
      ) : null}
      <p role="status" className="text-sm">
        {busy ? 'Working…' : message || (dirty ? 'Unsaved changes' : '')}
      </p>
    </>
  );
  if (templateLayout) return templateLayout(content, busy, dirty);
  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <h3 className="font-semibold">Name & personality</h3>
      {content}
    </section>
  );
}
