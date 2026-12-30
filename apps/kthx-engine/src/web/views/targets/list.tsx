import {
  Activity,
  Check,
  ChevronRight,
  Globe,
  Server,
  X,
  Zap,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import type {
  PrerequisiteRowView,
  TargetListItem,
  VesselListItem,
} from '../../../commands/views.ts';
import type { ComponentKind } from '../../../domain/desired-state.ts';
import type {
  CloudflareAccountDiscovery,
  VesselRole,
} from '../../../domain/vessel.ts';
import type { LogoName } from '../../client/logos/index.ts';
import { useRead } from '../../poll.ts';
import { Badge, Dot } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Card, CardContent, Eyebrow } from '../../ui/card.tsx';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '../../ui/collapsible.tsx';
import { ErrorState } from '../../ui/error-state.tsx';
import { ADAPTER_LOGO, Logo } from '../../ui/logo.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import { cn } from '../../ui/utils.ts';
import { SectionSkeleton } from '../screen.tsx';

function kindIcon(kind: ComponentKind) {
  switch (kind) {
    case 'website':
      return <Globe aria-hidden="true" className="size-3.5" />;
    case 'job':
      return <Zap aria-hidden="true" className="size-3.5" />;
    default:
      return <Server aria-hidden="true" className="size-3.5" />;
  }
}

function ChecklistRow({ item }: { readonly item: PrerequisiteRowView }) {
  return (
    <div className="flex items-start gap-2 rounded-md px-2 py-1.5 text-xs">
      {item.met ? (
        <Check
          aria-hidden="true"
          className="mt-0.5 size-3.5 shrink-0 text-status-live"
        />
      ) : (
        <X
          aria-hidden="true"
          className="mt-0.5 size-3.5 shrink-0 text-destructive"
        />
      )}
      <span className="font-mono">{item.name}</span>
      {item.detail ? (
        <span className="text-muted-foreground">— {item.detail}</span>
      ) : null}
    </div>
  );
}

export function TargetList({
  targets,
  vessels,
  onNavigate,
  embedded = false,
  targetId,
}: {
  targets: readonly TargetListItem[];
  vessels: readonly VesselListItem[];
  onNavigate?: (path: string) => void;
  embedded?: boolean;
  targetId?: string;
}) {
  const configured = targets.filter((target) => target.configured);
  const visible = targets.filter(
    (target) => target.configured || target.id === targetId,
  );
  const notFound =
    targetId !== undefined && !targets.some((target) => target.id === targetId);
  const selectionError = notFound ? (
    <ErrorState
      className="my-4"
      title="Target not found"
      message={
        <>
          <span className="font-mono">{targetId}</span> is no longer in this
          installation&apos;s target list.
        </>
      }
      secondary={
        embedded && onNavigate ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => onNavigate('/settings/targets')}
          >
            All Targets
          </Button>
        ) : undefined
      }
    />
  ) : null;

  if (embedded) {
    const clusters = visible.filter(
      (target) => target.adapter === 'kubernetes',
    );
    const cloud = visible.filter(
      (target) => target.adapter === 'cloudrun' || target.adapter === 'static',
    );
    const vercel = visible.filter((target) => target.adapter === 'vercel');
    const cloudflareSurfaces = visible.filter(
      (target) => target.adapter === 'cloudflare-pages',
    );
    const cloudflareAccounts = vessels.filter(
      (vessel) => vessel.kind === 'cloudflare-account',
    );

    return (
      <>
        {selectionError}
        <VesselChecklists vessels={vessels} />
        <ProviderTargets
          name="Google Cloud"
          logo="google-cloud"
          description="Cloud Run and static hosting targets discovered from the installation ConfigMap and Workload Identity."
          targets={cloud}
          targetId={targetId}
          empty="No Google Cloud targets are declared in installation configuration."
        />
        <ProviderTargets
          name="Vercel"
          logo="vercel"
          description="Vercel team targets discovered from the installation ConfigMap and token."
          targets={vercel}
          targetId={targetId}
          empty="No Vercel targets are declared in installation configuration."
        />
        <ProviderTargets
          name="Cloudflare"
          logo="cloudflare"
          description="Zones, Workers, and Pages discovered automatically from the Cloudflare account."
          inventory={<CloudflareAccountDetail accounts={cloudflareAccounts} />}
          targets={cloudflareSurfaces}
          targetId={targetId}
          empty="No Cloudflare targets are declared in installation configuration."
        />
        <ProviderTargets
          name="Kubernetes"
          logo="kubernetes"
          description="Flux HelmRelease clusters reconciled from installation configuration and live cluster discovery."
          targets={clusters}
          targetId={targetId}
          empty="No Kubernetes clusters are declared in installation configuration."
        />
        <section className="grid gap-5 py-6 xl:grid-cols-[240px_minmax(0,1fr)] xl:gap-8">
          <div>
            <h3 className="font-semibold">Target suggestion order</h3>
            <p className="mt-2 text-sm leading-6 text-muted-foreground">
              Lower ranks are suggested first. Placement requirements can still
              select another eligible Target.
            </p>
          </div>
          <div>
            <ol className="divide-y divide-border border-y border-border">
              {[...configured]
                .sort((left, right) => left.rank - right.rank)
                .map((target) => (
                  <li
                    key={target.id}
                    className="flex items-center gap-3 py-2.5 text-sm"
                  >
                    <span className="grid size-6 place-items-center rounded-sm bg-secondary font-mono text-xs text-muted-foreground">
                      {target.rank}
                    </span>
                    <span className="font-medium">{target.vessel}</span>
                    <span className="ml-auto text-xs text-muted-foreground">
                      {target.adapter}
                    </span>
                  </li>
                ))}
            </ol>
            <p className="mt-3 text-xs text-muted-foreground">
              Connectors and target order are declared in Git IaC and reconciled
              automatically.
            </p>
          </div>
        </section>
      </>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-5 px-5 py-6">
      <header className="flex flex-wrap items-end gap-4">
        <div>
          <Eyebrow>Targets</Eyebrow>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">
            Deployment targets
          </h1>
          <p className="mt-1 max-w-prose text-sm text-muted-foreground">
            Connectors and target order are declared in Git IaC and inspected
            continuously. Health reflects each target&apos;s live prerequisites
            checklist.
          </p>
        </div>
      </header>
      {selectionError}
      <VesselChecklists vessels={vessels} />
      <TargetCollection
        targets={visible}
        targetId={targetId}
        empty="No Targets are declared in installation configuration."
      />
    </div>
  );
}

