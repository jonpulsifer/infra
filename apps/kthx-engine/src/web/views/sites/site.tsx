import {
  ArrowUpRight,
  Database,
  ExternalLink,
  Files,
  Gauge,
  History,
  LayoutDashboard,
  Monitor,
  PanelsTopLeft,
  RefreshCw,
  Smartphone,
  Sparkles,
  Users,
} from 'lucide-react';
import { useState } from 'react';
import { type SiteView, siteStatusWord } from '../../../commands/views.ts';
import { AppIcon, Octopus } from '../../components/identity.tsx';
import { ReleaseFlow } from '../../components/release-flow.tsx';
import { SiteDot } from '../../components/status.tsx';
import { useRead } from '../../poll.ts';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Card } from '../../ui/card.tsx';
import { CopyButton } from '../../ui/copy.tsx';
import { Page } from '../../ui/page.tsx';
import { Progress } from '../../ui/progress.tsx';
import { TabsList, TabsRoot, TabsTrigger } from '../../ui/tabs.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import { cn } from '../../ui/utils.ts';
import { appHref } from '../apps/list.tsx';
import { askMateHref } from '../mate/lib/links.ts';
import {
  internalSiteUrl,
  openSiteWithHandoff,
  siteLink,
} from '../mate/lib/links-handoff.ts';
import { DetailSkeleton, ScreenFailure, ScreenNotFound } from '../screen.tsx';
import { BulkOwner } from './bulk-owner.tsx';
import {
  formatBytes,
  INSPECTOR_TABS,
  SiteInspectors,
  WorkbenchPanel,
} from './inspectors.tsx';
import { SitePreview } from './preview.tsx';
import { SiteGrants } from './site-grants.tsx';

const COUNT = new Intl.NumberFormat('en-US');

