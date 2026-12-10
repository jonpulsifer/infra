import { Search } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Badge } from '../ui/badge.tsx';
import { Button } from '../ui/button.tsx';
import { Eyebrow } from '../ui/card.tsx';
import { type Column, DataTable, rowKeyboard } from '../ui/data-table.tsx';
import { EmptyState } from '../ui/empty-state.tsx';
import { cn } from '../ui/utils.ts';

export type ExplorerTone =
  | 'success'
  | 'warning'
  | 'destructive'
  | 'idle'
  | 'accent';

export interface ExplorerItem {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly status: string;
  readonly tone: ExplorerTone;
  readonly when?: string;
  readonly at?: string;
  readonly search?: string;
  readonly active?: boolean;
}

export function ExplorerPageHeader({
  eyebrow,
  title,
  description,
  actions,
}: {
  readonly eyebrow: string;
  readonly title: string;
  readonly description: string;
  readonly actions?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-end gap-4">
      <div>
        <Eyebrow>{eyebrow}</Eyebrow>
        <h1 className="mt-1 text-display font-semibold tracking-display">
          {title}
        </h1>
        <p className="mt-1 max-w-2xl text-body leading-6 text-muted-foreground">
          {description}
        </p>
      </div>
      {actions ? <div className="ml-auto flex gap-2">{actions}</div> : null}
    </header>
  );
}

function FilterField({
  value,
  onChange,
  placeholder,
}: {
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly placeholder: string;
}) {
  return (
    <label className="relative block min-w-56 flex-1">
      <span className="sr-only">Filter objects</span>
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground"
      />
      <input
        type="search"
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
        placeholder={placeholder}
        className={cn(
          'h-9 w-full rounded-md border border-input bg-background pr-3 pl-9 text-body text-foreground shadow-xs transition-[color,box-shadow]',
          'placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
        )}
      />
    </label>
  );
}

export interface FilterLane<T> {
  readonly id: string;
  readonly label: string;
  readonly matches: (row: T) => boolean;
}

function NoMatch({ filter, onClear }: { filter: string; onClear: () => void }) {
  return (
    <EmptyState
      tone="warning"
      title={`Nothing matches “${filter}”.`}
      action={
        <Button variant="outline" onClick={onClear}>
          Clear filter
        </Button>
      }
      className="m-4 border-0"
    >
      Every row is still loaded — only this filter is hiding them.
    </EmptyState>
  );
}

