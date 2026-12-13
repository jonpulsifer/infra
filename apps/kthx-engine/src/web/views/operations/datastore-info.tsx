import {
  ArrowUpRight,
  Database,
  HardDrive,
  Layers,
  Server,
  Sparkles,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type { DatastoreListItem } from '../../../commands/views.ts';
import { DATASTORE_VARIABLE } from '../../../domain/desired-state.ts';
import { AppIcon, Octopus } from '../../components/identity.tsx';
import { Badge, Dot } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Card } from '../../ui/card.tsx';
import { CopyButton } from '../../ui/copy.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import { cn } from '../../ui/utils.ts';
import { askMateHref } from '../mate/lib/links.ts';
import { deployTone } from './deploys.tsx';

export const ENGINE = { postgres: 'Postgres', valkey: 'Valkey' };
export function EngineIcon({
  engine,
  compact = false,
}: {
  engine: DatastoreListItem['engine'];
  compact?: boolean;
}) {
  const Icon = engine === 'postgres' ? Database : Layers;
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-lg border border-current/15',
        compact ? 'size-5' : 'size-9',
        engine === 'postgres'
          ? 'bg-sky-500/10 text-sky-700 dark:text-sky-300'
          : 'bg-rose-500/10 text-rose-700 dark:text-rose-300',
      )}
    >
      <Icon className={compact ? 'size-3.5' : 'size-[18px]'} />
    </span>
  );
}
export function Status({ store }: { store: DatastoreListItem }) {
  return (
    <Badge tone={deployTone(store.phase)} className="capitalize">
      <Dot pulse={store.phase !== 'LIVE' && store.phase !== 'FAILED'} />
      {store.phase.toLowerCase()}
    </Badge>
  );
}
export function storage(store: DatastoreListItem) {
  if (store.provenance === 'external') return 'External';
  return store.requestedStorageGiB == null
    ? 'Not recorded'
    : `${store.requestedStorageGiB} GiB`;
}

export function DatastoreFacts({ store }: { store: DatastoreListItem }) {
  const variable = DATASTORE_VARIABLE[store.engine];
  return (
    <div className="min-w-0 space-y-3">
      <dl className="divide-y rounded-xl border bg-card px-3 text-[13px] [&>div]:flex [&>div]:items-center [&>div]:justify-between [&>div]:gap-3 [&>div]:py-2.5 [&_dt]:shrink-0 [&_dt]:text-muted-foreground [&_dd]:text-right [&_dd]:[overflow-wrap:anywhere]">
        <div>
          <dt>Vessel</dt>
          <dd>
            <Server
              aria-hidden="true"
              className="mr-1.5 inline size-3.5 text-muted-foreground"
            />
            {store.target}
          </dd>
        </div>
        <div>
          <dt>Storage requested</dt>
          <dd>
            <HardDrive
              aria-hidden="true"
              className="mr-1.5 inline size-3.5 text-muted-foreground"
            />
            {storage(store)}
          </dd>
        </div>
        <div>
          <dt>Provisioning</dt>
          <dd>
            {store.provenance === 'external'
              ? 'External'
              : store.provisioned
                ? 'Managed · provisioned'
                : 'Managed · not provisioned'}
          </dd>
        </div>
        <div>
          <dt>Connection key</dt>
          <dd className="flex items-center gap-1">
            <code className="text-xs">{variable}</code>
            <CopyButton label="connection key" value={variable} />
          </dd>
        </div>
        <div>
          <dt>Created</dt>
          <dd>
            <Timestamp at={store.at} when={store.when} />
          </dd>
        </div>
      </dl>
      {store.detail && (
        <p
          className={cn(
            'rounded-lg border bg-card p-3 text-xs leading-5 [overflow-wrap:anywhere]',
            store.phase === 'FAILED' &&
              'border-destructive/40 text-destructive',
          )}
        >
          {store.detail}
        </p>
      )}
    </div>
  );
}

export function Attachment({
  store,
  onNavigate,
  children,
}: {
  store: DatastoreListItem;
  onNavigate: (path: string) => void;
  children?: ReactNode;
}) {
  return (
    <Card className="gap-2.5 px-3.5">
      <h3 className="text-sm font-semibold">App attachment</h3>
      {store.appId !== null && (
        <button
          type="button"
          className="flex w-full items-center gap-2 rounded-lg border bg-background p-2 text-[13px] hover:border-brand/60"
          onClick={() => onNavigate(`/apps/${store.appId}`)}
        >
          <AppIcon name={store.attachedTo ?? store.appId} className="size-6" />
          <span className="truncate text-left font-medium">
            {store.attachedTo ?? store.appId}
            <span
              className="block truncate text-left font-mono text-[11px] font-normal text-muted-foreground"
              title={store.appId}
            >
              {store.appId.slice(0, 8)}
            </span>
          </span>
          <span className="ml-auto flex shrink-0 items-center gap-1 text-xs text-brand">
            Open app <ArrowUpRight aria-hidden="true" className="size-3.5" />
          </span>
        </button>
      )}
      <p className="text-[13px] leading-5 text-muted-foreground">
        {store.appId !== null
          ? 'The app receives '
          : `Attach one app${store.clusterLocal ? ' on this cluster' : ''} to supply `}
        <code className="text-xs text-foreground">
          {DATASTORE_VARIABLE[store.engine]}
        </code>{' '}
        on its next deploy. The value stays hidden.
      </p>
      {children}
    </Card>
  );
}

export function DatastoreCrew({
  store,
  onNavigate,
}: {
  store: DatastoreListItem;
  onNavigate: (path: string) => void;
}) {
  const question =
    store.phase === 'FAILED'
      ? `Why did ${store.name} fail, and what should I check next?`
      : store.appId !== null
        ? `How does ${store.attachedTo ?? 'this app'} connect to ${store.name}?`
        : `Which apps can use ${store.name}, and why?`;
  return (
    <Card className="gap-2 border-brand/25 bg-brand/10 px-3.5">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-brand">
        <Octopus className="size-5" />
        Crew
      </h3>
      <p className="text-[13px] leading-5 [overflow-wrap:anywhere]">
        {question}
      </p>
      <Button
        variant="ghost"
        size="sm"
        className="-ml-2 self-start text-brand"
        onClick={() =>
          onNavigate(
            askMateHref(question, {
              space: 'ops',
              profile: 'operator',
              context: `Datastore ID: ${store.id} · ${store.engine} · ${store.target} · ${store.phase}${store.appId ? ` · App ID: ${store.appId}` : ''}`,
            }),
          )
        }
      >
        <Sparkles aria-hidden="true" />
        Ask Crew
      </Button>
    </Card>
  );
}
