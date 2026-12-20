import { Boxes, ChevronRight, RefreshCw, Wrench } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Badge, Dot } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { CopyButton } from '../../ui/copy.tsx';
import { Input } from '../../ui/input.tsx';
import { api, type Connector } from './lib/api.ts';
import { RepositorySources } from './repository-sources.tsx';

const identities = {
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
          <ConnectorRow key={server.name} server={server} />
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

function ConnectorRow({ server }: { server: Connector }) {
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
      {!!tools.length && (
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
