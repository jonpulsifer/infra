import { Star } from 'lucide-react';
import { useState } from 'react';
import { PullMark } from '../../components/pull-mark.tsx';
import { SessionDot, sessionStatusWord } from '../../components/status.tsx';
import { Button } from '../../ui/button.tsx';
import { EmptyState } from '../../ui/empty-state.tsx';
import { ErrorState } from '../../ui/error-state.tsx';
import { Input } from '../../ui/input.tsx';
import { Page, PageHeader } from '../../ui/page.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import { AgentMark } from './agent-mark.tsx';
import { useSessionSnapshot } from './lib/sessions-store.ts';
import type { Thread } from './lib/types.ts';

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

function pullLabel(url: string): string {
  return url.replace('https://github.com/', '').replace('/pull/', '#');
}

export function SessionsScreen({ onNavigate }: Navigate) {
  const { threads, web, external } = useSessionSnapshot();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'active' | 'archived' | 'favourites'>(
    'active',
  );
  const term = query.trim().toLowerCase();
  const matches = threads
    .filter((thread) =>
      filter === 'favourites'
        ? thread.favourite
        : Boolean(thread.archived) === (filter === 'archived'),
    )
    .filter((thread) =>
      [
        sessionTitle(thread),
        thread.summary,
        thread.profile,
        sessionSource(thread),
        thread.spaceId,
        ...(thread.pullLinks ?? []).flatMap((url) => [url, pullLabel(url)]),
      ].some((field) => field?.toLowerCase().includes(term)),
    )
    .sort(
      (a, b) =>
        Number(Boolean(b.favourite)) - Number(Boolean(a.favourite)) ||
        b.updatedAt.localeCompare(a.updatedAt),
    );
  const loading = web === 'loading' || external === 'loading';
  const failed = [
    web === 'failed' && 'web',
    external === 'failed' && 'Slack and Discord',
  ].filter(Boolean);

  return (
    <Page width="reading">
      <PageHeader
        eyebrow="Crew"
        title="Sessions"
        actions={<Button onClick={() => onNavigate('/mate')}>New chat</Button>}
      />
      {web === 'refused' ? (
        <ErrorState
          title="Household sign-in required"
          message="Only registered Crew users can list sessions."
        />
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              aria-pressed={filter === 'archived'}
              onClick={() =>
                setFilter(filter === 'archived' ? 'active' : 'archived')
              }
            >
              Archived sessions
            </Button>
            <Button
              variant="outline"
              aria-pressed={filter === 'favourites'}
              onClick={() =>
                setFilter(filter === 'favourites' ? 'active' : 'favourites')
              }
            >
              Favourites
            </Button>
          </div>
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
            <SessionList
              label="Crew sessions"
              threads={matches}
              onNavigate={onNavigate}
            />
          ) : !loading && failed.length === 0 ? (
            <EmptyState
              title={
                term
                  ? 'No matching sessions'
                  : filter === 'favourites'
                    ? 'No favourite sessions'
                    : filter === 'archived'
                      ? 'No archived sessions'
                      : 'No sessions yet'
              }
            />
          ) : null}
        </>
      )}
    </Page>
  );
}

export function SessionList({
  label,
  scheduleTitles,
  threads,
  onNavigate,
}: Navigate & {
  readonly label: string;
  readonly scheduleTitles?: ReadonlyMap<string, string>;
  readonly threads: readonly Thread[];
}) {
  return (
    <ul
      aria-label={label}
      className="divide-y divide-border overflow-hidden rounded-xl border border-border"
    >
      {threads.map((thread) => (
        <li key={thread.id}>
          <button
            type="button"
            className="flex w-full min-w-0 items-center gap-3 px-3 py-2 text-left hover:bg-muted/60 focus-visible:-outline-offset-2"
            onClick={() => onNavigate(sessionHref(thread))}
          >
            <span className="relative shrink-0">
              <AgentMark
                name={thread.profile}
                sprite={thread.sprite}
                pose={
                  thread.state === 'queued'
                    ? 'wait'
                    : thread.state === 'running'
                      ? 'work'
                      : 'idle'
                }
                still={thread.state !== 'queued' && thread.state !== 'running'}
              />
              {!scheduleTitles && (
                <SessionDot
                  thread={thread}
                  className="absolute right-0 bottom-0 rounded-full ring-2 ring-background"
                />
              )}
            </span>
            <span className="min-w-0 flex-1 text-xs">
              {thread.automationId &&
                scheduleTitles?.has(thread.automationId) &&
                scheduleTitles.get(thread.automationId) !==
                  sessionTitle(thread) && (
                  <span className="block truncate font-medium text-primary">
                    {scheduleTitles.get(thread.automationId)}
                  </span>
                )}
              <span className="flex items-center gap-1 font-medium">
                {thread.favourite && (
                  <Star
                    aria-label="Favourite"
                    className="size-3 shrink-0 fill-current"
                  />
                )}
                <span className="truncate">{sessionTitle(thread)}</span>
              </span>
              {scheduleTitles && thread.summary && (
                <span className="block truncate text-muted-foreground">
                  {thread.summary}
                </span>
              )}
              <span className="block truncate text-muted-foreground">
                {sessionSource(thread)} · {thread.profile} ·{' '}
                {scheduleTitles && thread.state === 'idle'
                  ? 'Idle'
                  : sessionStatusWord(thread)}
                {thread.spaceId && ` · #${thread.spaceId}`}
              </span>
            </span>
            <Timestamp
              at={thread.updatedAt}
              className="text-right text-xs text-muted-foreground"
            />
          </button>
          {thread.pullLinks?.length ? (
            <div className="flex flex-wrap gap-x-4 gap-y-1 px-3 pb-2 pl-15">
              {thread.pullLinks.map((url) => (
                <a
                  key={url}
                  className="inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground hover:underline"
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                >
                  <PullMark state={thread.pullStates?.[url]} />
                  <span className="break-all">{pullLabel(url)}</span>
                </a>
              ))}
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
