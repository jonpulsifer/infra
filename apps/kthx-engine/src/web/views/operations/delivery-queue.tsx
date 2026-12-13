import { ArrowRight, History } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { AppIcon } from '../../components/identity.tsx';
import { ViewMode } from '../../components/view-mode.tsx';
import { Badge, type BadgeProps } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { EmptyState } from '../../ui/empty-state.tsx';
import { Input } from '../../ui/input.tsx';
import { Page, PageHeader } from '../../ui/page.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import { cn } from '../../ui/utils.ts';
import { mergeLedger } from '../screen.tsx';

export interface DeliveryRow {
  readonly id: number;
  readonly name: string;
  readonly context: string;
  readonly provider?: ReactNode;
  readonly revision?: string;
  readonly summary: string;
  readonly note: string | null;
  readonly status: string;
  readonly tone: BadgeProps['tone'];
  readonly at: string;
  readonly when: string;
  readonly path: string;
  readonly action: string;
  readonly search: string;
}

interface DeliveryGroup {
  readonly label: string;
  readonly rows: readonly DeliveryRow[];
}

interface HistoryControl {
  readonly hasMore: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  readonly loadMore: () => void;
}

export function DeliveryQueue({
  title,
  description,
  header,
  trace,
  noun,
  navigation,
  inspect,
  groups,
  history,
  historyControl,
}: {
  readonly header?: ReactNode;
  readonly trace?: (id: number) => ReactNode;
  readonly title: string;
  readonly description?: string;
  readonly noun: string;
  readonly navigation?: ReactNode;
  readonly inspect?: (id: number) => ReactNode;
  readonly groups: readonly DeliveryGroup[];
  readonly history: readonly DeliveryRow[];
  readonly historyControl: HistoryControl;
}) {
  const [focused, setFocused] = useState<number>();
  const [split, setSplit] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [filter, setFilter] = useState('');
  const query = filter.trim().toLowerCase();
  const matches = (row: DeliveryRow) =>
    !query ||
    `${row.name} ${row.context} ${row.summary} ${row.status} ${row.note ?? ''} ${row.search}`
      .toLowerCase()
      .includes(query);
  const queue = groups
    .map(({ label, rows }) => ({ label, rows: rows.filter(matches) }))
    .filter((group) => group.rows.length > 0);
  const historyOnly = !!trace && !groups.some((group) => group.rows.length);
  const inHistory =
    showHistory || historyOnly || Boolean(trace && query && !queue.length);
  const visible = inHistory
    ? [
        {
          label: historyOnly ? 'Recent builds' : 'History',
          rows: history.filter(matches),
        },
      ].filter((group) => group.rows.length > 0)
    : queue;
  const visibleRows = visible.flatMap((group) => group.rows);
  const selected =
    visibleRows.find((row) => row.id === focused) ?? visibleRows[0];
  return (
    <Page>
      {header ?? <PageHeader title={title} description={description} />}
      {!split && trace && selected && trace(selected.id)}
      <div className="flex flex-wrap items-center gap-2">
        {navigation}
        <Input
          type="search"
          aria-label={`Filter ${noun}`}
          placeholder={`Filter ${noun} by app, commit or #…`}
          className={cn(
            'min-w-40 flex-1 max-sm:basis-full sm:max-w-sm',
            navigation && 'sm:ml-auto',
          )}
          value={filter}
          onChange={(event) => setFilter(event.currentTarget.value)}
        />
        {!historyOnly && (
          <Button
            type="button"
            variant="outline"
            className={cn('max-sm:mr-auto', !navigation && 'sm:ml-auto')}
            onClick={() => setShowHistory(!showHistory)}
          >
            <History aria-hidden="true" />
            {showHistory ? 'Back to queue' : 'Show history'}
          </Button>
        )}
        {inspect && (
          <ViewMode alternative="Split" active={split} onChange={setSplit} />
        )}
      </div>
      {split && inspect && visible.length ? (
        <SplitQueue
          rows={visibleRows}
          inspect={inspect}
          selection={selected}
          onPick={setFocused}
        />
      ) : visible.length > 0 ? (
        visible.map(({ label, rows }) => (
          <QueueSection
            key={label}
            label={label}
            rows={rows}
            selected={selected?.id}
            onTrace={trace ? setFocused : undefined}
          />
        ))
      ) : (
        <EmptyState
          title={
            history.length === 0
              ? `No ${noun} yet`
              : query
                ? `No ${noun} match this filter`
                : 'Nothing to work on in the recent list'
          }
          action={
            history.length === 0 ? (
              <Button asChild variant="outline">
                <a href="#/apps">Open Apps</a>
              </Button>
            ) : query ? (
              <Button variant="outline" onClick={() => setFilter('')}>
                Clear filter
              </Button>
            ) : null
          }
        >
          {history.length > 0 && !inHistory
            ? 'Show history to see earlier attempts.'
            : null}
        </EmptyState>
      )}
      {inHistory && historyControl.hasMore ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="outline"
            disabled={historyControl.loading}
            onClick={historyControl.loadMore}
          >
            {historyControl.loading ? 'Loading…' : `Load older ${noun}`}
          </Button>
          <p role="status" className="text-sm text-destructive">
            {historyControl.error}
          </p>
        </div>
      ) : null}
    </Page>
  );
}

