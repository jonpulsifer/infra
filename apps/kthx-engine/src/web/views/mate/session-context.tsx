import {
  Activity,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Cpu,
  GitPullRequest,
  Link2,
  MessageSquare,
  MessagesSquare,
  Server,
  UserRound,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { AppIcon, Octopus } from '../../components/identity.tsx';
import { PullMark } from '../../components/pull-mark.tsx';
import { MessageResponse } from '../../ui/ai-elements/message.tsx';
import { Badge, Dot } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '../../ui/collapsible.tsx';
import { CopyButton } from '../../ui/copy.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import { cn } from '../../ui/utils.ts';
import { toolStatus, turnActivity } from './lib/activity.ts';
import { isRunning, runningModel, type ThreadView } from './lib/events.ts';
import { messageReferences } from './lib/references.ts';
import type { Artifact, Message, Thread, ThreadSnapshot } from './lib/types.ts';
import { ActivityDetails, messageExcerpt } from './messages.tsx';
import { SnapshotSection } from './snapshot-panel.tsx';
import { WorkerDetails } from './turn-header.tsx';

const heading =
  'flex items-center gap-2 text-xs font-semibold [&>svg]:size-3.5 [&>svg]:text-muted-foreground';
const row =
  'flex w-full min-w-0 items-center gap-2.5 px-3 py-2.5 text-left transition-colors hover:bg-muted/60';
const box =
  'divide-y divide-border overflow-hidden rounded-xl border border-border bg-background/40';

function PullRequests({ thread }: { thread: Thread }) {
  const pulls = thread.pullLinks?.filter((url) =>
    /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(url),
  );
  if (!pulls?.length) return null;
  return (
    <section className="space-y-2">
      <h3 className={heading}>
        <GitPullRequest aria-hidden="true" />
        Pull requests{' '}
        <span className="text-muted-foreground">{pulls.length}</span>
      </h3>
      <div className={box}>
        {pulls.map((url) => {
          const state = thread.pullStates?.[url];
          const diff = thread.pullDiffs?.[url];
          const [repo, number] = url
            .slice('https://github.com/'.length)
            .split('/pull/');
          return (
            <div key={url} className="flex items-center pr-2">
              <a
                className={cn(row, 'flex-1')}
                href={url}
                target="_blank"
                rel="noopener noreferrer"
              >
                <PullMark state={state} />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                    <strong className="font-semibold">#{number}</strong>
                    <span className="text-muted-foreground">{repo}</span>
                    <Badge
                      className="capitalize"
                      tone={
                        state === 'merged'
                          ? 'accent'
                          : state === 'open'
                            ? 'success'
                            : state === 'closed'
                              ? 'destructive'
                              : 'idle'
                      }
                    >
                      {state ?? 'Linked'}
                    </Badge>
                  </div>
                  {diff && (
                    <div className="flex flex-wrap items-center gap-x-2 text-muted-foreground tabular-nums">
                      <span>
                        {diff.files} {diff.files === 1 ? 'file' : 'files'}
                      </span>
                      <span className="text-status-live">
                        +{diff.additions}
                      </span>
                      <span className="text-status-failed">
                        −{diff.deletions}
                      </span>
                      {diff.additions + diff.deletions > 0 && (
                        <span
                          aria-hidden="true"
                          className="flex h-1.5 w-16 gap-px overflow-hidden rounded-full"
                        >
                          {diff.additions > 0 && (
                            <span
                              className="bg-status-live"
                              style={{ flex: diff.additions }}
                            />
                          )}
                          {diff.deletions > 0 && (
                            <span
                              className="bg-status-failed"
                              style={{ flex: diff.deletions }}
                            />
                          )}
                        </span>
                      )}
                    </div>
                  )}
                </div>
                <ArrowUpRight
                  aria-hidden="true"
                  className="size-3.5 shrink-0 text-muted-foreground"
                />
              </a>
              <CopyButton value={url} label={`pull request #${number} link`} />
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Resources({
  messages,
  artifacts,
  onPreview,
}: {
  messages: Message[];
  artifacts: readonly Artifact[];
  onPreview: (site: string) => void;
}) {
  const refs = useMemo(() => {
    const all = messages.flatMap((m) => messageReferences(m.text));
    const sites = new Set(artifacts.map((a) => `${a.url.replace(/\/$/, '')}/`));
    return [...new Set(all.map((r) => r.href))]
      .filter((href) => !sites.has(href))
      .reverse();
  }, [messages, artifacts]);
  if (!refs.length && !artifacts.length) return null;
  return (
    <section className="space-y-2">
      <h3 className={heading}>
        <Link2 aria-hidden="true" />
        Sites & references
      </h3>
      <div className={box}>
        {artifacts.map((a) => (
          <button
            type="button"
            key={a.site}
            className={row}
            onClick={() => onPreview(a.site)}
          >
            <AppIcon name={a.site} site className="size-7" />
            <span className="min-w-0 flex-1">
              <strong className="block truncate">{a.title || a.site}</strong>
              <span className="block truncate text-muted-foreground">
                {a.site} · {a.visibility}
              </span>
            </span>
            <Badge tone="idle">v{a.version}</Badge>
            <ChevronRight className="size-4" aria-hidden="true" />
          </button>
        ))}
        {refs.map((href) => (
          <div key={href} className="flex items-center pr-2">
            <a
              className={cn(row, 'flex-1')}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
            >
              <AppIcon name={new URL(href).hostname} site className="size-6" />
              <span className="flex-1 truncate" title={href}>
                {href.slice(8)}
              </span>
              <ArrowUpRight aria-hidden="true" className="size-3.5" />
            </a>
            <CopyButton value={href} label="reference link" />
          </div>
        ))}
      </div>
    </section>
  );
}

function Exchange({
  message,
  onJump,
}: {
  message: Message;
  onJump: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const request = message.role === 'user';
  const label = request ? 'Latest request' : 'Latest reply';
  const long = message.text.length > 360 || message.text.split('\n').length > 5;
  return (
    <div className="space-y-1 px-3 py-2">
      <div className="flex items-center gap-1.5 text-muted-foreground">
        {request ? (
          <UserRound className="size-3.5" aria-hidden="true" />
        ) : (
          <Octopus className="size-4" />
        )}
        <h4 className="font-medium text-foreground">{label}</h4>
        <Timestamp className="ml-auto" at={message.createdAt} />
        <CopyButton label={label.toLowerCase()} value={message.text} />
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          title="Jump to message"
          aria-label={`Jump to ${label.toLowerCase()}`}
          onClick={() => onJump(message.id)}
        >
          <MessageSquare aria-hidden="true" />
        </Button>
      </div>
      {long && !expanded ? (
        <p className="line-clamp-3 text-muted-foreground">
          {messageExcerpt(message.text, 360)}
        </p>
      ) : (
        <MessageResponse className="overflow-x-auto text-[13px] leading-relaxed [&_a]:text-primary">
          {message.text}
        </MessageResponse>
      )}
      {long && (
        <Button
          type="button"
          variant="link"
          size="xs"
          className="px-0"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? 'Show less' : 'Read more'}
        </Button>
      )}
    </div>
  );
}

function Run({ view, reply }: { view: ThreadView; reply?: Message }) {
  const live = isRunning(view);
  const turn = live ? view.turn : reply;
  const tools =
    turn?.tools.filter(
      (tool) =>
        tool.id !== 'sandbox' &&
        tool.id !== 'context' &&
        !tool.id.startsWith('compression:'),
    ) ?? [];
  if (!turn || !tools.length) return null;
  const statuses = tools.map((tool) => toolStatus(tool, live));
  const issues = statuses.filter(
    (status) => status !== 'Done' && status !== 'Running',
  ).length;
  return (
    <Collapsible className="border-t border-border">
      <CollapsibleTrigger className={cn(row, 'group/run flex-wrap')}>
        <Activity aria-hidden="true" className="size-4 text-brand" />
        <span>{live ? 'This run' : 'Last run'}</span>
        <span
          className="flex min-w-14 flex-1 justify-end gap-px"
          aria-hidden="true"
        >
          {tools.slice(-32).map((tool) => {
            const status = toolStatus(tool, live);
            return (
              <span
                key={tool.id}
                title={status}
                className={cn(
                  'h-3 min-w-0 max-w-2 flex-1 rounded-xs',
                  status === 'Done'
                    ? 'bg-status-live/75'
                    : status === 'Running'
                      ? 'bg-status-building motion-safe:animate-pulse'
                      : 'bg-status-failed',
                )}
              />
            );
          })}
        </span>
        <span className="text-muted-foreground">
          {tools.length} {tools.length === 1 ? 'call' : 'calls'}
        </span>
        {issues > 0 && <Badge tone="warning">{issues} to check</Badge>}
        <ChevronDown
          className="size-3.5 group-aria-expanded/run:rotate-180"
          aria-hidden="true"
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="px-3 pb-3">
        <ActivityDetails
          {...turnActivity(tools, turn.steps, turn.text)}
          live={live}
        />
      </CollapsibleContent>
    </Collapsible>
  );
}

export function SessionContext({
  thread,
  view,
  version,
  artifacts,
  snapshots = [],
  onSuspend,
  onCaptureSnapshot,
  onRestoreSnapshot,
  onDeleteSnapshot,
  onPreview,
  onJump,
}: {
  thread: Thread;
  view: ThreadView;
  version?: string | null;
  artifacts: readonly Artifact[];
  snapshots?: readonly ThreadSnapshot[];
  onSuspend?(): Promise<void>;
  onCaptureSnapshot?(label: string | null): Promise<void>;
  onRestoreSnapshot?(snapshotId: string): Promise<void>;
  onDeleteSnapshot?(snapshotId: string): Promise<void>;
  onPreview: (site: string) => void;
  onJump: (id: string) => void;
}) {
  const { messages } = view;
  const newest = useMemo(() => [...messages].reverse(), [messages]);
  const request = newest.find(
    (m) => m.role === 'user' && m.kind !== 'note' && m.text.trim(),
  );
  const reply = newest.find((m) => m.role === 'assistant' && !m.imageName);
  const latestText = newest.find(
    (m) => m.role === 'assistant' && !m.imageName && m.text.trim(),
  );
  const model = runningModel(view) || thread.model;
  const state = view.turn
    ? 'running'
    : view.awaiting && thread.state !== 'running'
      ? 'queued'
      : thread.state;
  const scope = thread.spaceId
    ? `#${thread.spaceId}`
    : thread.visibility === 'household'
      ? 'Household'
      : (thread.memberCount ?? 0) > 1
        ? 'Shared'
        : thread.visibility === 'private'
          ? 'Private'
          : null;
  return (
    <div className="mx-auto max-w-3xl space-y-4 p-3 text-xs [overflow-wrap:anywhere] @sm:p-4">
      <section className="overflow-hidden rounded-xl border border-border bg-linear-to-br from-primary/10 to-transparent">
        <div className="space-y-2.5 p-3">
          <div className="flex items-center gap-2.5">
            <Octopus className="size-8" />
            <div className="min-w-0 flex-1">
              <h2 className="sr-only">Session summary</h2>
              <div className="font-semibold text-sm capitalize">
                {thread.profile || 'Session'}
              </div>
              {model && <p className="text-muted-foreground">{model}</p>}
            </div>
            <Badge
              tone={isRunning(view) ? 'success' : 'idle'}
              className="capitalize"
            >
              <Dot pulse={isRunning(view)} />
              {state}
            </Badge>
          </div>
          <p className="text-[13px] leading-relaxed">
            {thread.summary || thread.title || 'Untitled session'}
          </p>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
            {thread.turns !== undefined && (
              <span className="inline-flex items-center gap-1">
                <MessagesSquare className="size-3.5" aria-hidden="true" />
                {thread.turns} {thread.turns === 1 ? 'turn' : 'turns'}
              </span>
            )}
            <span className="capitalize">
              {thread.source ?? (scope ? `Web · ${scope}` : 'Web')}
            </span>
            <Timestamp className="ml-auto" at={thread.updatedAt} />
          </div>
        </div>
        <Run view={view} reply={reply} />
      </section>
      <PullRequests thread={thread} />
      {(request || latestText) && (
        <section className={box}>
          {request && (
            <Exchange key={request.id} message={request} onJump={onJump} />
          )}
          {latestText && (
            <Exchange
              key={latestText.id}
              message={latestText}
              onJump={onJump}
            />
          )}
        </section>
      )}
      <Resources
        artifacts={artifacts}
        messages={messages}
        onPreview={onPreview}
      />
      {!thread.source && (
        <SnapshotSection
          thread={thread}
          snapshots={snapshots}
          disabled={isRunning(view)}
          onSuspend={onSuspend}
          onCapture={onCaptureSnapshot}
          onRestore={onRestoreSnapshot}
          onDelete={onDeleteSnapshot}
        />
      )}
      <section className="space-y-2">
        <h3 className={heading}>
          <Cpu aria-hidden="true" />
          Runtime
        </h3>
        <dl className={box}>
          {thread.sandbox && (
            <div className="flex flex-wrap items-center gap-2 px-3 py-2">
              <dt className="inline-flex items-center gap-1 text-muted-foreground">
                <Server className="size-3.5" aria-hidden="true" />
                Worker
              </dt>
              <dd className="flex min-w-0 flex-1 basis-40 items-center gap-1">
                <WorkerDetails
                  sandbox={thread.sandbox}
                  workerMetricsUrl={thread.workerMetricsUrl}
                />
              </dd>
            </div>
          )}
          {Object.entries({
            'Engine build': version,
            'Session ID': thread.id,
          }).map(
            ([label, value]) =>
              value && (
                <div
                  className="flex items-center justify-between gap-2 px-3 py-1.5"
                  key={label}
                >
                  <dt className="shrink-0 text-muted-foreground">{label}</dt>
                  <dd className="flex min-w-0 items-center gap-1 font-mono text-[11px]">
                    <span className="truncate" title={value}>
                      {value}
                    </span>
                    <CopyButton value={value} label={label} />
                  </dd>
                </div>
              ),
          )}
        </dl>
      </section>
    </div>
  );
}