function ProviderTargets({
  name,
  logo,
  description,
  inventory,
  ...collection
}: {
  readonly name: string;
  readonly logo: LogoName;
  readonly description: string;
  readonly inventory?: ReactNode;
} & Parameters<typeof TargetCollection>[0]) {
  const connected = collection.targets.filter(
    (target) => target.status === 'connected',
  ).length;
  const status = connected > 0 ? `${connected} connected` : 'not configured';

  return (
    <section className="grid gap-5 py-6 xl:grid-cols-[240px_minmax(0,1fr)] xl:gap-8">
      <div>
        <div className="flex items-center gap-2">
          <Logo name={logo} />
          <h3 className="font-semibold">{name}</h3>
        </div>
        <Badge className="mt-3" tone={connected > 0 ? 'success' : 'idle'}>
          <Dot /> {status}
        </Badge>
        <p className="mt-3 text-sm leading-6 text-muted-foreground">
          {description}
        </p>
      </div>
      <div className="min-w-0">
        <TargetCollection {...collection} compact />
        {inventory}
      </div>
    </section>
  );
}

function CloudflareAccountDetail({
  accounts,
}: {
  readonly accounts: readonly VesselListItem[];
}) {
  const read = accounts.filter(
    (vessel) => vessel.discovery?.kind === 'cloudflare-account',
  );
  if (read.length === 0) return null;

  return (
    <dl className="mt-4 flex flex-col gap-4 border-t border-border pt-4 text-xs">
      {read.map((vessel) => {
        const found = vessel.discovery as CloudflareAccountDiscovery;
        const heading = found.accountName ?? vessel.name;
        return (
          <div key={vessel.name} className="flex flex-col gap-2">
            <dt className="flex items-baseline gap-2">
              <span className="text-sm font-medium text-foreground">
                {heading}
              </span>
              {heading !== vessel.name && (
                <span className="text-muted-foreground">{vessel.name}</span>
              )}
            </dt>
            <AccountFact
              label="Zones"
              unreadable={found.unreadable?.zones ?? found.unreadable?.account}
              value={found.zones?.map((zone) => zone.name)}
              empty="no zones in this account"
            />
            <AccountFact
              label="Workers"
              unreadable={
                found.unreadable?.workersSubdomain ?? found.unreadable?.account
              }
              value={
                found.workersSubdomain === null
                  ? []
                  : [`${found.workersSubdomain}.workers.dev`]
              }
              empty="not enabled on this account"
            />
            <AccountFact
              label="Pages"
              unreadable={
                found.unreadable?.pagesProjects ?? found.unreadable?.account
              }
              value={found.pagesProjects}
              empty="no projects yet"
            />
          </div>
        );
      })}
    </dl>
  );
}

