import { useState } from 'react';
import { Button } from '../../ui/button.tsx';

export function ConnectionToggle({
  label,
  connected,
  notice,
  change,
}: {
  label: string;
  connected: boolean;
  notice: string;
  change(next: boolean): Promise<void>;
}) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save() {
    setBusy(true);
    setError('');
    try {
      await change(!connected);
      setConfirm(false);
    } catch {
      setError('Could not update the connection. Refresh and retry.');
    } finally {
      setBusy(false);
    }
  }
  const action = connected ? 'Disconnect' : 'Reconnect';
  return (
    <div className="flex max-w-full flex-wrap items-center gap-2">
      {confirm && connected ? (
        <>
          <p className="w-full text-xs text-muted-foreground">{notice}</p>
          <Button
            type="button"
            size="sm"
            disabled={busy}
            variant="destructive"
            onClick={() => void save()}
          >
            Confirm disconnect
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={busy}
            variant="ghost"
            onClick={() => setConfirm(false)}
          >
            Cancel
          </Button>
        </>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`${action} ${label}`}
          disabled={busy}
          onClick={() => (connected ? setConfirm(true) : void save())}
        >
          {busy ? 'Updating…' : action}
        </Button>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
