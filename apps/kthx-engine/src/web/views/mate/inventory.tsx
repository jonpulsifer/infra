import { useState } from 'react';
import { SessionDot, sessionStatusWord } from '../../components/status.tsx';
import { usePoll } from '../../poll.ts';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { EmptyState } from '../../ui/empty-state.tsx';
import { ErrorState } from '../../ui/error-state.tsx';
import { Input } from '../../ui/input.tsx';
import { Page, PageHeader } from '../../ui/page.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import { ApiError, api } from './lib/api.ts';
import { useSessionSnapshot } from './lib/sessions-store.ts';
import type { SandboxInventoryItem, Thread } from './lib/types.ts';

type Navigate = { readonly onNavigate: (path: string) => void };

function sessionHref(thread: Thread): string {
  return `/mate/${encodeURIComponent(thread.id)}`;
}

function sessionTitle(thread: Thread): string {
  return thread.title || 'Untitled session';
}

function sessionSource(thread: Thread): string {
  if (thread.source === 'discord') return 'Discord';
  if (thread.source === 'slack') return 'Slack';
  return 'Web';
}

export function SessionsScreen({ onNavigate }: Navigate) {
  const { threads, web, external } = useSessionSnapshot();
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const matches = threads
    .filter((thread) =>
      [
        sessionTitle(thread),
        thread.summary,
        thread.profile,
        sessionSource(thread),
        thread.spaceId,
      ].some((field) => field?.toLowerCase().includes(term)),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const loading = web === 'loading' || external === 'loading';
  const failed = [
    web === 'failed' && 'web',
    external === 'failed' && 'Slack and Discord',
  ].filter(Boolean);

  return (
    <Page width="reading">
      <PageHeader
        eyebrow="Mate"
        title="Sessions"
        description="Browse conversations you can access, including closed sessions and automation."
        actions={<Button onClick={() => onNavigate('/mate')}>New chat</Button>}
      />
      {web === 'refused' ? (
        <ErrorState
          title="Household sign-in required"
          message="Only registered Mate users can list sessions."
        />
      ) : (
        <>
          <Input
            type="search"
            aria-label="Search sessions"
            placeholder="Search sessions…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {failed.length > 0 && (
            <p role="alert" className="text-sm text-muted-foreground">
              Could not refresh {failed.join(', ')} sessions. Retrying…
            </p>
          )}
          {loading && (
            <p role="status" className="text-sm text-muted-foreground">
              Loading sessions…
            </p>
          )}
          {matches.length > 0 ? (
            <ul
              aria-label="Mate sessions"
              className="divide-y divide-border overflow-hidden rounded-xl border border-border"
            >
              {matches.map((thread) => (
                <li key={thread.id}>
                  <button
                    type="button"
                    className="flex w-full min-w-0 items-center gap-3 px-4 py-3 text-left hover:bg-muted/60 focus-visible:-outline-offset-2"
                    onClick={() => onNavigate(sessionHref(thread))}
                  >
                    <SessionDot thread={thread} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">
                        {sessionTitle(thread)}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {sessionSource(thread)} · {thread.profile} ·{' '}
                        {sessionStatusWord(thread)}
                        {thread.spaceId && ` · #${thread.spaceId}`}
                      </span>
                    </span>
                    <Timestamp
                      at={thread.updatedAt}
                      className="text-right text-xs text-muted-foreground"
                    />
                  </button>
                </li>
              ))}
            </ul>
          ) : !loading && failed.length === 0 ? (
            <EmptyState
              title={term ? 'No matching sessions' : 'No sessions yet'}
            />
          ) : null}
        </>
      )}
    </Page>
  );
}

type Inventory =
  | { readonly kind: 'loading' }
  | { readonly kind: 'refused' }
  | { readonly kind: 'failed' }
  | {
      readonly kind: 'ready';
      readonly sandboxes: readonly SandboxInventoryItem[];
    };

export function SandboxesScreen({ onNavigate }: Navigate) {
  const { threads } = useSessionSnapshot();
  const [inventory, setInventory] = useState<Inventory>({ kind: 'loading' });
  const refused = inventory.kind === 'refused';
  usePoll(
    async (signal) => {
      if (refused) return;
      try {
        const { sandboxes } = await api.sandboxInventory();
        if (!signal.aborted) setInventory({ kind: 'ready', sandboxes });
      } catch (error) {
        if (!signal.aborted) {
          setInventory({
            kind:
              error instanceof ApiError && error.status === 403
                ? 'refused'
                : 'failed',
          });
        }
      }
    },
    refused ? null : 5_000,
  );

  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const sandboxes =
    inventory.kind === 'ready'
      ? [...inventory.sandboxes].sort(
          (a, b) =>
            Number(a.threadId === null) - Number(b.threadId === null) ||
            a.name.localeCompare(b.name),
        )
      : null;
  const ready = sandboxes?.filter((item) => item.ready).length ?? 0;

  return (
    <Page width="reading">
      <PageHeader
        eyebrow="Mate"
        title="Sandboxes"
        description="Live inventory of session sandboxes and warm spares. A ready sandbox can be idle between turns."
      />
      {inventory.kind === 'loading' && (
        <p role="status" className="text-sm text-muted-foreground">
          Loading sandboxes…
        </p>
      )}
      {inventory.kind === 'refused' && (
        <ErrorState
          title="Mate admin access required"
          message="Only Mate admins can see the sandbox inventory."
        />
      )}
      {inventory.kind === 'failed' && (
        <p role="alert" className="text-sm text-muted-foreground">
          Could not load the sandbox inventory. Retrying…
        </p>
      )}
      {sandboxes &&
        (sandboxes.length === 0 ? (
          <EmptyState title="No sandboxes" />
        ) : (
          <>
            <p className="text-sm text-muted-foreground">
              {ready} ready · {sandboxes.length - ready} not ready
            </p>
            <ul
              aria-label="Mate sandboxes"
              className="divide-y divide-border overflow-hidden rounded-xl border border-border"
            >
              {sandboxes.map((item) => {
                const thread =
                  item.threadId === null ? undefined : byId.get(item.threadId);
                return (
                  <li
                    key={item.name}
                    className="flex items-start justify-between gap-3 px-4 py-3"
                  >
                    <div className="min-w-0">
                      <p className="break-all font-mono text-sm">{item.name}</p>
                      <p className="text-xs text-muted-foreground">
                        {item.profile} · {item.runtime} ·{' '}
                        {item.threadId === null
                          ? 'Warm spare'
                          : 'Session sandbox'}
                      </p>
                      {thread && (
                        <Button
                          variant="link"
                          size="sm"
                          className="max-w-full px-0"
                          onClick={() => onNavigate(sessionHref(thread))}
                        >
                          <span className="truncate">
                            {sessionTitle(thread)}
                          </span>
                        </Button>
                      )}
                    </div>
                    <Badge variant="outline">
                      {item.ready ? 'Ready' : 'Not ready'}
                    </Badge>
                  </li>
                );
              })}
            </ul>
          </>
        ))}
    </Page>
  );
}