function Usage({ site }: { readonly site: SiteView }) {
  const { usage, quotas } = site;
  const meters = [
    ['Database', usage.dbBytes, quotas.dbBytes, formatBytes],
    ['Files', usage.filesBytes, quotas.filesBytes, formatBytes],
    [
      'AI requests today',
      usage.aiRequestsToday,
      quotas.aiRequestsDay,
      COUNT.format,
    ],
    ['AI tokens today', usage.aiTokensToday, quotas.aiTokensDay, COUNT.format],
  ] as const;
  return (
    <Card className="px-4">
      <h2 className="flex items-center gap-2 text-sm font-semibold">
        <Gauge aria-hidden="true" className="size-4 text-brand" />
        Usage
      </h2>
      <div className="grid gap-x-7 gap-y-5 py-1 @2xl:grid-cols-2">
        {meters.map(([label, used, limit, format]) => {
          const ratio = limit > 0 ? Math.max(0, used / limit) : 0;
          const amount = `${format(used)} of ${format(limit)}`;
          return (
            <div key={label} className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-x-2 text-[13px]">
                <span>{label}</span>
                <span
                  className={cn(
                    'font-mono text-xs text-muted-foreground',
                    ratio >= 1 && 'text-destructive',
                  )}
                >
                  {amount}
                </span>
              </div>
              {limit > 0 && (
                <Progress
                  value={Math.min(100, ratio * 100)}
                  aria-label={label}
                  aria-valuetext={amount}
                  className={cn(
                    ratio >= 1
                      ? '[&>div]:bg-destructive'
                      : ratio >= 0.8 && '[&>div]:bg-status-building',
                  )}
                />
              )}
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 border-t pt-3 text-xs text-muted-foreground">
        <span>{formatBytes(quotas.docBytes)} per document</span>
        <span>{formatBytes(quotas.fileBytes)} per file</span>
      </div>
    </Card>
  );
}

function Releases({ site }: { readonly site: SiteView }) {
  const [expanded, setExpanded] = useState(false);
  const rows = site.releases;
  if (!rows.length && site.release !== null) return null;
  return (
    <Card className="@container gap-1 px-4">
      <div className="flex items-center gap-2 pb-1">
        <History aria-hidden="true" className="size-4 text-brand" />
        <h2 className="text-sm font-semibold">Releases</h2>
        <Badge tone="idle">{rows.length}</Badge>
      </div>
      {!rows.length ? (
        <p className="text-sm text-muted-foreground">Nothing uploaded yet.</p>
      ) : (
        <ol
          aria-label={`Releases of ${site.name}, newest first`}
          className="divide-y"
        >
          {(expanded ? rows : rows.slice(0, 5)).map((r) => (
            <li
              key={r.n}
              className="grid grid-cols-[1fr_auto] items-center gap-x-2 py-2 text-xs text-muted-foreground @lg:grid-cols-[1fr_1fr_5rem_6rem]"
            >
              <span className="flex items-center gap-1.5">
                <span className="font-mono text-foreground">{r.n}</span>
                {r.n === site.release && (
                  <>
                    <Badge tone="success">serving</Badge>
                    {site.held && <Badge tone="idle">held</Badge>}
                  </>
                )}
              </span>
              <span className="row-start-2 flex items-center gap-1 @lg:row-auto">
                <span className="sr-only">Digest</span>
                <span className="font-mono" title={r.digest}>
                  {r.digest.replace(/^sha256:/, '').slice(0, 12)}
                </span>
                <CopyButton
                  className="size-6"
                  label={`digest of release ${r.n}`}
                  value={r.digest}
                />
              </span>
              <span className="text-right">{formatBytes(r.size)}</span>
              <Timestamp className="text-right" at={r.at} />
            </li>
          ))}
        </ol>
      )}
      {rows.length > 5 && (
        <Button
          variant="ghost"
          size="sm"
          className="text-brand"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? 'Show fewer' : `All ${rows.length} releases`}
        </Button>
      )}
    </Card>
  );
}

function SiteOverview({
  site,
  href,
  isAdmin,
  onNavigate,
}: {
  readonly site: SiteView;
  readonly href: string | null;
  readonly isAdmin: boolean;
  readonly onNavigate: ((path: string) => void) | undefined;
}) {
  const release = site.releases.find(({ n }) => n === site.release);
  const prompt =
    site.release === null
      ? `What does ${site.name} need before its first upload?`
      : !site.provisioned
        ? `Why is the database for ${site.name} still repairing?`
        : site.held
          ? `Why is ${site.name} held at release ${site.release}?`
          : `Inspect ${site.name} and suggest one improvement based on its code.`;
  return (
    <div className="grid items-start gap-3 @4xl:grid-cols-[minmax(0,1fr)_19rem]">
      <div className="grid min-w-0 gap-3 [&_ol.grid>li:last-child]:col-span-full">
        <ReleaseFlow
          steps={[
            { label: 'Source', icon: <Files />, value: 'Static files' },
            {
              label: 'Artifact',
              value: release
                ? `Bundle · ${release.digest.slice(0, 19)}`
                : site.release === null
                  ? 'No bundle uploaded'
                  : 'Published bundle',
            },
            {
              label: 'Deploy',
              value:
                site.release === null
                  ? 'Not deployed'
                  : release
                    ? `Site · release ${site.release}`
                    : 'Site · live',
            },
          ]}
          ingress={{
            addresses:
              href === null
                ? []
                : [
                    {
                      label: href,
                      href: site.release === null ? undefined : href,
                    },
                  ],
            detail: site.release === null ? 'No live release' : 'Site address',
          }}
        />

        <Usage site={site} />
        <Releases site={site} />
      </div>
      <aside aria-label="Site details" className="grid min-w-0 gap-3">
        <Card className="px-4">
          <h2 className="text-sm font-semibold">Site details</h2>
          <dl className="space-y-3 text-[13px] [&>div]:flex [&>div]:justify-between [&>div]:gap-3 [&_dt]:text-muted-foreground [&_dd]:text-right">
            {site.owner !== undefined && (
              <div>
                <dt>Owner</dt>
                <dd>{site.owner ?? 'anonymous'}</dd>
              </div>
            )}
            <div>
              <dt>Claimed</dt>
              <dd>
                {Date.parse(site.createdAt) > 0 ? (
                  <Timestamp at={site.createdAt} />
                ) : (
                  '—'
                )}
              </dd>
            </div>
            <div>
              <dt>Deployed</dt>
              <dd>
                {site.at ? <Timestamp at={site.at} when={site.when} /> : '—'}
              </dd>
            </div>
            <div>
              <dt>Database</dt>
              <dd>
                <Badge tone={site.provisioned ? 'success' : 'warning'}>
                  <Database aria-hidden="true" />
                  {site.provisioned ? 'ready' : 'repairing'}
                </Badge>
              </dd>
            </div>
          </dl>
        </Card>
        {onNavigate && (
          <Card className="group border-brand/25 bg-brand/10 px-4">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-brand">
              <Octopus className="size-5 motion-safe:group-hover:animate-wink" />
              Crew
            </h2>
            <p className="text-[13px] leading-5">{prompt}</p>
            <Button
              className="-ml-2 self-start text-brand"
              variant="ghost"
              size="sm"
              onClick={() =>
                onNavigate(
                  askMateHref(prompt, {
                    space: 'household',
                    context: site.url,
                  }),
                )
              }
            >
              <Sparkles aria-hidden="true" />
              Ask Crew
            </Button>
            {isAdmin && (
              <div className="border-t border-brand/20 pt-2">
                <Button
                  className="-ml-2"
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    onNavigate(
                      askMateHref(
                        `Graduate site "${site.name}" (${site.url}) into a built kthx App`,
                        {
                          space: 'ops',
                          context: `Read the files for ${site.name} at release ${release?.n ?? 'latest'}, then inspect available kthx-engine deployment targets and propose a target for the app.`,
                        },
                      ),
                    )
                  }
                >
                  Graduate to Built App <ArrowUpRight aria-hidden="true" />
                </Button>
              </div>
            )}
          </Card>
        )}
      </aside>
    </div>
  );
}

export interface SitePrincipal {
  readonly id?: string;
  readonly displayName?: string;
}

export function SiteDetail({
  site,
  onReload,
  reloading = false,
  principal = null,
  onNavigate,
  isAdmin = true,
}: {
  readonly site: SiteView;
  readonly onReload?: () => void;
  readonly reloading?: boolean;
  readonly principal?: SitePrincipal | null;
  readonly onNavigate?: (path: string) => void;
  readonly isAdmin?: boolean;
}) {
  const original = appHref(site.url);
  const status = siteStatusWord(site);

  const [current, setCurrent] = useState('overview');
  const [previewOpened, setPreviewOpened] = useState(false);
  const [viewport, setViewport] = useState<'Desktop' | 'Mobile'>('Desktop');
  const [refresh, setRefresh] = useState(0);
  const [nonce, setNonce] = useState(0);
  const [visibility, setVisibility] = useState<string | null>(null);
  const href =
    original && visibility === 'household'
      ? internalSiteUrl(site.name, original)
      : original;
  const link = href && siteLink(site.name, visibility, href);
  const canPreview = site.release !== null && href !== null;
  const tabs = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    ...(canPreview
      ? [{ id: 'preview', label: 'Preview', icon: PanelsTopLeft }]
      : []),
    ...INSPECTOR_TABS,
    { id: 'access', label: 'Access', icon: Users },
  ];
  const tab =
    principal?.id && tabs.some((t) => t.id === current) ? current : 'overview';
  const inspecting = INSPECTOR_TABS.some((t) => t.id === tab);
  return (
    <Page className="@container max-w-[1320px] gap-3 [overflow-wrap:anywhere]">
      <header className="flex flex-wrap items-center gap-3 pb-1">
        <AppIcon site name={site.name} className="size-10" />
        <div className="min-w-0 flex-1 basis-56">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">
              <span>{site.name}</span>
            </h1>
            <Badge tone={site.release === null ? 'idle' : 'success'}>
              <SiteDot release={site.release} />
              <span className="sr-only">Status</span>
              {status}
            </Badge>
            {site.held && site.release !== null && (
              <Badge tone="warning">release {site.release} · held</Badge>
            )}
            {visibility && principal?.id && (
              <Badge tone="idle">
                {visibility === 'household' ? 'Internal' : visibility}
              </Badge>
            )}
          </div>
          <div className="flex items-center gap-1 text-xs text-muted-foreground">
            <span className="shrink-0">Site ·</span>
            <span className="sr-only">Address</span>
            <span className="truncate" title={href ?? site.url}>
              {href ?? site.url}
            </span>
            {link && (
              <CopyButton value={link} label="site link" className="size-6" />
            )}
          </div>
        </div>
        <div className="ml-auto flex gap-2">
          {onReload && (
            <Button
              variant="outline"
              onClick={() => {
                setRefresh((n) => n + 1);
                onReload();
              }}
              disabled={reloading}
              title="Reload site details"
            >
              <RefreshCw
                aria-hidden="true"
                className={cn(reloading && 'animate-spin')}
              />
              {reloading ? 'Reloading…' : 'Reload'}
            </Button>
          )}
          {href && (
            <Button asChild>
              <a
                href={link ?? href}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(event) => {
                  if (principal?.id)
                    openSiteWithHandoff(event, site.name, href);
                }}
              >
                Open site <ExternalLink aria-hidden="true" />
              </a>
            </Button>
          )}
        </div>
      </header>
      <TabsRoot
        value={tab}
        onValueChange={(value) => {
          if (value === 'preview') setPreviewOpened(true);
          setCurrent(value);
        }}
        activationMode="manual"
        className="gap-3"
      >
        {principal?.id && (
          <div className="flex flex-wrap items-center justify-between gap-1 border-b pb-2">
            <TabsList
              aria-label="Site views"
              className="min-w-0 flex-wrap justify-start gap-1 bg-transparent p-0"
            >
              {tabs.map(({ id, label, icon: Icon }) => (
                <TabsTrigger
                  key={id}
                  value={id}
                  className="h-8 px-2.5 text-[13px] data-[state=active]:bg-primary/10 data-[state=active]:text-primary data-[state=active]:shadow-none"
                >
                  <Icon aria-hidden="true" className="size-4" />
                  {label}
                </TabsTrigger>
              ))}
            </TabsList>
            {tab === 'preview' && (
              <div className="ml-auto flex gap-1">
                {(
                  [
                    ['Desktop', Monitor],
                    ['Mobile', Smartphone],
                  ] as const
                ).map(([label, Icon]) => (
                  <Button
                    key={label}
                    size="sm"
                    variant={viewport === label ? 'secondary' : 'ghost'}
                    aria-pressed={viewport === label}
                    onClick={() => setViewport(label)}
                  >
                    <Icon aria-hidden="true" />
                    {label}
                  </Button>
                ))}
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Refresh preview"
                  title="Refresh preview"
                  onClick={() => setNonce((n) => n + 1)}
                >
                  <RefreshCw aria-hidden="true" />
                </Button>
              </div>
            )}
          </div>
        )}
        <WorkbenchPanel value="overview" tab={tab} keepMounted>
          <SiteOverview
            site={site}
            href={link}
            isAdmin={isAdmin}
            onNavigate={onNavigate}
          />
        </WorkbenchPanel>
        {principal?.id && (
          <>
            {href && site.release !== null && (
              <WorkbenchPanel
                value="preview"
                keepMounted={previewOpened}
                tab={tab}
                className="flex min-h-[max(24rem,68dvh)] justify-center overflow-hidden rounded-xl border bg-muted"
              >
                <SitePreview
                  key={`${site.name}:${site.release}:${principal.id}:${nonce}`}
                  site={site.name}
                  url={href}
                  version={site.release}
                  authenticated={
                    visibility !== 'household' &&
                    !URL.parse(href)?.hostname.startsWith(
                      `${site.name}.internal.`,
                    )
                  }
                  mobile={viewport === 'Mobile'}
                  nonce={nonce}
                />
              </WorkbenchPanel>
            )}
            <div
              hidden={!inspecting}
              className="flex h-[max(24rem,68dvh)] flex-col overflow-hidden rounded-xl border bg-card"
            >
              <SiteInspectors
                key={`${site.name}:${refresh}`}
                site={site.name}
                version={site.release}
                tab={tab}
              />
            </div>
            <WorkbenchPanel value="access" tab={tab} keepMounted>
              {isAdmin && site.owner && (
                <BulkOwner key={site.owner} owner={site.owner} />
              )}
              <SiteGrants
                refresh={refresh}
                siteName={site.name}
                isAdmin={isAdmin}
                onVisibility={setVisibility}
                onOwnerChange={onReload}
              />
            </WorkbenchPanel>
          </>
        )}
      </TabsRoot>
    </Page>
  );
}

export function SiteScreen({
  name,
  onNavigate,
  principal = null,
  isAdmin = true,
}: {
  name: string;
  onNavigate: (path: string) => void;
  principal?: SitePrincipal | null;
  isAdmin?: boolean;
}) {
  const read = useRead([['getSite', { name }]] as const, null, [name]);

  if (read.type === 'loading') return <DetailSkeleton />;
  if (read.type === 'error') {
    return read.failure.code === 'NOT_FOUND' ||
      read.failure.code === 'INVALID_INPUT' ? (
      <ScreenNotFound
        title="Site not found"
        message={read.failure.message}
        onNavigate={onNavigate}
      />
    ) : (
      <ScreenFailure
        title="Failed to load the site"
        message={read.failure.message}
        width="reading"
        onRetry={read.reload}
      />
    );
  }
  const [result] = read.value;
  if (result.state === 'unreadable') {
    return (
      <ScreenFailure
        title="kthx could not be read"
        message={result.reason}
        width="reading"
        onRetry={read.reload}
      />
    );
  }
  return (
    <SiteDetail
      site={result.site}
      onReload={read.reload}
      reloading={read.pending}
      principal={principal}
      onNavigate={onNavigate}
      isAdmin={isAdmin}
    />
  );
}
