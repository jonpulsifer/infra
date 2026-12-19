import { type ReactNode, useEffect, useEffectEvent, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import { Button } from '../../ui/button.tsx';
import { api } from './lib/api.ts';

export function IdentityEditor({
  templateLayout,
  onSaved,
}: {
  templateLayout?: (
    content: ReactNode,
    busy: boolean,
    dirty: boolean,
  ) => ReactNode;
  onSaved?: (name: string) => void;
}) {
  const template = !!templateLayout;
  const [value, setValue] = useState<{ name: string; soul: string } | null>(
    null,
  );
  const [original, setOriginal] = useState<typeof value>(null);
  const limit = template ? 8000 : 12000;
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(false);
  const [message, setMessage] = useState('');
  async function load(save = false) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      const next = await api.chatIdentity(
        template,
        save && value ? value : undefined,
      );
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
    } catch {
      setMessage('Could not ' + (save ? 'save' : 'load') + '. Try again.');
    } finally {
      setBusy(false);
    }
  }
  const start = useEffectEvent(() => void load());
  useEffect(() => {
    if (template) start();
  }, [template]);
  const content = (
    <>
      <p className="my-3 text-sm text-muted-foreground">
        {template
          ? 'Each person gets a private copy on first use. Changes here never overwrite existing agents.'
          : 'Write your personality and response preferences in SOUL.md for personal chat and private calls. These instructions don’t apply to named agents. Memory stays separate.'}{' '}
        Permissions always come from the signed-in account.
      </p>
      {value ? (
        <fieldset disabled={busy} className="grid gap-3">
          <label className="grid gap-1 text-sm">
            {template ? 'Starting name' : 'Name your agent'}
            <input
              className="rounded border border-border bg-background p-2"
              maxLength={64}
              value={value.name}
              onChange={(e) => {
                setMessage('');
                setValue({ ...value, name: e.target.value });
              }}
            />
          </label>
          <div className="flex items-center justify-between">
            <span className="font-mono text-sm">SOUL.md</span>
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
              aria-label="SOUL.md"
              className="min-h-48 rounded border border-border bg-background p-3 font-mono text-sm"
              value={value.soul}
              maxLength={limit}
              onChange={(e) => {
                setMessage('');
                setValue({ ...value, soul: e.target.value });
              }}
            />
          )}
          <div className="flex items-center justify-between">
            <span className="text-xs text-muted-foreground">
              {value.soul.length} / {limit}
            </span>
            <Button
              type="button"
              disabled={!value.name.trim() || !value.soul.trim()}
              onClick={() => void load(true)}
            >
              {template ? 'Save template' : 'Save personal agent'}
            </Button>
          </div>
        </fieldset>
      ) : !busy && message ? (
        <Button type="button" onClick={() => void load()}>
          Retry
        </Button>
      ) : null}
      <p role="status" className="text-sm">
        {busy ? 'Working…' : message}
      </p>
    </>
  );
  if (templateLayout)
    return templateLayout(
      content,
      busy,
      value?.name !== original?.name || value?.soul !== original?.soul,
    );
  return (
    <details
      className="mb-4 rounded-lg border border-border bg-card p-4"
      onToggle={(event) => {
        if (event.currentTarget.open && !value) void load();
      }}
    >
      <summary className="cursor-pointer font-medium">
        My personal agent
      </summary>
      {content}
    </details>
  );
}
