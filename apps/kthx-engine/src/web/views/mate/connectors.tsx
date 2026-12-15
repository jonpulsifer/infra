import {
  AudioLines,
  Boxes,
  ChevronRight,
  RefreshCw,
  Wrench,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { ELEVENLABS_SIGN_IN } from '../../router.ts';
import { Badge, Dot } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { CopyButton } from '../../ui/copy.tsx';
import { Input } from '../../ui/input.tsx';
import { Logo } from '../../ui/logo.tsx';
import { ConnectionToggle, CustomMcpForm } from './connection-controls.tsx';
import { api, type Connector } from './lib/api.ts';

const identities = {
  elevenlabs: {
    label: 'ElevenLabs',
    description: 'Voices, speech, Flows and agent inspection',
    icon: AudioLines,
    color: 'bg-pink-500/10 text-pink-700 dark:text-pink-300',
  },
  kthx: {
    label: 'kthx',
    description: 'Apps, builds, deployments and Crew management',
    icon: Boxes,
    color: 'bg-brand/10 text-primary',
  },
};

export function Connectors({ result }: { result?: string | undefined }) {
  const [data, setData] =
    useState<Awaited<ReturnType<typeof api.connectors>>>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setBusy(true);
    try {
      setData(await api.connectors());
      setError('');
    } catch {
      setError('Could not read Crew connections.');
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (
      !data?.servers.some(
        (server) =>
          (server.connected || server.access) &&
          !server.disconnected &&
          !server.online,
      )
    )
      return;
    const timer = setTimeout(() => void load(), 5000);
    return () => clearTimeout(timer);
  }, [data, load]);
  const servers = data?.servers ?? [];
  const groups = [
    {
      label: 'Built-in MCP',
      servers: servers.filter((s) => s.name === 'kthx'),
    },
    {
      label: 'External MCP',
      servers: servers.filter((s) => s.name !== 'kthx'),
    },
  ];
  const active = servers.filter((s) => !s.disconnected);
  return (
    <section
      aria-label="MCP connections"
      className="min-w-0 overflow-hidden rounded-2xl border bg-card"
    >
      <div className="group flex items-center gap-3 bg-linear-to-r from-brand/10 via-brand/5 to-transparent p-4">
        <Boxes aria-hidden="true" className="size-6 text-primary" />
        <div className="min-w-0 flex-1">
          <h3 className="font-semibold tracking-tight">MCP connections</h3>
          <p className="text-xs text-muted-foreground" aria-live="polite">
            {data
              ? `${active.filter((s) => s.online).length} of ${active.length} MCP servers online`
              : busy
                ? 'Checking connections…'
                : 'Status unavailable'}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          aria-label="Refresh connections"
          disabled={busy}
          onClick={() => void load()}
        >
          <RefreshCw className={busy ? 'motion-safe:animate-spin' : ''} />
        </Button>
      </div>
      {data?.canAddMcp && <CustomMcpForm reload={load} />}
      {error && (
        <p role="alert" className="p-3 text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="divide-y">
        {groups
          .filter((group) => group.servers.length > 0)
          .map((group) => (
            <section
              key={group.label}
              aria-label={group.label}
              className="divide-y"
            >
              <h4 className="px-4 py-2 text-xs font-medium text-muted-foreground">
                {group.label}
              </h4>
              {group.servers.map((server) => (
                <ConnectorRow
                  key={server.name}
                  manage={!!data?.canManageMcp}
                  server={server}
                  reload={load}
                  failed={server.name === 'elevenlabs' && result === 'failed'}
                />
              ))}
            </section>
          ))}
        {!!data?.endpoints?.length && (
          <details className="group/other px-4 py-3">
            <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
              <ChevronRight
                aria-hidden="true"
                className="size-4 text-primary group-open/other:rotate-90"
              />
              Published app MCP endpoints
            </summary>
            <p className="mt-2 text-xs text-muted-foreground">
              Publishing an endpoint does not connect it to Crew.
            </p>
            {data.endpoints.map(({ title, access, url }) => (
              <div key={title} className="mt-3 flex items-center gap-2 text-xs">
                <div className="min-w-0 flex-1">
                  <b>{title}</b> · {access}
                  <code className="block break-all text-muted-foreground">
                    {url}
                  </code>
                </div>
                <CopyButton value={url} label={title} />
              </div>
            ))}
          </details>
        )}
        {data?.github && (
          <a
            href="#/settings/mate/agents"
            className="flex items-center gap-3 p-4 hover:bg-muted"
          >
            <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-muted">
              <Logo name="github" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">GitHub App</div>
              <p className="text-xs text-muted-foreground">
                Choose repositories and permissions per agent
              </p>
            </div>
            <ChevronRight
              aria-hidden="true"
              className="size-4 text-muted-foreground"
            />
          </a>
        )}
      </div>
    </section>
  );
}

function ConnectorRow({
  server,
  manage,
  reload,
  failed,
}: {
  server: Connector;
  manage: boolean;
  reload: () => Promise<void>;
  failed: boolean;
}) {
  const { name, online, enabled, connected, tools } = server;
  const {
    label,
    description,
    icon: Icon,
    color,
  } = identities[name as keyof typeof identities] ?? {
    label: server.label ?? name,
    description:
      server.access === 'owner'
        ? 'Custom MCP · private owner chats'
        : server.access === 'read-only'
          ? 'Custom MCP · read only'
          : 'MCP server',
    icon: Wrench,
    color: 'bg-muted',
  };
  const [message, setMessage] = useState(
    failed ? 'Authorization failed or expired. Try connecting again.' : '',
  );
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [query, setQuery] = useState('');
  const [disabledOnly, setDisabledOnly] = useState(false);
  const [draft, setDraft] = useState<string[] | null>(null);
  const picks = new Set(draft ?? enabled);
  const selected = tools.filter((tool) => picks.has(tool));
  const search = query.trim().toLowerCase();
  const filterDisabled = !!enabled && disabledOnly;
  const matches = tools.filter(
    (tool) =>
      (!filterDisabled || !picks.has(tool)) &&
      tool.toLowerCase().includes(search),
  );
  const host = name === 'elevenlabs';
  const signInOrigin = server.signInHost && `https://${server.signInHost}`;
  const switchOrigin = signInOrigin && location.origin !== signInOrigin;
  async function run(action: 'login' | 'save' | 'disconnect') {
    setMessage('');
    setBusy(true);
    try {
      if (action === 'login') {
        if (switchOrigin) {
          window.location.assign(`${signInOrigin}/#${ELEVENLABS_SIGN_IN}`);
          return;
        }
        window.location.assign((await api.startElevenLabs()).url);
        return;
      }
      if (action === 'save') await api.enableElevenLabs(selected);
      else if (!(await api.disconnectElevenLabs()).revoked)
        setMessage(
          'Disconnected locally. Revoke Crew in ElevenLabs account settings too.',
        );
      setDraft(null);
      setConfirm(false);
      await reload();
    } catch {
      setMessage('Could not update ElevenLabs. Refresh and try again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="min-w-0 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <span
          className={`grid size-9 shrink-0 place-items-center rounded-xl ${color}`}
        >
          <Icon aria-hidden="true" className="size-5" />
        </span>
        <div className="min-w-0 flex-1 basis-44">
          <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
            {label}
            <Badge
              tone={
                online
                  ? 'success'
                  : connected === false || server.disconnected
                    ? 'idle'
                    : 'warning'
              }
            >
              <Dot />
              {server.disconnected
                ? 'Disconnected'
                : online
                  ? 'Online'
                  : connected === false
                    ? 'Not connected'
                    : 'Offline'}
            </Badge>
          </div>
          <p className="mt-1 break-all text-xs text-muted-foreground">
            {description}
            {server.host && ` · ${server.host}`}
          </p>
        </div>
        {manage && server.access && (
          <ConnectionToggle
            label={label}
            connected={!server.disconnected}
            notice={`Disconnect ${label}? Its tools will stop working until you reconnect. Saved agent grants stay in place.`}
            change={async (next) => {
              await api.setMcpConnected(name, next);
              await reload();
            }}
          />
        )}
        {host &&
          enabled &&
          (!connected ? (
            <Button disabled={busy} onClick={() => void run('login')}>
              {switchOrigin ? 'Continue with a passkey' : 'Connect ElevenLabs'}
            </Button>
          ) : confirm ? (
            <div className="flex flex-wrap gap-1">
              <Button
                variant="destructive"
                size="sm"
                disabled={busy}
                onClick={() => void run('disconnect')}
              >
                Confirm disconnect
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => setConfirm(false)}
              >
                Cancel
              </Button>
            </div>
          ) : (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => setConfirm(true)}
            >
              Disconnect
            </Button>
          ))}
      </div>
      {host && enabled && (
        <p className="mt-2 text-xs text-muted-foreground sm:ml-12">
          Private operator chats only. Generations spend workspace credits.{' '}
          {connected
            ? 'Enable only the tools you need.'
            : switchOrigin
              ? `Sign in on ${server.signInHost} with your passkey, then choose Connect ElevenLabs.`
              : 'No tools are enabled by default.'}
        </p>
      )}
      {message && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {message}
        </p>
      )}
      {!!tools.length && (
        <details className="group/tools mt-2 sm:ml-12">
          <summary className="flex w-fit cursor-pointer list-none items-center gap-1 text-xs font-medium text-primary [&::-webkit-details-marker]:hidden">
            <ChevronRight className="size-3 group-open/tools:rotate-90" />
            {enabled
              ? `${selected.length} of ${tools.length} tools ${draft ? 'selected' : 'enabled'}`
              : `${tools.length} ${tools.length === 1 ? 'tool' : 'tools'}`}
          </summary>
          <div className="mt-2 space-y-2 rounded-xl border bg-background/60 p-2">
            {tools.length > 6 && (
              <Input
                type="search"
                aria-label={`Search ${label} tools`}
                placeholder="Filter tools…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            )}
            {enabled && (
              <label className="flex w-fit cursor-pointer items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  className="accent-primary"
                  checked={disabledOnly}
                  onChange={(e) => setDisabledOnly(e.target.checked)}
                />
                Show disabled tools only ({tools.length - selected.length})
              </label>
            )}
            {enabled && connected && (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={!online || busy || selected.length === tools.length}
                  onClick={() => setDraft(tools)}
                >
                  Select all tools
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={!online || busy || !selected.length}
                  onClick={() => setDraft([])}
                >
                  Clear all
                </Button>
                <span className="text-xs text-muted-foreground">
                  {search || filterDisabled
                    ? `Both actions apply to all ${tools.length} tools, including hidden results.`
                    : 'New tools stay off until you select them.'}
                </span>
              </div>
            )}
            <ul className="max-h-64 space-y-1 overflow-y-auto">
              {!matches.length && (
                <li className="p-2 text-xs text-muted-foreground">
                  {filterDisabled && selected.length === tools.length
                    ? 'No disabled tools.'
                    : 'No matching tools.'}
                </li>
              )}
              {matches.map((tool) => (
                <li key={tool} className="break-all font-mono text-xs">
                  {enabled ? (
                    <label className="flex cursor-pointer items-center gap-2 rounded-lg p-1.5 hover:bg-muted">
                      <input
                        type="checkbox"
                        disabled={!online || busy}
                        className="accent-primary"
                        checked={picks.has(tool)}
                        onChange={(e) =>
                          setDraft(
                            e.target.checked
                              ? [...selected, tool]
                              : selected.filter((t) => t !== tool),
                          )
                        }
                      />
                      {tool}
                    </label>
                  ) : (
                    <span className="block px-2 py-1">{tool}</span>
                  )}
                </li>
              ))}
            </ul>
            {enabled && (
              <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-2">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy || !draft}
                  onClick={() => setDraft(null)}
                >
                  Reset
                </Button>
                <Button
                  size="sm"
                  disabled={busy || !draft || !online}
                  onClick={() => void run('save')}
                >
                  {busy ? 'Saving…' : 'Save tools'}
                </Button>
              </div>
            )}
          </div>
        </details>
      )}
    </div>
  );
}
