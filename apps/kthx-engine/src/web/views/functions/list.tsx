import { Plus, Zap } from 'lucide-react';
import { useState } from 'react';
import type { FunctionListItem } from '../../../commands/views.ts';
import { FUNCTION_TARGETS } from '../../../functions/contract.ts';
import { useRead } from '../../poll.ts';
import { Badge, Dot } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { type Column, DataTable } from '../../ui/data-table.tsx';
import { EmptyState } from '../../ui/empty-state.tsx';
import { Input } from '../../ui/input.tsx';
import { TargetIcon } from '../../ui/logo.tsx';
import { Page, PageHeader } from '../../ui/page.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import { LedgerSkeleton, ScreenFailure } from '../screen.tsx';

const TARGET_LABEL = {
  'cloudflare-workers': 'Workers',
  'cloud-run-functions': 'Cloud Run',
} as const;

const COLUMNS: readonly Column<FunctionListItem>[] = [
  {
    id: 'name',
    header: 'Name',
    sortable: true,
    sortValue: (fn) => fn.name,
    cell: (fn) => (
      <span className="flex items-center gap-2 font-semibold">
        <Zap
          aria-hidden="true"
          className="size-8 rounded-lg bg-amber-500/10 p-1.5 text-status-building"
        />
        {fn.name}
      </span>
    ),
  },
  {
    id: 'target',
    header: 'Target',
    sortable: true,
    sortValue: (fn) => fn.target,
    cell: (fn) => (
      <Badge tone="idle">
        <TargetIcon adapter={fn.target} />
        {TARGET_LABEL[fn.target]}
      </Badge>
    ),
  },
  {
    id: 'url',
    header: 'URL',
    cell: (fn) =>
      fn.url ? (
        <a
          href={fn.url}
          target="_blank"
          rel="noreferrer noopener"
          onClick={(event) => event.stopPropagation()}
          className="truncate font-mono text-sm text-primary underline-offset-2 hover:underline"
        >
          {fn.url}
        </a>
      ) : (
        <span className="truncate text-muted-foreground">not deployed</span>
      ),
  },
  {
    id: 'deployed',
    header: 'Deployed',
    align: 'end',
    sortable: true,
    sortValue: (fn) => fn.deployedAt ?? '',
    cell: (fn) =>
      fn.deployedAt ? (
        <Timestamp
          at={fn.deployedAt}
          className="font-mono text-muted-foreground"
        />
      ) : (
        <span className="text-muted-foreground">never</span>
      ),
  },
  {
    id: 'status',
    header: '',
    width: '2.5rem',
    cell: (fn) =>
      fn.error ? (
        <span className="text-amber-600 dark:text-amber-400" title={fn.error}>
          <Dot />
        </span>
      ) : null,
  },
];

export function FunctionsScreen({
  onNavigate,
}: {
  readonly onNavigate: (path: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [target, setTarget] = useState<FunctionListItem['target'] | null>(null);
  const read = useRead([['listFunctions', {}]], 10_000);

  if (read.type === 'loading') return <LedgerSkeleton />;
  if (read.type === 'error') {
    return (
      <ScreenFailure
        title="Failed to load Functions"
        message={read.failure.message}
        onRetry={read.reload}
      />
    );
  }
  const [{ functions }] = read.value;
  const shown = functions.filter(
    (fn) =>
      (!target || fn.target === target) &&
      [fn.name, fn.url, fn.target, TARGET_LABEL[fn.target]]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );

  return (
    <Page>
      <PageHeader
        eyebrow="Function ledger"
        title="Functions"
        description="JavaScript fetch handlers published directly to Workers or Cloud Run."
        actions={
          <Button onClick={() => onNavigate('/functions/new')}>
            <Plus aria-hidden="true" className="size-4" /> New function
          </Button>
        }
      />
      <div className="flex flex-wrap items-center gap-1">
        <Button
          size="sm"
          variant={target === null ? 'secondary' : 'ghost'}
          aria-pressed={target === null}
          onClick={() => setTarget(null)}
        >
          All {functions.length}
        </Button>
        {FUNCTION_TARGETS.map((t) => (
          <Button
            size="sm"
            key={t}
            variant={target === t ? 'secondary' : 'ghost'}
            aria-pressed={target === t}
            onClick={() => setTarget(t)}
          >
            <TargetIcon adapter={t} />
            {TARGET_LABEL[t]}
          </Button>
        ))}
        <Input
          className="w-full sm:ml-auto sm:max-w-56"
          type="search"
          aria-label="Filter functions"
          placeholder="Search functions…"
          value={query}
          onChange={(e) => setQuery(e.currentTarget.value)}
        />
      </div>
      <DataTable
        columns={COLUMNS}
        rows={shown}
        rowKey={(fn) => fn.id}
        caption="Functions, by name"
        onRowSelect={(fn) => onNavigate(`/functions/${fn.name}`)}
        empty={
          functions.length ? (
            <p className="p-6 text-center text-muted-foreground">
              No matching functions.
            </p>
          ) : (
            <EmptyState
              icon={<Zap />}
              title="No functions exist yet."
              action={
                <Button onClick={() => onNavigate('/functions/new')}>
                  New function
                </Button>
              }
            >
              Write a fetch handler, run it in a sandbox, and deploy it as its
              own public endpoint.
            </EmptyState>
          )
        }
      />
    </Page>
  );
}
