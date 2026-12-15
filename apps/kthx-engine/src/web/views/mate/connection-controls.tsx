import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../ui/button.tsx';
import { Field } from '../../ui/field.tsx';
import { api } from './lib/api.ts';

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

export function CustomMcpForm({ reload }: { reload(): Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  function reset() {
    setOpen(false);
    setLabel('');
    setUrl('');
    setError('');
  }
  async function save() {
    setBusy(true);
    setError('');
    try {
      await api.addMcp({ label: label.trim(), url: url.trim() });
      reset();
      await reload();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : 'Could not add this MCP server.',
      );
    } finally {
      setBusy(false);
    }
  }
  return open ? (
    <form
      className="space-y-3 border-t bg-muted/30 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-[1fr_2fr]">
        <Field
          name="custom-mcp-label"
          label="Name"
          required
          maxLength={60}
          value={label}
          placeholder="Tide tables"
          onChange={(e) => setLabel(e.target.value)}
        />
        <Field
          name="custom-mcp-url"
          label="MCP endpoint"
          required
          type="url"
          maxLength={1024}
          value={url}
          placeholder="https://example.com/mcp"
          autoComplete="off"
          onChange={(e) => setUrl(e.target.value)}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        Public HTTPS · Streamable HTTP. No credentials, query strings or
        redirects. Connecting discovers tools. Grant individual tools in Agents
        for private owner chats.
      </p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex items-center gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={busy || !label.trim() || !url.trim()}
        >
          {busy ? 'Connecting…' : 'Connect'}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={reset}
        >
          Cancel
        </Button>
      </div>
    </form>
  ) : (
    <div className="border-t p-3">
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => setOpen(true)}
      >
        <Plus className="size-4" />
        Add custom MCP
      </Button>
    </div>
  );
}
