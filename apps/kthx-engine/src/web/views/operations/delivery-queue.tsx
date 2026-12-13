import { ArrowRight, History } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { Badge, type BadgeProps } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { EmptyState } from '../../ui/empty-state.tsx';
import { Input } from '../../ui/input.tsx';
import { Page, PageHeader } from '../../ui/page.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import { mergeLedger } from '../screen.tsx';

export interface DeliveryRow {
  readonly id: number;
  readonly name: string;
  readonly context: string;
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
  noun,
  navigation,
  groups,
  history,
  historyControl,
}: {
  readonly title: string;
  readonly description: string;
  readonly noun: string;
  readonly navigation?: ReactNode;
  readonly groups: readonly DeliveryGroup[];
  readonly history: readonly DeliveryRow[];
  readonly historyControl: HistoryControl;
}) {
  const [showHistory, setShowHistory] = useState(false);
  const [filter, setFilter] = useState('');
  const query = filter.trim().toLowerCase();
  const visible = (showHistory ? [{ label: 'History', rows: history }] : groups)
    .map(({ label, rows }) => ({
      label,
      rows: rows.filter((row) =>
        `${row.name} ${row.context} ${row.summary} ${row.status} ${row.note ?? ''} ${row.search}`
          .toLowerCase()
          .includes(query),
      ),
    }))
    .filter(({ rows }) => rows.length > 0);

  return (
    <Page width="reading">
      <PageHeader title={title} description={description} />
      {navigation}
      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="search"
          aria-label={`Filter ${noun}`}
          placeholder={`Filter ${noun} by app, commit or #…`}
          className="w-full sm:max-w-sm"
          value={filter}
          onChange={(event) => setFilter(event.currentTarget.value)}
        />
        <Button
          type="button"
          variant="outline"
          className="sm:ml-auto"
          onClick={() => setShowHistory(!showHistory)}
        >
          <History aria-hidden="true" />
          {showHistory ? 'Back to queue' : 'Show history'}
        </Button>
      </div>
      {visible.length > 0 ? (
        visible.map(({ label, rows }) => (
          <QueueSection key={label} label={label} rows={rows} />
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
          {history.length > 0 && !showHistory
            ? 'Show history to see earlier attempts.'
            : null}
        </EmptyState>
      )}
      {showHistory && historyControl.hasMore ? (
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

function QueueSection({ label, rows }: DeliveryGroup) {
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
            className="flex flex-col gap-2 px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
          >
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="break-all text-sm font-semibold">
                  {row.name}
                </span>
                <Badge tone={row.tone}>{row.status}</Badge>
              </div>
              <p className="break-words text-sm">{row.summary}</p>
              <div className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                <span className="break-all">{row.context}</span>
                <Timestamp at={row.at} when={row.when} />
              </div>
              {row.note ? (
                <p className="break-words text-xs text-muted-foreground">
                  {row.note}
                </p>
              ) : null}
            </div>
            <Button
              asChild
              variant="outline"
              className="self-start sm:self-center"
            >
              <a
                href={`#${row.path}`}
                aria-label={`${row.action}: ${row.name} #${row.id}`}
              >
                {row.action}
                <ArrowRight aria-hidden="true" />
              </a>
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function useDeliveryHistory<T extends { readonly id: number }>(
  recent: readonly T[],
  firstCursor: number | null,
  readPage: (
    before: number,
  ) => Promise<{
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
