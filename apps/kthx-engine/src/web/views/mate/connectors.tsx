import {
  AudioLines,
  Boxes,
  ChevronRight,
  CloudSun,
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
import { AgentMark } from './crew-studio.tsx';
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
    description: 'Apps, builds and deployments',
    icon: Boxes,
    color: 'bg-brand/10 text-primary',
  },
  weather: {
    label: 'Weather',
    description: 'Forecasts, stations and alerts',
    icon: CloudSun,
    color: 'bg-sky-500/10 text-sky-700 dark:text-sky-300',
  },
  crew: {
    label: 'Crew',
    description: 'Agents and schedules',
    icon: Wrench,
    color: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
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
    if (!data?.servers.some((server) => server.connected && !server.online))
      return;
    const timer = setTimeout(() => void load(), 5000);
    return () => clearTimeout(timer);
  }, [data, load]);
  const servers = data?.servers ?? [];
  return (
    <section
      aria-label="Crew connectors"
      className="min-w-0 overflow-hidden rounded-2xl border bg-card"
    >
      <div className="group flex items-center gap-3 bg-linear-to-r from-brand/10 via-brand/5 to-transparent p-4">
        <AgentMark
          name="Crew"
          live={busy}
          className="size-11 bg-card text-primary shadow-sm"
        />
        <div className="min-w-0 flex-1">
          <h3 className="font-semibold tracking-tight">Crew connectors</h3>
          <p className="text-xs text-muted-foreground" aria-live="polite">
            {data
              ? `${servers.filter((s) => s.online).length} of ${servers.length} MCP servers online`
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
      {error && (
        <p role="alert" className="p-3 text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="divide-y">
        {servers.map((server) => (
          <ConnectorRow
            key={server.name}
            server={server}
            reload={load}
            failed={server.name === 'elevenlabs' && result === 'failed'}
          />
        ))}
        {!!data?.endpoints?.length && (
          <details className="group/other px-4 py-3">
            <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
              <ChevronRight
                aria-hidden="true"
                className="size-4 text-primary group-open/other:rotate-90"
              />
              Other MCP endpoints
            </summary>
            <p className="mt-2 text-xs text-muted-foreground">
              For external clients. Crew does not call these servers.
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
  reload,
  failed,
}: {
  server: Connector;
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
    label: name,
    description: 'MCP server',
    icon: Wrench,
    color: 'bg-muted',
  };
  const [message, setMessage] = useState(
    failed ? 'Authorization failed or expired. Try connecting again.' : '',
  );
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<string[] | null>(null);
  const selected = (draft ?? enabled ?? []).filter((tool) =>
    tools.includes(tool),
  );
  const matches = tools.filter((tool) =>
    tool.toLowerCase().includes(query.trim().toLowerCase()),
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
                online ? 'success' : connected === false ? 'idle' : 'warning'
              }
            >
              <Dot />
              {online
                ? name === 'crew'
                  ? 'Built in'
                  : 'Online'
                : connected === false
                  ? 'Not connected'
                  : 'Offline'}
            </Badge>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">{description}</p>
        </div>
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
              ? `${selected.length} of ${tools.length} tools enabled`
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
            <ul className="max-h-64 space-y-1 overflow-y-auto">
              {!matches.length && (
                <li className="p-2 text-xs text-muted-foreground">
                  No matching tools.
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
                        checked={selected.includes(tool)}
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
