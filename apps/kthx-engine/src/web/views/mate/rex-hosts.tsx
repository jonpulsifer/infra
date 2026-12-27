import { useState } from 'react';
import { Button } from '../../ui/button.tsx';
import { Input } from '../../ui/input.tsx';
import { useSettingsDraft } from '../settings/drafts.tsx';
import { api } from './lib/api.ts';
import type { Me, RexHost } from './lib/types.ts';

function Probe({ host }: { host: string }) {
  const [status, set] = useState('Not tested');
  return (
    <div className="flex items-center gap-3">
      <span
        role="status"
        className={
          status === 'Online' ? 'text-status-live' : 'text-muted-foreground'
        }
      >
        {status}
      </span>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={status === 'Testing…'}
        onClick={async () => {
          set('Testing…');
          try {
            set((await api.testRexHost(host)).online ? 'Online' : 'Offline');
          } catch {
            set('Test failed');
          }
        }}
      >
        Test connection
      </Button>
    </div>
  );
}
export function RexHostsTab({
  registry: { approved, rows },
  onSave,
}: {
  registry: NonNullable<Me['rexRegistry']>;
  onSave: (rows: RexHost[]) => void;
}) {
  const [draft, edit] = useState<RexHost | null>(null);
  const [original, select] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useSettingsDraft('workers', draft !== null);
  const available = approved.filter((h) => !rows.some((r) => r.host === h));
  function start(row?: RexHost) {
    select(row?.host ?? '');
    edit(
      row ?? {
        name: '',
        host: available[0] ?? '',
        platform: 'Linux',
        enabled: true,
        isDefault: !rows.some((r) => r.enabled),
      },
    );
    setError('');
  }
  async function save(next: RexHost[]) {
    if (next.some((r) => r.enabled) && !next.some((r) => r.isDefault)) {
      setError(
        'Choose another default before removing or disabling this host.',
      );
      return;
    }
    if (new Set(next.map((r) => r.name.toLowerCase())).size !== next.length) {
      setError('Choose a unique name.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api.saveRexHosts(next);
      onSave(next);
      edit(null);
    } catch {
      setError(
        'Could not save Rex hosts. Check the destinations and try again.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset disabled={busy} className="space-y-4 text-sm">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-semibold">Rex Hosts</h3>
        <Button
          size="sm"
          disabled={!available.length || !!draft}
          onClick={() => start()}
        >
          Add host
        </Button>
      </div>
      <p className="text-muted-foreground">
        Only destinations approved in Git are available. Test the server
        connection without opening a shell.
      </p>
      {rows.map((row) => (
        <div
          key={row.host}
          className="flex flex-wrap items-center gap-3 rounded-xl border p-4"
        >
          <div className="mr-auto">
            <strong>{row.name}</strong> · {row.platform}{' '}
            {row.isDefault ? '· Default' : !row.enabled ? '· Disabled' : ''}
            <div className="text-muted-foreground">{row.host}</div>
          </div>
          <Probe host={row.host} />
          <Button
            size="sm"
            variant="outline"
            disabled={!!draft}
            onClick={() => start(row)}
          >
            Edit
          </Button>
        </div>
      ))}
      {draft && (
        <form
          className="grid gap-4 rounded-xl border p-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save([
              ...rows
                .filter((r) => r.host !== original)
                .map((r) => (draft.isDefault ? { ...r, isDefault: false } : r)),
              draft,
            ]);
          }}
        >
          <label htmlFor="rex-name">
            Name for /rex @name
            <Input
              id="rex-name"
              required
              pattern="[A-Za-z0-9][A-Za-z0-9_\-]*"
              maxLength={63}
              value={draft.name}
              onChange={(e) => edit({ ...draft, name: e.target.value })}
            />
          </label>
          <label>
            Hostname{' '}
            <select
              className="rounded border bg-background p-2"
              value={draft.host}
              onChange={(e) => edit({ ...draft, host: e.target.value })}
            >
              {[original, ...available].filter(Boolean).map((h) => (
                <option key={h}>{h}</option>
              ))}
            </select>
          </label>
          <label>
            Platform{' '}
            <select
              className="rounded border bg-background p-2"
              value={draft.platform}
              onChange={(e) =>
                edit({
                  ...draft,
                  platform: e.target.value as RexHost['platform'],
                })
              }
            >
              {['Linux', 'Windows', 'macOS'].map((p) => (
                <option key={p}>{p}</option>
              ))}
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={draft.enabled}
              onChange={(e) =>
                edit({
                  ...draft,
                  enabled: e.target.checked,
                  isDefault: e.target.checked && draft.isDefault,
                })
              }
            />{' '}
            Enabled
          </label>
          <label>
            <input
              type="checkbox"
              disabled={!draft.enabled}
              checked={draft.isDefault}
              onChange={(e) => edit({ ...draft, isDefault: e.target.checked })}
            />{' '}
            Default host
          </label>
          <Probe key={draft.host} host={draft.host} />
          <div className="flex gap-2">
            <Button type="submit">Save</Button>
            <Button
              variant="outline"
              type="button"
              onClick={() => {
                edit(null);
                setError('');
              }}
            >
              Cancel
            </Button>
            {original && (
              <Button
                variant="ghost"
                type="button"
                onClick={() => {
                  if (confirm('Remove this host from Mate?'))
                    void save(rows.filter((r) => r.host !== original));
                }}
              >
                Remove
              </Button>
            )}
          </div>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