export function ObjectExplorer({
  items,
  filterPlaceholder,
  empty,
  initialId,
  renderInspector,
}: {
  readonly items: readonly ExplorerItem[];
  readonly filterPlaceholder: string;
  readonly empty: ReactNode;
  readonly initialId?: string;
  readonly renderInspector: (item: ExplorerItem) => ReactNode;
}) {
  const [filter, setFilter] = useState('');
  const [selectedId, setSelectedId] = useState(
    () => initialId ?? items[0]?.id ?? '',
  );
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const moved = useRef(false);

  const visible = useMemo(() => {
    const query = filter.trim().toLocaleLowerCase();
    if (!query) return items;
    return items.filter((item) =>
      `${item.title} ${item.detail} ${item.status} ${item.when ?? ''} ${item.search ?? ''}`
        .toLocaleLowerCase()
        .includes(query),
    );
  }, [filter, items]);

  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    const node = list.current?.children[active];
    if (node instanceof HTMLElement) node.focus();
  }, [active]);

  const selected =
    items.find((item) => item.id === selectedId) ?? visible[0] ?? null;
  const hidden =
    selected !== null && !visible.some((item) => item.id === selected.id);

  const onKeyDown = rowKeyboard({
    count: visible.length,
    active,
    onActive: (next) => {
      moved.current = true;
      setActive(next);
    },
    onActivate: (index) => {
      const item = visible[index];
      if (item) setSelectedId(item.id);
    },
  });

  if (items.length === 0) return <>{empty}</>;

  return (
    <div className="grid overflow-hidden rounded-lg border border-border bg-card shadow-xs md:grid-cols-[minmax(240px,320px)_minmax(0,1fr)]">
      <section
        aria-label="Objects"
        className="min-w-0 border-b border-border md:border-r md:border-b-0"
      >
        <div className="border-b border-border p-3">
          <FilterField
            value={filter}
            onChange={setFilter}
            placeholder={filterPlaceholder}
          />
        </div>
        <div
          ref={list}
          className="max-h-[70dvh] overflow-y-auto md:max-h-[calc(70dvh-3.5rem)]"
        >
          {visible.length === 0 ? (
            <NoMatch filter={filter} onClear={() => setFilter('')} />
          ) : (
            visible.map((item, index) => {
              const isSelected = item.id === selected?.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={isSelected}
                  tabIndex={index === active ? 0 : -1}
                  onFocus={() => setActive(index)}
                  onKeyDown={onKeyDown}
                  onClick={() => {
                    setActive(index);
                    setSelectedId(item.id);
                  }}
                  className={cn(
                    'grid w-full grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 border-b border-border-soft px-4 py-3.5 text-left transition-colors',
                    'focus-visible:-outline-offset-2',
                    isSelected
                      ? 'bg-accent text-foreground shadow-[inset_3px_0_var(--accent)]'
                      : 'text-subtle hover:bg-secondary hover:text-foreground',
                  )}
                >
                  <strong className="truncate text-body font-semibold">
                    {item.title}
                  </strong>
                  <Badge tone={item.tone} className="row-span-2 self-center">
                    <span
                      aria-hidden="true"
                      className={cn(
                        'size-1.5 rounded-full bg-current',
                        item.active && 'motion-safe:animate-pulse',
                      )}
                    />
                    {item.status}
                  </Badge>
                  <small className="flex min-w-0 items-center gap-2 text-caption text-muted-foreground">
                    <span className="truncate">{item.detail}</span>
                    {item.when ? (
                      <time
                        dateTime={item.at}
                        title={item.at}
                        className="ml-auto shrink-0 font-mono"
                      >
                        {item.when}
                      </time>
                    ) : null}
                  </small>
                </button>
              );
            })
          )}
        </div>
      </section>
      <article
        aria-label={selected ? `${selected.title} inspector` : 'Inspector'}
        className="min-w-0 bg-inspector p-5 sm:p-7"
      >
        {hidden ? (
          <p className="mb-4 rounded-sm border border-warning/50 px-3 py-2 text-caption text-warning">
            Still inspecting {selected?.title} — the filter hides its row.
          </p>
        ) : null}
        {selected ? (
          renderInspector(selected)
        ) : (
          <p className="py-12 text-center text-body text-muted-foreground">
            No matching object to inspect.
          </p>
        )}
      </article>
    </div>
  );
}

