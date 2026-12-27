import { Boxes, ChevronRight, RefreshCw, Wrench } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Badge, Dot } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { CopyButton } from '../../ui/copy.tsx';
import { Input } from '../../ui/input.tsx';
import { useSettingsDraft } from '../settings/drafts.tsx';
import { api, type Connector } from './lib/api.ts';
import { RepositorySources } from './repository-sources.tsx';

const identities = {
  elevenlabs: {
    label: 'ElevenLabs',
    description:
      'Private owner chats only. Generations spend workspace credits.',
    icon: Wrench,
    color: 'bg-brand/10 text-primary',
  },
  kthx: {
    label: 'kthx',
    description: 'Apps, builds, deployments and Crew management',
    icon: Boxes,
    color: 'bg-brand/10 text-primary',
  },
  weather: {
    label: 'Weather',
    description: 'Forecasts, conditions, alerts and Tempest stations',
    icon: Wrench,
    color: 'bg-muted',
  },
};

export function Connectors() {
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
  const servers = data?.servers ?? [];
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
      {data?.canManageRepoSources && <RepositorySources />}
      {error && (
        <p role="alert" className="p-3 text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="divide-y">
        {servers.map((server) => (
          <ConnectorRow key={server.name} server={server} reload={load} />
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
      </div>
    </section>
  );
}

function ConnectorRow({
  server,
  reload,
}: {
  server: Connector;
  reload: () => Promise<void>;
}) {
  const { name, online, tools } = server;
  const {
    label,
    description,
    icon: Icon,
    color,
  } = identities[name as keyof typeof identities] ?? {
    label: server.label ?? name,
    description: 'MCP server',
    icon: Wrench,
    color: 'bg-muted',
  };
  const [query, setQuery] = useState('');
  const search = query.trim().toLowerCase();
  const matches = tools.filter((tool) => tool.toLowerCase().includes(search));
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
            <Badge tone={online ? 'success' : 'warning'}>
              <Dot />
              {online ? 'Online' : 'Offline'}
            </Badge>
          </div>
          <p className="mt-1 break-all text-xs text-muted-foreground">
            {description}
            <code> · {name}_</code>
          </p>
        </div>
      </div>
      {name === 'elevenlabs' && server.enabled && (
        <ElevenLabsControls
          key={JSON.stringify([
            server.connected,
            server.enabled,
            server.reviewAgentTools,
            tools,
          ])}
          server={server}
          reload={reload}
        />
      )}
      {name !== 'elevenlabs' && !!tools.length && (
        <details className="group/tools mt-2 sm:ml-12">
          <summary className="flex w-fit cursor-pointer list-none items-center gap-1 text-xs font-medium text-primary [&::-webkit-details-marker]:hidden">
            <ChevronRight className="size-3 group-open/tools:rotate-90" />
            {`${tools.length} ${tools.length === 1 ? 'tool' : 'tools'}`}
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
                  <span className="block px-2 py-1">{tool}</span>
                </li>
              ))}
            </ul>
          </div>
        </details>
      )}
    </div>
  );
}

