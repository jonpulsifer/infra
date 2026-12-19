import { ArrowUpRight, Hammer, RefreshCw } from 'lucide-react';
import { type MouseEvent, useState } from 'react';
import type { ExternalMcpApp } from '../../../config/manifest.schema.ts';
import { BUILD_ADAPTER } from '../../client/build-adapters.ts';
import { command, type OutputOf } from '../../client.ts';
import { AppIcon } from '../../components/identity.tsx';
import { useRead } from '../../poll.ts';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Card, Eyebrow } from '../../ui/card.tsx';
import { CopyButton } from '../../ui/copy.tsx';
import { Logo } from '../../ui/logo.tsx';
import { ConnectionToggle } from '../mate/connection-controls.tsx';
import {
  ConnectionFailure,
  ConnectionSection,
  LoadingConnections,
  useConnectorMutation,
} from './build-connection-controls.tsx';
import {
  ArtifactRegistrySection,
  useArtifactRegistryConnections,
} from './build-registries.tsx';
import {
  SourceBucketSection,
  useSourceBucketConnections,
} from './build-sources.tsx';

type BuildRouteRow = OutputOf<'listBuildRoutes'>['routes'][number];
const SUPPLY_CHAIN_PATH = '/builds';

export function ExternalMcp() {
  const read = useRead([['getDeveloperSurfaces', {}]] as const, null);
  if (read.type === 'loading') return null;
  if (read.type === 'error')
    return (
      <ConnectionFailure>
        Published app MCP endpoints: {read.failure.message}
      </ConnectionFailure>
    );
  const surfaces = read.value[0];
  return (
    <ExternalMcpList
      apps={surfaces.externalMcpApps ?? []}
      disconnected={surfaces.disconnectedMcpApps ?? []}
      {...(surfaces.canManageExternalMcp ? { reload: read.reload } : {})}
    />
  );
}