export function LedgerExplorer<T>({
  columns,
  rows,
  rowKey,
  rowSearch,
  filterPlaceholder,
  caption,
  empty,
  inspectorLabel,
  renderInspector,
  detail = 'inspector',
  lanes,
}: {
  readonly columns: readonly Column<T>[];
  readonly rows: readonly T[];
  readonly rowKey: (row: T) => string;
  readonly rowSearch: (row: T) => string;
  readonly filterPlaceholder: string;
  readonly caption: string;
  readonly empty: ReactNode;
  readonly inspectorLabel: (row: T) => string;
  readonly renderInspector: (row: T) => ReactNode;
  readonly detail?: 'inspector' | 'inline';
  readonly lanes?: readonly FilterLane<T>[];
}) {
  const [filter, setFilter] = useState('');
  const [laneId, setLaneId] = useState(lanes?.[0]?.id ?? 'all');
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState(() =>
    rows[0] ? rowKey(rows[0]) : '',
  );

  const activeLane = lanes?.find((lane) => lane.id === laneId) ?? null;

  const visible = useMemo(() => {
    const query = filter.trim().toLocaleLowerCase();
    return rows.filter((row) => {
      if (activeLane && !activeLane.matches(row)) return false;
      if (!query) return true;
      return rowSearch(row).toLocaleLowerCase().includes(query);
    });
  }, [activeLane, filter, rows, rowSearch]);

  const toolbar = (
    <div className="flex flex-wrap items-center gap-2.5 border-b border-border bg-card p-3">
      <FilterField
        value={filter}
        onChange={setFilter}
        placeholder={filterPlaceholder}
      />
      {lanes && lanes.length > 0 ? (
        <div
          role="group"
          aria-label="Quick filters"
          className="flex flex-wrap items-center gap-1"
        >
          {lanes.map((lane) => {
            const count = rows.filter(lane.matches).length;
            const active = lane.id === (activeLane?.id ?? laneId);
            return (
              <button
                key={lane.id}
                type="button"
                aria-pressed={active}
                onClick={() => setLaneId(lane.id)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-caption font-medium transition-colors',
                  active
                    ? 'border-accent-line bg-accent text-accent-foreground'
                    : 'border-border-soft bg-secondary/45 text-muted-foreground hover:border-border hover:text-foreground',
                )}
              >
                <span>{lane.label}</span>
                <span className="font-mono text-micro tabular-nums opacity-80">
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );

  const selected =
    rows.find((row) => rowKey(row) === selectedKey) ?? visible[0] ?? null;
  const hidden =
    selected !== null &&
    !visible.some((row) => rowKey(row) === rowKey(selected));

  if (rows.length === 0) return <>{empty}</>;

  if (detail === 'inline') {
    return (
      <section
        aria-label="Objects"
        className="min-w-0 overflow-hidden rounded-lg border border-border bg-card shadow-xs"
      >
        {toolbar}
        {visible.length === 0 ? (
          <NoMatch
            filter={filter}
            onClear={() => {
              setFilter('');
              if (lanes?.[0]) setLaneId(lanes[0].id);
            }}
          />
        ) : (
          <DataTable
            columns={columns}
            rows={visible}
            rowKey={rowKey}
            caption={caption}
            expansion={{
              expandedKey,
              onToggle: (row) => {
                const key = rowKey(row);
                setExpandedKey((open) => (open === key ? null : key));
              },
              render: renderInspector,
              label: inspectorLabel,
            }}
          />
        )}
      </section>
    );
  }

  return (
    <div className="grid overflow-hidden rounded-lg border border-border bg-card shadow-xs xl:grid-cols-[minmax(0,1fr)_minmax(320px,26rem)]">
      <section
        aria-label="Objects"
        className="min-w-0 border-b border-border xl:border-r xl:border-b-0"
      >
        {toolbar}
        {visible.length === 0 ? (
          <NoMatch
            filter={filter}
            onClear={() => {
              setFilter('');
              if (lanes?.[0]) setLaneId(lanes[0].id);
            }}
          />
        ) : (
          <div className="max-h-[70dvh] overflow-y-auto">
            <DataTable
              columns={columns}
              rows={visible}
              rowKey={rowKey}
              caption={caption}
              selectedKey={selected ? rowKey(selected) : undefined}
              onRowSelect={(row) => setSelectedKey(rowKey(row))}
            />
          </div>
        )}
      </section>
      <article
        aria-label={
          selected ? `${inspectorLabel(selected)} inspector` : 'Inspector'
        }
        className="min-w-0 bg-inspector p-5 sm:p-6"
      >
        {hidden ? (
          <p className="mb-4 rounded-sm border border-warning/50 px-3 py-2 text-caption text-warning">
            Still inspecting {selected ? inspectorLabel(selected) : ''} — the
            filter hides its row.
          </p>
        ) : null}
        {selected ? (
          renderInspector(selected)
        ) : (
          <p className="py-12 text-center text-body text-muted-foreground">
            No matching object to inspect.
          </p>
        )}
      </article>
    </div>
  );
}

export function DefinitionGrid({
  entries,
}: {
  readonly entries: readonly {
    readonly label: string;
    readonly value: ReactNode;
    readonly mono?: boolean;
    readonly title?: string;
  }[];
}) {
  return (
    <dl className="mt-5 grid overflow-hidden rounded-lg border border-border sm:grid-cols-2">
      {entries.map((entry) => (
        <div
          key={entry.label}
          className="min-w-0 border-b border-border-soft bg-secondary/35 p-4 last:border-b-0 sm:border-r sm:[&:nth-last-child(-n+2)]:border-b-0"
        >
          <dt className="text-micro font-semibold uppercase tracking-eyebrow text-muted-foreground">
            {entry.label}
          </dt>
          <dd
            title={
              entry.title ??
              (typeof entry.value === 'string' ? entry.value : undefined)
            }
            className={cn(
              'mt-1.5 truncate text-body font-semibold text-foreground',
              entry.mono && 'font-mono',
            )}
          >
            {entry.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