function QueueSection({
  label,
  rows,
  selected,
  onTrace,
}: DeliveryGroup & { selected?: number; onTrace?: (id: number) => void }) {
  const heading = useId();
  return (
    <section aria-labelledby={heading} className="space-y-2">
      <h2 id={heading} className="text-sm font-semibold text-foreground">
        {label}
      </h2>
      <ul className="divide-y divide-border rounded-lg border border-border bg-card">
        {rows.map((row) => (
          <li
            key={row.id}
            className={cn(
              'relative flex min-w-0 items-center gap-3 px-3 py-2 hover:bg-secondary/60',
              onTrace && selected === row.id && 'bg-brand/5',
            )}
          >
            {onTrace ? (
              <button
                type="button"
                aria-label={`Trace build #${row.id}`}
                title="Show supply chain"
                aria-pressed={selected === row.id}
                className="flex shrink-0 rounded-lg after:absolute after:inset-0 after:cursor-pointer aria-pressed:ring-2 aria-pressed:ring-brand"
                onClick={() => onTrace(row.id)}
              >
                <AppIcon name={row.name.split('/')[0] ?? row.name} />
              </button>
            ) : (
              <AppIcon
                name={row.name.split('/')[0] ?? row.name}
                className="hidden sm:inline-flex"
              />
            )}
            <div
              className={cn(
                'grid min-w-0 flex-1 items-center gap-x-3 gap-y-1',
                row.provider
                  ? 'grid-cols-[minmax(0,1fr)_auto] lg:grid-cols-[minmax(0,1fr)_minmax(7rem,auto)_minmax(0,.8fr)_minmax(0,1.2fr)_auto]'
                  : 'lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1.3fr)_auto]',
              )}
            >
              <span className="flex min-w-0 flex-col">
                <span className="truncate font-semibold" title={row.name}>
                  {row.name}
                </span>
                <span
                  title={row.context}
                  className="truncate text-xs text-muted-foreground"
                >
                  {row.revision ? (
                    <>
                      <span className="lg:hidden">{row.context}</span>
                      <span className="hidden lg:inline">
                        #{row.id} · {row.revision}
                      </span>
                    </>
                  ) : (
                    row.context
                  )}
                </span>
              </span>
              <Badge tone={row.tone}>{row.status}</Badge>
              {row.provider && (
                <div className="hidden min-w-0 lg:block">{row.provider}</div>
              )}
              <div className="min-w-0">
                <p className="truncate text-[13px]" title={row.summary}>
                  {row.summary}
                </p>
                {row.note && (
                  <p className="break-words text-xs text-muted-foreground">
                    {row.note}
                  </p>
                )}
              </div>
              <Timestamp
                at={row.at}
                when={row.when}
                className="text-xs text-muted-foreground"
              />
            </div>
            <Button
              asChild
              variant="outline"
              size="sm"
              className="relative self-start max-sm:size-8 max-sm:px-0 sm:self-center"
            >
              <a
                href={`#${row.path}`}
                aria-label={`${row.action}: ${row.name} #${row.id}`}
              >
                <span className="max-sm:sr-only">{row.action}</span>
                <ArrowRight aria-hidden="true" />
              </a>
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function SplitQueue({
  rows,
  inspect,
  selection,
  onPick,
}: {
  readonly rows: readonly DeliveryRow[];
  readonly inspect: (id: number) => ReactNode;
  readonly selection?: DeliveryRow;
  readonly onPick: (id: number) => void;
}) {
  if (!selection) return null;
  return (
    <div className="grid min-w-0 overflow-hidden rounded-xl border bg-card lg:h-[max(32rem,calc(100dvh-17rem))] lg:grid-cols-[minmax(13rem,27%)_minmax(0,1fr)]">
      <div className="min-w-0 border-b lg:min-h-0 lg:border-r lg:border-b-0">
        <div className="flex h-9 items-center justify-between border-b bg-muted/50 px-3 text-xs text-muted-foreground">
          Queue · {rows.length}
          <span>J / K</span>
        </div>
        <ul className="flex overflow-auto lg:h-[calc(100%-2.25rem)] lg:flex-col">
          {rows.map((row, index) => (
            <li key={row.id} className="w-52 shrink-0 lg:w-full">
              <button
                type="button"
                aria-pressed={row === selection}
                tabIndex={row === selection ? 0 : -1}
                aria-keyshortcuts="j k ArrowDown ArrowUp ArrowLeft ArrowRight"
                className={cn(
                  'flex w-full flex-col gap-1 border-b px-3 py-2 text-left hover:bg-secondary focus-visible:-outline-offset-2',
                  row === selection && 'bg-brand/10 text-brand',
                )}
                onClick={() => onPick(row.id)}
                onKeyDown={(event) => {
                  if (
                    event.ctrlKey ||
                    event.metaKey ||
                    event.altKey ||
                    event.shiftKey
                  )
                    return;
                  const delta =
                    event.key === 'j' ||
                    event.key === 'ArrowDown' ||
                    event.key === 'ArrowRight'
                      ? 1
                      : event.key === 'k' ||
                          event.key === 'ArrowUp' ||
                          event.key === 'ArrowLeft'
                        ? -1
                        : 0;
                  if (!delta) return;
                  event.preventDefault();
                  const next = rows[index + delta];
                  if (!next) return;
                  const li = event.currentTarget.parentElement;
                  const sibling =
                    delta === 1
                      ? li?.nextElementSibling
                      : li?.previousElementSibling;
                  sibling?.querySelector('button')?.focus();
                  onPick(next.id);
                }}
              >
                <span className="flex w-full items-center gap-2">
                  <span className="truncate font-medium">{row.name}</span>
                  <span className="ml-auto text-xs">#{row.id}</span>
                </span>
                <span
                  className="max-w-full truncate text-xs text-muted-foreground"
                  title={row.context}
                >
                  {row.context}
                </span>
                <span className="flex w-full items-center justify-between gap-1">
                  <Badge tone={row.tone}>{row.status}</Badge>
                  <Timestamp
                    at={row.at}
                    when={row.when}
                    className="text-xs text-muted-foreground"
                  />
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      <div
        className="min-w-0 overflow-auto bg-background lg:min-h-0"
        key={selection.id}
      >
        <div className="flex items-center justify-between gap-2 border-b bg-muted/50 px-3 py-1">
          <strong className="truncate text-sm">
            {selection.name} · #{selection.id}
          </strong>
          <Button asChild variant="ghost" size="sm">
            <a href={`#${selection.path}`}>
              Full view <ArrowRight />
            </a>
          </Button>
        </div>
        {inspect(selection.id)}
      </div>
    </div>
  );
}

export function useDeliveryHistory<T extends { readonly id: number }>(
  recent: readonly T[],
  firstCursor: number | null,
  readPage: (before: number) => Promise<{
    readonly rows: readonly T[];
    readonly nextBefore: number | null;
  }>,
): { readonly rows: readonly T[]; readonly control: HistoryControl } {
  const [older, setOlder] = useState<{
    readonly rows: readonly T[];
    readonly nextBefore: number | null;
  }>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cursor = older === undefined ? firstCursor : older.nextBefore;

  const loadMore = async () => {
    if (cursor === null || loading) return;
    setLoading(true);
    setError(null);
    try {
      const page = await readPage(cursor);
      setOlder({
        rows: mergeLedger(recent, mergeLedger(older?.rows ?? [], page.rows)),
        nextBefore: page.nextBefore,
      });
    } catch (cause: unknown) {
      setError(
        cause instanceof Error ? cause.message : 'Could not load history',
      );
    } finally {
      setLoading(false);
    }
  };

  return {
    rows: older === undefined ? recent : mergeLedger(recent, older.rows),
    control: {
      hasMore: cursor !== null,
      loading,
      error,
      loadMore: () => void loadMore(),
    },
  };
}