export function ExternalMcpList({
  apps,
  disconnected = [],
  reload,
}: {
  apps: readonly ExternalMcpApp[];
  disconnected?: readonly ExternalMcpApp[];
  reload?(): void;
}) {
  if (!apps.length && !disconnected.length) return null;
  return (
    <section aria-label="Published app MCP endpoints" className="mt-8">
      <Eyebrow>Published app MCP endpoints</Eyebrow>
      <p className="mt-1 text-sm text-muted-foreground">
        Directory entries only. Adding or removing an entry does not change Crew
        connections.
      </p>
      <div className="mt-3 divide-y rounded-xl border bg-card">
        {[...apps, ...disconnected].map(({ app, host, access }) => {
          const connected = apps.some((row) => row.host === host);
          const url = `https://${host}/mcp`;
          return (
            <div key={host} className="flex flex-wrap items-center gap-3 p-4">
              <AppIcon name={app} className="size-10" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={`#/apps/${app}`}
                    className="font-semibold capitalize hover:underline"
                  >
                    {app}
                  </a>
                  <Badge>{connected ? access : 'Disconnected'}</Badge>
                </div>
                <code className="break-all text-xs text-muted-foreground">
                  {connected ? url : host}
                </code>
              </div>
              {connected && (
                <CopyButton value={url} label={`${app} MCP address`} />
              )}
              {reload && (
                <ConnectionToggle
                  label={app}
                  connected={connected}
                  notice={`Remove ${app} from the published MCP directory? Its deployed endpoint and billing stay unchanged.`}
                  change={async (next) => {
                    const result = await command('setExternalMcpConnection', {
                      host,
                      connected: next,
                    });
                    if (!result.ok) throw Error(result.failure.message);
                    reload();
                  }}
                />
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function buildFocus(
  value?: string,
): { group: 'buckets' | 'registries' | 'builders'; key?: string } | undefined {
  if (!value) return undefined;
  const slash = value.indexOf('/');
  const group = slash < 0 ? value : value.slice(0, slash);
  if (group !== 'buckets' && group !== 'registries' && group !== 'builders')
    return undefined;
  if (slash < 0 || group === 'builders') return { group };
  try {
    return { group, key: decodeURIComponent(value.slice(slash + 1)) };
  } catch {
    return { group };
  }
}

export function BuildInfrastructure({
  onNavigate,
  focus,
}: {
  readonly onNavigate: (path: string) => void;
  readonly focus?: string;
}) {
  const buckets = useSourceBucketConnections();
  const registries = useArtifactRegistryConnections();
  const mutation = useConnectorMutation();
  const [checkingAll, setCheckingAll] = useState(false);
  const target = buildFocus(focus);
  const checking =
    buckets.checks.checking || registries.checks.checking || checkingAll;

  function goToSupplyChain(event: MouseEvent<HTMLAnchorElement>) {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey
    )
      return;
    event.preventDefault();
    onNavigate(SUPPLY_CHAIN_PATH);
  }

  async function checkAll() {
    setCheckingAll(true);
    try {
      await Promise.all([
        ...buckets.keys.map(buckets.checks.check),
        ...registries.keys.map(registries.checks.check),
      ]);
    } finally {
      setCheckingAll(false);
    }
  }

  return (
    <section aria-label="Build infrastructure">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="mt-1 text-2xl font-semibold tracking-tight">
            Build infrastructure
          </h2>
          <p className="mt-2 max-w-prose text-sm text-muted-foreground">
            Storage, registries and builders for your apps.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant="ghost">
            <a href={`#${SUPPLY_CHAIN_PATH}`} onClick={goToSupplyChain}>
              Supply chain <ArrowUpRight aria-hidden="true" />
            </a>
          </Button>
          <Button
            variant="outline"
            disabled={
              checking ||
              mutation.saving ||
              buckets.read.pending ||
              registries.read.pending ||
              (buckets.keys.length === 0 && registries.keys.length === 0)
            }
            onClick={() => {
              void checkAll();
            }}
          >
            <RefreshCw
              aria-hidden="true"
              className={checkingAll ? 'motion-safe:animate-spin' : undefined}
            />
            {checkingAll ? 'Checking all…' : 'Check all'}
          </Button>
        </div>
      </header>
      <div className="mt-5 divide-y divide-border border-y border-border">
        <SourceBucketSection
          connections={buckets}
          mutation={mutation}
          checking={checking}
          focus={target?.group === 'buckets' ? target : undefined}
        />
        <ArtifactRegistrySection
          connections={registries}
          mutation={mutation}
          checking={checking}
          focus={target?.group === 'registries' ? target : undefined}
        />
        <Builders focused={target?.group === 'builders'} />
      </div>
    </section>
  );
}

function Builders({ focused = false }: { readonly focused?: boolean } = {}) {
  const read = useRead([['listBuildRoutes', {}]], null);

  if (read.type === 'loading') return <LoadingConnections rows={2} />;
  if (read.type === 'error') {
    return (
      <ConnectionSection
        name="Builders"
        mark={<Hammer aria-hidden="true" className="size-5" />}
        status="Unavailable"
        tone="warning"
        description="Where a staged Source becomes an Artifact."
        focused={focused}
      >
        <ConnectionFailure>{read.failure.message}</ConnectionFailure>
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          disabled={read.pending}
          onClick={read.reload}
        >
          Retry
        </Button>
      </ConnectionSection>
    );
  }

  const routes = read.value[0].routes;
  return (
    <ConnectionSection
      name="Builders"
      focused={focused}
      mark={<Hammer aria-hidden="true" className="size-5 text-foreground" />}
      status={`${routes.length} configured`}
      tone={routes.length > 0 ? 'success' : 'idle'}
      description="Build routes turn source into artifacts. Change the default order in Installation or select a builder in an app’s workspace."
    >
      <Card className="divide-y divide-border">
        {routes.map((route) => (
          <BuildRouteRowView key={route.name} route={route} />
        ))}
      </Card>
    </ConnectionSection>
  );
}

function BuildRouteRowView({ route }: { route: BuildRouteRow }) {
  const platform = BUILD_ADAPTER[route.adapter];
  return (
    <div className="flex flex-col gap-2 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        {platform ? <Logo name={platform.logo} className="size-4" /> : null}
        <span className="text-sm font-medium">
          {route.name}
          {platform ? ` · ${platform.label}` : ''}
        </span>
        <Badge tone="idle">{`SLSA L${route.level}`}</Badge>
      </div>
      {route.bosun ? <BosunPoolHealth health={route.bosun} /> : null}
    </div>
  );
}

function BosunPoolHealth({
  health,
}: {
  health: NonNullable<BuildRouteRow['bosun']>;
}) {
  if (health.lastClaimPollAgo === null) {
    return (
      <p className="pl-6 text-xs text-amber-600 dark:text-amber-400">
        no bosun host has polled (this process)
      </p>
    );
  }
  const oldest =
    health.oldestPendingAgo === null
      ? ''
      : ` (oldest ${health.oldestPendingAgo})`;
  const claimed = health.claimed > 0 ? ` · ${health.claimed} claimed` : '';
  return (
    <p className="pl-6 text-[11px] text-muted-foreground">
      last claim poll {health.lastClaimPollAgo} · {health.pending} pending
      {oldest}
      {claimed}
    </p>
  );
}