function ElevenLabsControls({
  server,
  reload,
}: {
  server: Connector;
  reload: () => Promise<void>;
}) {
  const [picks, setPicks] = useState(server.enabled ?? []);
  const [query, setQuery] = useState('');
  const [selectedOnly, setSelectedOnly] = useState(
    server.reviewAgentTools ?? false,
  );
  const search = query.trim().toLowerCase();
  const helpers = server.flowHelpers ?? [];
  const visible = server.tools.filter(
    (name) =>
      (!selectedOnly || picks.includes(name)) &&
      (name.toLowerCase().includes(search) ||
        server.descriptions?.[name]?.toLowerCase().includes(search)),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useSettingsDraft(
    'channels',
    picks.length !== (server.enabled?.length ?? 0) ||
      picks.some((tool) => !server.enabled?.includes(tool)),
  );
  const [confirm, setConfirm] = useState(false);
  async function run(action: 'login' | 'save' | 'disconnect') {
    setBusy(true);
    setError('');
    try {
      if (action === 'login') {
        if (
          server.signInHost &&
          location.origin !== `https://${server.signInHost}`
        ) {
          location.assign(
            `https://${server.signInHost}/settings/channels/elevenlabs`,
          );
          return;
        }
        location.assign((await api.startElevenLabs()).url);
        return;
      }
      if (action === 'save') await api.enableElevenLabs(picks);
      else if (!(await api.disconnectElevenLabs()).revoked) {
        window.alert('Disconnected locally. Revoke access in ElevenLabs too.');
      }
      await reload();
    } catch {
      setError(
        'Could not update ElevenLabs. Refresh connections and try again.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mt-3 space-y-3 text-sm sm:ml-12">
      {window.location?.pathname.endsWith('/failed') && (
        <p role="alert">ElevenLabs sign-in failed. Try connecting again.</p>
      )}
      {server.connected && server.online && (
        <fieldset className="space-y-2" disabled={busy}>
          <legend>Choose tools for private owner chats.</legend>
          <p className="text-xs text-muted-foreground">
            Each agent can use only the tools selected here and in its settings.
            Restricted agents can use tools marked “Scoped”.
          </p>
          {server.reviewAgentTools && (
            <p className="text-xs text-primary">
              Review your selections once. Saving lets restricted agents use
              matching tools even if Personal chat has them turned off.
            </p>
          )}
          <Input
            type="search"
            placeholder="Search names and descriptions…"
            aria-label="Search ElevenLabs tools"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span aria-live="polite">
              {visible.length} of {server.tools.length} shown · {picks.length}{' '}
              selected
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              aria-pressed={selectedOnly}
              onClick={() => setSelectedOnly(!selectedOnly)}
            >
              Selected only
            </Button>
            {!!helpers.length && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={helpers.every((name) => picks.includes(name))}
                onClick={() => setPicks([...new Set([...picks, ...helpers])])}
              >
                Add Flow helpers ({helpers.length})
              </Button>
            )}
          </div>
          <div className="max-h-80 overflow-y-auto divide-y">
            {!visible.length && (
              <p className="py-2 text-xs text-muted-foreground">
                No matching tools.
              </p>
            )}
            {visible.map((name) => (
              <label key={name} className="flex items-start gap-2 py-2 text-xs">
                <input
                  type="checkbox"
                  checked={picks.includes(name)}
                  onChange={(e) =>
                    setPicks(
                      e.target.checked
                        ? [...picks, name]
                        : picks.filter((t) => t !== name),
                    )
                  }
                />
                <span className="min-w-0">
                  <span className="break-all font-mono">{name}</span>
                  {server.scopedTools?.includes(name) && (
                    <span className="ml-2 text-primary">Scoped</span>
                  )}
                  {server.descriptions?.[name] && (
                    <span className="mt-1 block break-words text-muted-foreground">
                      {server.descriptions[name]}
                    </span>
                  )}
                </span>
              </label>
            ))}
          </div>
          <Button
            size="sm"
            disabled={
              busy ||
              (!server.reviewAgentTools &&
                picks.length === server.enabled?.length &&
                picks.every((t) => server.enabled?.includes(t)))
            }
            onClick={() => void run('save')}
          >
            {server.reviewAgentTools ? 'Confirm tools' : 'Save tools'}
          </Button>
        </fieldset>
      )}
      {!server.online && (
        <Button size="sm" disabled={busy} onClick={() => void run('login')}>
          {server.connected ? 'Reconnect' : 'Connect'} ElevenLabs
        </Button>
      )}
      {server.connected && (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => (confirm ? void run('disconnect') : setConfirm(true))}
        >
          {confirm ? 'Confirm disconnect' : 'Disconnect'}
        </Button>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
