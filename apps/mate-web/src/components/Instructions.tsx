import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api.ts';

const LIMIT = 2_000;

export function Instructions({ onClose }: { onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [load, retry] = useState(0);
  const [status, setStatus] = useState('');

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  useEffect(() => {
    let active = true;
    setError('');
    void api.instructions().then(
      ({ text }) => {
        if (!active) return;
        setSaved(text);
        setDraft(text);
      },
      (error: Error) => {
        if (active) setError(error.message);
      },
    );
    return () => {
      active = false;
    };
  }, [load]);

  async function save() {
    setSaving(true);
    setStatus('');
    setError('');
    try {
      const { text } = await api.saveInstructions(draft);
      setSaved(text);
      setDraft(text);
      setStatus(text ? 'Instructions saved.' : 'Instructions cleared.');
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="instructions"
      aria-labelledby="instructions-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!saving) onClose();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className="instructions-header">
          <h2 id="instructions-title">Mate instructions</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Close instructions"
            disabled={saving}
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <p>
          Choose how Mate responds to you across web, linked Discord and Slack
          accounts, and private voice calls.
        </p>
        <label htmlFor="instructions-text">Your preferences</label>
        <textarea
          id="instructions-text"
          value={draft}
          maxLength={LIMIT}
          disabled={saved === null || saving}
          rows={6}
          placeholder="Lead with the outcome. Use Atlantic time. Keep spoken updates short."
          onChange={(event) => {
            setDraft(event.target.value);
            setStatus('');
          }}
        />
        <div className="instructions-meta">
          <span role="status">
            {status || (saved === null && !error ? 'Loading…' : '')}
          </span>
          <span>
            {draft.length.toLocaleString()} / {LIMIT.toLocaleString()}
          </span>
        </div>
        {error && (
          <p className="instructions-error" role="alert">
            {error}
          </p>
        )}
        <div className="instructions-actions">
          {saved === null && error && (
            <button
              type="button"
              className="new-chat"
              onClick={() => retry(load + 1)}
            >
              Retry
            </button>
          )}
          <button
            type="submit"
            className="new-chat"
            disabled={saving || saved === null || draft.trim() === saved}
          >
            {saving ? 'Saving…' : 'Save instructions'}
          </button>
        </div>
        <details>
          <summary>Update from chat or voice</summary>
          <p>
            Send <code>instructions set</code> followed by your preferences in a
            Mate thread on Discord or Slack. On a private call, say “Mate,
            instructions set” followed by your preferences. Use{' '}
            <code>instructions clear</code> to remove them.
          </p>
        </details>
      </form>
    </dialog>
  );
}