function AccountFact({
  label,
  value,
  empty,
  unreadable,
}: {
  readonly label: string;
  readonly value: readonly string[] | null | undefined;
  readonly empty: string;
  readonly unreadable: string | undefined;
}) {
  const said =
    unreadable !== undefined
      ? unreadable
      : value == null
        ? 'not read'
        : value.length === 0
          ? empty
          : value.join(', ');
  return (
    <dd className="flex gap-2 text-muted-foreground">
      <span className="w-16 shrink-0 text-foreground/70">{label}</span>
      <span
        className={
          unreadable === undefined ? 'break-all' : 'break-all text-destructive'
        }
      >
        {said}
      </span>
    </dd>
  );
}

function TargetCollection({
  targets,
  targetId,
  compact = false,
  empty,
}: {
  readonly targets: readonly TargetListItem[];
  readonly targetId?: string;
  readonly compact?: boolean;
  readonly empty: string;
}) {
  if (targets.length === 0) {
    return (
      <div className="border-y border-border py-5 text-sm leading-6 text-muted-foreground">
        {empty}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {targets.map((target) => {
        const selected = target.id === targetId;
        return (
          <TargetCard
            key={`${selected}:${target.id}`}
            target={target}
            selected={selected}
            compact={compact}
          />
        );
      })}
    </div>
  );
}

function VesselChecklists({
  vessels,
}: {
  readonly vessels: readonly VesselListItem[];
}) {
  const assessed = vessels.filter(
    (vessel) => vessel.prerequisites.length > 0 || declaredRole(vessel.roles),
  );
  if (assessed.length === 0) return null;

  return (
    <section className="flex flex-col gap-2">
      <Eyebrow>Boundaries this installation is built on</Eyebrow>
      <Card className="divide-y divide-border">
        {assessed.map((vessel) => (
          <div key={vessel.name} className="flex flex-col gap-2 px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <Server aria-hidden="true" className="size-4 shrink-0" />
              <span className="text-sm font-semibold">{vessel.name}</span>
              <Badge tone="idle">{vessel.kind}</Badge>
              {vessel.prerequisites.length > 0 ? (
                <Badge
                  tone={vessel.health === 'healthy' ? 'success' : 'destructive'}
                >
                  <Dot />
                  {vessel.health}
                </Badge>
              ) : null}
              <span className="text-xs text-muted-foreground">
                {declaredRole(vessel.roles) ?? 'an ordinary deploy boundary'}
              </span>
            </div>
            {vessel.prerequisites.map((item) => (
              <ChecklistRow key={item.name} item={item} />
            ))}
            <p className="text-[11px] text-muted-foreground">
              {vessel.inspectedAt === null ? (
                'never inspected'
              ) : (
                <>
                  last checked <Timestamp at={vessel.inspectedAt} />
                </>
              )}
            </p>
          </div>
        ))}
      </Card>
    </section>
  );
}

function declaredRole(roles: readonly VesselRole[]): string | null {
  const named = roles.flatMap((role) =>
    role === 'home'
      ? ['this installation’s home vessel']
      : role === 'controlPlane'
        ? ['where this control plane runs']
        : [],
  );
  return named.length === 0 ? null : named.join(' and ');
}

function TargetCard({
  target,
  selected,
  compact,
}: {
  target: TargetListItem;
  selected: boolean;
  compact: boolean;
}) {
  const unhealthy = target.health !== 'healthy';
  const [detailsOpen, setDetailsOpen] = useState(selected);
  const [checklistOpen, setChecklistOpen] = useState(
    compact || selected || unhealthy,
  );
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected) card.current?.scrollIntoView?.({ block: 'nearest' });
  }, [selected]);

  const met = target.prerequisites.filter((item) => item.met).length;
  const logo = ADAPTER_LOGO[target.adapter];
  const declared = declaredRole(target.vesselRoles);
  const summary = (
    <span className="flex min-w-0 items-center gap-3">
      {logo ? (
        <Logo name={logo} />
      ) : (
        <Activity
          aria-hidden="true"
          className={cn(
            'size-5',
            target.health === 'healthy'
              ? 'text-status-live'
              : 'text-destructive',
          )}
        />
      )}
      <span className="min-w-0">
        <span className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold">{target.vessel}</span>
          <Badge tone={unhealthy ? 'destructive' : 'success'}>
            <Dot />
            {target.health}
          </Badge>
          <Badge tone="idle">{target.adapter}</Badge>
          {target.status === 'disconnected' ? (
            <Badge tone="warning">disconnected</Badge>
          ) : null}
        </span>
        <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
          {target.canonical === null ? (
            <span className="text-xs text-muted-foreground">
              platform names its own
            </span>
          ) : (
            <span className="font-mono text-xs text-muted-foreground">
              {target.canonical}
            </span>
          )}
          <span className="text-xs text-muted-foreground">
            rank {target.rank}
          </span>
        </span>
      </span>
    </span>
  );
  const details = (
    <>
      {declared === null ? null : (
        <div className="flex items-start gap-2 rounded-md border border-border bg-secondary/40 px-3 py-2 text-xs text-muted-foreground">
          <Server aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
          <span>
            {target.vessel} is {declared}. Managed via Git IaC and reconciled
            automatically.
          </span>
        </div>
      )}

      {target.prerequisites.length > 0 ? (
        <Collapsible open={checklistOpen} onOpenChange={setChecklistOpen}>
          <CollapsibleTrigger className="group flex w-full items-center gap-1.5 border-t border-border pt-3 text-xs text-muted-foreground hover:text-foreground">
            <ChevronRight
              aria-hidden="true"
              className="size-3.5 transition-transform group-data-[state=open]:rotate-90"
            />
            Checklist
            <span className="ml-auto font-mono">
              {met}/{target.prerequisites.length}
            </span>
          </CollapsibleTrigger>
          <CollapsibleContent className="mt-2 flex flex-col gap-1">
            {target.prerequisites.map((item) => (
              <ChecklistRow key={item.name} item={item} />
            ))}
            <p className="mt-1 text-[11px] text-muted-foreground">
              {target.inspectedAt === null ? (
                'never inspected'
              ) : (
                <>
                  last checked <Timestamp at={target.inspectedAt} />
                </>
              )}
            </p>
          </CollapsibleContent>
        </Collapsible>
      ) : compact ? (
        <p className="text-xs text-muted-foreground">
          No checks reported for this target.
        </p>
      ) : null}
    </>
  );
  const contents = (
    <CardContent className="flex flex-col gap-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-4">
        {compact ? (
          <CollapsibleTrigger className="group flex min-w-0 grow items-center gap-2 rounded-md text-left hover:bg-muted/50">
            <ChevronRight
              aria-hidden="true"
              className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90"
            />
            {summary}
          </CollapsibleTrigger>
        ) : (
          summary
        )}
        <div className="flex flex-wrap items-center gap-1.5 sm:ml-auto">
          {target.kinds.map((kind) => (
            <span
              key={kind}
              className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs text-muted-foreground"
            >
              {kindIcon(kind)}
              {kind}
            </span>
          ))}
        </div>
      </div>
      {compact ? (
        <CollapsibleContent className="flex flex-col gap-3">
          {details}
        </CollapsibleContent>
      ) : (
        details
      )}
    </CardContent>
  );

  return (
    <Card
      ref={card}
      aria-current={selected ? 'true' : undefined}
      className={cn(
        unhealthy && 'border-destructive/40',
        'scroll-mt-16 wrap-anywhere',
        selected && 'ring-1 ring-brand',
      )}
    >
      {compact ? (
        <Collapsible open={detailsOpen} onOpenChange={setDetailsOpen}>
          {contents}
        </Collapsible>
      ) : (
        contents
      )}
    </Card>
  );
}

export function TargetsScreen({
  embedded = false,
  onNavigate,
  targetId,
}: {
  embedded?: boolean;
  onNavigate?: (path: string) => void;
  targetId?: string;
}) {
  const read = useRead([['listTargets', {}]], null);

  if (read.type === 'loading') return <SectionSkeleton rows={3} />;
  if (read.type === 'error') {
    return (
      <div className="py-6">
        <ErrorState
          title="Failed to load Targets"
          message={read.failure.message}
          onRetry={read.reload}
        />
      </div>
    );
  }
  const [listed] = read.value;
  return (
    <TargetList
      targets={listed.targets}
      vessels={listed.vessels}
      onNavigate={onNavigate}
      embedded={embedded}
      targetId={targetId}
    />
  );
}
