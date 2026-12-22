import { ArrowUpRight, Search, UserRound } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Input } from '../../ui/input.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import { AgentMark } from './agent-mark.tsx';
import {
  checkpointText,
  lifecycleSection,
  timelineOnly,
  toolStatus,
} from './lib/activity.ts';
import type { Message, Thread } from './lib/types.ts';
import { failureNotice, MessageImage, messageExcerpt } from './messages.tsx';

import { noticeStyle } from './turn-header.tsx';

const filters = ['All', 'Requests', 'Issues', 'Images'] as const;

function timelineRows(messages: Message[]) {
  return messages
    .flatMap((m, i) => {
      if (failureNotice(messages[i - 1], m)) return [];
      const next = messages[i + 1];
      const tools = m.tools.filter((t) => t.id !== 'sandbox');
      const problem = tools.find((t) => toolStatus(t, false) !== 'Done');
      const issue =
        m.outcome === 'failed' || m.outcome === 'stopped'
          ? m.outcome
          : problem
            ? toolStatus(problem, false)
            : null;
      const label =
        m.role === 'user'
          ? m.kind === 'note'
            ? 'Note'
            : 'Request'
          : m.role === 'assistant'
            ? 'Reply'
            : (lifecycleSection(m.text) ?? 'Notice');
      const text = [m.text, failureNotice(m, next) && next?.text, m.imageName]
        .filter(Boolean)
        .join(' ');
      return [{ message: m, issue, label, text, tools }];
    })
    .reverse();
}

export function SessionTimeline({
  agent,
  messages,
  threadId,
  hasEarlier,
  loadEarlier,
  onJump,
}: {
  agent?: Pick<Thread, 'sprite' | 'profile'>;
  messages: Message[];
  threadId: string;
  hasEarlier: boolean;
  loadEarlier: () => Promise<void>;
  onJump: (id: string) => void;
}) {
  const [filter, setFilter] = useState<(typeof filters)[number]>('All');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const needle = query.trim().toLowerCase();
  const rows = useMemo(() => timelineRows(messages), [messages]);
  async function earlier() {
    setLoading(true);
    setError(false);
    try {
      await loadEarlier();
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }
  const matches = rows
    .filter(
      ({ message, issue, label }) =>
        filter === 'All' ||
        (filter === 'Issues' && issue) ||
        (filter === 'Requests' && label === 'Request') ||
        (filter === 'Images' && message.imageName),
    )
    .flatMap(({ message, label, text, tools, issue }) => {
      const hit = [text, ...tools.map((t) => t.title)].find((s) =>
        s.toLowerCase().includes(needle),
      );
      if (hit === undefined) return [];
      const start = Math.max(0, hit.toLowerCase().indexOf(needle) - 48);
      const snippet = needle
        ? hit.slice(start, start + 240)
        : messageExcerpt(hit, 240);
      const { Icon, tone } = noticeStyle(
        message.role === 'notice' ? message.text : '',
      );
      return (
        <button
          key={message.id}
          type="button"
          className="group flex w-full items-start gap-2.5 px-2 py-2.5 text-left enabled:hover:bg-muted [&:disabled>svg]:hidden"
          disabled={message.role === 'notice' && timelineOnly(message.text)}
          onClick={() => onJump(message.id)}
        >
          <span className="mt-0.5 text-muted-foreground">
            {message.role === 'assistant' ? (
              <AgentMark
                name={agent?.profile}
                sprite={agent?.sprite}
                still
                className="size-4"
              />
            ) : message.role === 'notice' ? (
              <Icon aria-hidden="true" className={`size-4 ${tone}`} />
            ) : (
              <UserRound aria-hidden="true" className="size-4" />
            )}
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="flex flex-wrap items-center gap-1.5">
              <strong className="font-medium">{label}</strong>
              {message.authorName && (
                <span className="truncate text-muted-foreground">
                  {message.authorName}
                </span>
              )}
              {issue && (
                <Badge tone="warning" className="capitalize">
                  {issue}
                </Badge>
              )}
              {tools.length > 0 && (
                <span className="text-muted-foreground">
                  {tools.length} {tools.length === 1 ? 'call' : 'calls'}
                </span>
              )}
              <Timestamp
                at={message.createdAt}
                className="ml-auto text-muted-foreground"
              />
            </span>
            {message.imageName && (
              <MessageImage message={message} threadId={threadId} thumbnail />
            )}
            <span className="line-clamp-2 text-[13px] leading-relaxed text-muted-foreground [overflow-wrap:anywhere] group-hover:text-foreground">
              {start > 0 && '…'}
              {message.role === 'notice' ? checkpointText(snippet) : snippet}
            </span>
          </span>
          <ArrowUpRight
            className="size-3.5 shrink-0 text-muted-foreground group-hover:text-primary"
            aria-hidden="true"
          />
        </button>
      );
    });
  return (
    <div className="mx-auto max-w-3xl px-2 pb-4 text-xs">
      <div className="sticky top-0 z-10 space-y-2 border-b border-border bg-card px-1 py-3">
        <div className="relative">
          <Search
            className="absolute left-2.5 top-2 size-4 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            type="search"
            aria-label="Search loaded messages and tools"
            placeholder="Search messages and tools…"
            className="pl-8"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {filters.map((name) => (
            <Button
              key={name}
              type="button"
              size="xs"
              variant={filter === name ? 'secondary' : 'ghost'}
              aria-pressed={filter === name}
              onClick={() => setFilter(name)}
            >
              {name}
            </Button>
          ))}
        </div>
        <p className="text-muted-foreground" role="status">
          {matches.length} of {rows.length} loaded · Newest first
        </p>
      </div>
      <div className="divide-y divide-border">{matches}</div>
      {!matches.length && (
        <p className="py-6 text-center text-muted-foreground">
          {rows.length ? 'No matches in loaded messages.' : 'No messages yet.'}
        </p>
      )}
      {error && <p role="alert">Could not load earlier messages.</p>}
      {hasEarlier && (
        <Button
          disabled={loading}
          className="mt-2 w-full"
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void earlier()}
        >
          {loading ? 'Loading…' : 'Load earlier messages'}
        </Button>
      )}
    </div>
  );
}
