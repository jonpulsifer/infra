import {
  Activity,
  AlarmClockOff,
  BellRing,
  Brain,
  Check,
  ChevronDown,
  CircleAlert,
  Copy,
  ExternalLink,
  Hourglass,
  PanelRightOpen,
  Server,
  Sparkles,
} from 'lucide-react';
import { useState } from 'react';
import { Octopus } from '../../components/identity.tsx';
import {
  Checkpoint,
  CheckpointIcon,
} from '../../ui/ai-elements/checkpoint.tsx';
import {
  Confirmation,
  ConfirmationAction,
  ConfirmationActions,
  ConfirmationDescription,
  ConfirmationTitle,
} from '../../ui/ai-elements/confirmation.tsx';
import {
  ConversationEmptyState,
  ConversationItem,
} from '../../ui/ai-elements/conversation.tsx';
import {
  Message as AIMessage,
  MessageAction,
  MessageActions,
  MessageContent,
  MessageResponse,
  MessageToolbar,
} from '../../ui/ai-elements/message.tsx';
import {
  Source,
  Sources,
  SourcesContent,
  SourcesTrigger,
} from '../../ui/ai-elements/sources.tsx';
import { Alert, AlertDescription } from '../../ui/alert.tsx';
import { Badge, Dot } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { CodeBlock, CodeBlockContent } from '../../ui/code-block.tsx';
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from '../../ui/item.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '../../ui/trace.tsx';
import { cn } from '../../ui/utils.ts';
import {
  activityTitle,
  checkpointText,
  completedAction,
  idleCheckpoint,
  lifecycleSection,
  toolStatus,
  turnActivity,
  wakeCopy,
} from './lib/activity.ts';
import type { LiveTurn, ThreadView } from './lib/events.ts';
import { messageReferences } from './lib/references.ts';
import type { Artifact, Message, Outcome, ToolCall } from './lib/types.ts';
import {
  IdleCheckpoint,
  ModelByline,
  SandboxCheckpoint,
  type Worker,
} from './turn-header.tsx';

function InkWave() {
  return (
    <span className="ink-wave" aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}

function TurnPulse({ label }: { label: string }) {
  return (
    <div
      role="status"
      className="flex min-h-6 items-center gap-2 text-sm text-primary [overflow-wrap:anywhere]"
    >
      <InkWave />
      {label || <span className="sr-only">Writing reply</span>}
    </div>
  );
}

function TurnProgress({ status, text, steps, tools }: LiveTurn) {
  if (status && !/^(working|thinking)(…|\.\.\.)?$/i.test(status)) {
    return tools.some((tool) => status === `${tool.title}…`) ? null : (
      <TurnPulse label={status} />
    );
  }
  if (tools.some((tool) => tool.state === 'in_progress')) return null;
  if (text) return <TurnPulse label="" />;
  return (
    <TurnPulse
      label={
        steps.length || tools.length || status
          ? 'Connecting the dots'
          : 'Inky’s on it'
      }
    />
  );
}

function SubagentTraceCard({
  call,
  onInspectSubagent,
}: {
  readonly call: ToolCall;
  readonly onInspectSubagent?: (subagentId: string) => void;
}) {
  const sub = call.subagent;
  if (!sub) return null;
  const tone =
    sub.status === 'done' || sub.status === 'idle'
      ? 'success'
      : sub.status === 'failed'
        ? 'destructive'
        : sub.status === 'aborted'
          ? 'warning'
          : 'accent';
  return (
    <div className="rounded-md border border-border bg-card/70 px-2.5 py-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={tone}>{sub.status}</Badge>
          {sub.model && <Badge tone="idle">{sub.model}</Badge>}
          {sub.branch && <Badge tone="idle">{sub.branch}</Badge>}
          {sub.isolation === 'ephemeral-sandbox' && (
            <Badge tone="idle">ephemeral</Badge>
          )}
        </div>
        {onInspectSubagent && (
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => onInspectSubagent(sub.id)}
          >
            Inspect
          </Button>
        )}
      </div>
      {sub.status === 'running' && sub.currentTool && (
        <p className="mt-1 font-mono text-[11px] text-muted-foreground">
          {sub.currentTool}
        </p>
      )}
      {sub.summary && (
        <p className="mt-1 whitespace-pre-wrap text-foreground">
          {sub.summary}
        </p>
      )}
      <p className="mt-1 font-mono text-[11px] text-muted-foreground">
        turns {sub.turns ?? 0} · tools {sub.toolCount ?? 0}
        {typeof sub.costUsd === 'number' ? ` · $${sub.costUsd.toFixed(4)}` : ''}
      </p>
    </div>
  );
}

function ToolActivity({
  action,
  calls,
  live,
  onInspectSubagent,
}: {
  readonly action: string;
  readonly calls: readonly ToolCall[];
  readonly live: boolean;
  readonly onInspectSubagent?: (subagentId: string) => void;
}) {
  const first = calls[0];
  if (!first) return null;
  const status = toolStatus(first, live);
  const grouped = calls.length > 1;
  const summary = status === 'Done' && completedAction(action, calls.length);
  const hasDetails =
    grouped ||
    first.title !== action ||
    Boolean(first.diagnostic) ||
    calls.some((call) => Boolean(call.subagent));
  const line = (
    <TraceLine
      status={
        status === 'Running'
          ? 'running'
          : status === 'Done'
            ? undefined
            : 'error'
      }
      className={cn('flex-wrap', live && 'motion-safe:animate-rise')}
    >
      <TraceIcon>
        {status === 'Running' ? (
          <InkWave />
        ) : status === 'Done' ? (
          <Check className="text-status-live" />
        ) : (
          <CircleAlert />
        )}
      </TraceIcon>
      <TraceTitle className="whitespace-normal [overflow-wrap:anywhere]">
        {summary || action}
      </TraceTitle>
      {!summary && (
        <TraceDescription>
          {grouped ? `${calls.length} calls · ` : ''}
          {status}
        </TraceDescription>
      )}
    </TraceLine>
  );
  if (!hasDetails) return line;
  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="flex flex-col gap-1.5">
        {calls.map((call) => (
          <div key={call.id} className="flex min-w-0 flex-col gap-1">
            {call.subagent ? (
              <SubagentTraceCard
                call={call}
                onInspectSubagent={onInspectSubagent}
              />
            ) : call.title.startsWith('$ ') ? (
              <CodeBlock size="sm">
                <CodeBlockContent wrap>{call.title}</CodeBlockContent>
              </CodeBlock>
            ) : (
              (grouped || call.title !== action) && (
                <p className="font-mono text-xs [overflow-wrap:anywhere]">
                  {call.title}
                </p>
              )
            )}
            {call.diagnostic && (
              <p className="text-sm text-destructive">{call.diagnostic}</p>
            )}
          </div>
        ))}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

function AgentActivity({
  entries,
  tools,
  live,
  onInspectSubagent,
}: {
  readonly entries: ReturnType<typeof turnActivity>['entries'];
  readonly tools: readonly ToolCall[];
  readonly live: boolean;
  readonly onInspectSubagent?: (subagentId: string) => void;
}) {
  if (!entries.length) return null;
  const counts = new Map<ReturnType<typeof toolStatus>, number>();
  for (const tool of tools) {
    const status = toolStatus(tool, live);
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }
  const needsAttention = [...counts.keys()].some(
    (status) => status !== 'Done' && status !== 'Running',
  );
  return (
    <Trace>
      <TraceCollapsible
        key={String(needsAttention)}
        defaultOpen={needsAttention}
      >
        <TraceCollapsibleTrigger>
          <TraceLine
            status={live ? 'running' : needsAttention ? 'error' : undefined}
            className="flex-wrap"
          >
            <TraceIcon>
              {counts.has('Running') ? <InkWave /> : <Activity />}
            </TraceIcon>
            <TraceTitle
              aria-live="polite"
              className="line-clamp-2 whitespace-normal [overflow-wrap:anywhere]"
            >
              {activityTitle(entries, live)}
            </TraceTitle>
            {(
              [
                ['Done', 'done', 'success'],
                ['Running', 'running', 'accent'],
                ['Failed', 'failed', 'destructive'],
                ['Interrupted — effects unknown', 'interrupted', 'destructive'],
                ['Outcome unknown', 'unknown', 'warning'],
              ] as const
            ).map(([status, label, tone]) => {
              if (
                status === 'Done' &&
                !counts.has('Running') &&
                !needsAttention &&
                tools.length > 1
              )
                return null;
              const count = counts.get(status);
              return count ? (
                <Badge key={status} tone={tone}>
                  {count} {label}
                </Badge>
              ) : null;
            })}
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <ActivityDetails
            entries={entries}
            live={live}
            onInspectSubagent={onInspectSubagent}
          />
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

export function ActivityDetails({
  entries,
  models = [],
  live,
  onInspectSubagent,
}: {
  entries: ReturnType<typeof turnActivity>['entries'];
  models?: readonly string[];
  live: boolean;
  onInspectSubagent?: (subagentId: string) => void;
}) {
  return (
    <Trace>
      {entries.map((entry) =>
        entry.kind === 'update' ? (
          <TraceLine
            key={`step:${entry.index}`}
            className={live ? 'motion-safe:animate-rise' : undefined}
          >
            <TraceIcon>
              <Dot hollow />
            </TraceIcon>
            <TraceTitle className="whitespace-normal text-foreground [overflow-wrap:anywhere]">
              {entry.text}
            </TraceTitle>
          </TraceLine>
        ) : (
          <ToolActivity
            key={`tool:${entry.calls[0]?.id}`}
            action={entry.action}
            calls={entry.calls}
            live={live}
            onInspectSubagent={onInspectSubagent}
          />
        ),
      )}
      {models.length > 0 && (
        <TraceCollapsible>
          <TraceCollapsibleTrigger>
            <TraceLine>
              <TraceIcon>
                <Brain />
              </TraceIcon>
              <TraceTitle>Model details</TraceTitle>
            </TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent className="font-mono text-xs">
            {models.join(' → ')}
          </TraceCollapsibleContent>
        </TraceCollapsible>
      )}
    </Trace>
  );
}

function ReferenceChips({
  text,
  artifacts,
  onOpenArtifact,
}: {
  readonly text: string;
  readonly artifacts?: readonly Artifact[];
  readonly onOpenArtifact?: (site: string) => void;
}) {
  const refs = messageReferences(text);
  if (refs.length === 0) return null;
  const kthxRefs = refs.filter((ref) => ref.provider === 'kthx');
  const otherRefs = refs.filter((ref) => ref.provider !== 'kthx');
  return (
    <div className="mt-1 space-y-2">
      {kthxRefs.map((ref) => {
        const bound = artifacts?.find((a) => a.site === ref.label);
        return (
          <Item key={ref.href} variant="outline" size="sm">
            <ItemContent>
              <ItemTitle>
                <span>{bound?.title || ref.label}</span>
                {bound && <Badge tone="idle">v{bound.version}</Badge>}
                {bound && (
                  <Badge
                    tone={
                      bound.visibility === 'public'
                        ? 'success'
                        : bound.visibility === 'unlisted'
                          ? 'accent'
                          : 'idle'
                    }
                  >
                    {bound.visibility}
                  </Badge>
                )}
              </ItemTitle>
              <ItemDescription className="font-mono text-xs">
                {bound?.url ?? ref.href}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              {onOpenArtifact && (
                <Button
                  type="button"
                  size="xs"
                  variant="default"
                  onClick={() => onOpenArtifact(ref.label)}
                >
                  <PanelRightOpen aria-hidden="true" />
                  Open in Workbench
                </Button>
              )}
              <Button asChild size="icon-xs" variant="outline">
                <a
                  href={bound?.url ?? ref.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`Open ${bound?.title || ref.label}`}
                >
                  <ExternalLink aria-hidden="true" />
                </a>
              </Button>
            </ItemActions>
          </Item>
        );
      })}
      {otherRefs.length > 0 && (
        <Sources defaultOpen>
          <SourcesTrigger count={otherRefs.length} />
          <SourcesContent>
            {otherRefs.map((ref) => (
              <Source
                key={ref.href}
                href={ref.href}
                title={`${ref.provider}: ${ref.label}`}
              />
            ))}
          </SourcesContent>
        </Sources>
      )}
    </div>
  );
}

function OutcomeBadge({ outcome }: { readonly outcome: Outcome | null }) {
  if (outcome === 'stopped') {
    return (
      <div className="mt-1">
        <Badge tone="warning">Stopped</Badge>
      </div>
    );
  }
  return null;
}

function CopyTextAction({ text }: { readonly text: string }) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {}
  };

  return (
    <MessageAction
      label={copied ? 'Copied response' : 'Copy response'}
      tooltip={copied ? 'Copied' : 'Copy'}
      onClick={() => void copy()}
    >
      {copied ? (
        <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" />
      ) : (
        <Copy className="size-3.5" />
      )}
    </MessageAction>
  );
}

export function MessageImage({
  message,
  threadId,
  thumbnail = false,
}: {
  readonly message: Message;
  readonly threadId: string | null;
  readonly thumbnail?: boolean;
}) {
  if (!message.imageName) return null;
  return (
    <span className="flex flex-col gap-1.5">
      {threadId && (
        <img
          src={`/api/mate/threads/${encodeURIComponent(threadId)}/images/${encodeURIComponent(message.id)}`}
          alt={message.imageName}
          loading="lazy"
          className={
            thumbnail
              ? 'h-20 max-w-full rounded-md object-contain object-left'
              : 'max-h-72 max-w-full rounded-md object-contain'
          }
        />
      )}
      {!thumbnail && <Badge tone="accent">{message.imageName}</Badge>}
    </span>
  );
}

function UserBubble({
  message,
  threadId,
  showAuthor = false,
}: {
  readonly message: Message;
  readonly threadId: string | null;
  readonly showAuthor?: boolean;
}) {
  const speaker = message.authorName || message.author;
  const isNote = message.kind === 'note';
  return (
    <AIMessage from="user">
      <MessageContent from="user">
        {((showAuthor && speaker) || isNote) && (
          <div className="flex flex-wrap items-center gap-1.5 font-mono text-xs text-muted-foreground">
            {showAuthor && speaker && (
              <span className="font-semibold text-foreground">{speaker}</span>
            )}
            {isNote && <Badge tone="idle">Note</Badge>}
          </div>
        )}
        <MessageImage message={message} threadId={threadId} />
        {message.text && (
          <p className="whitespace-pre-wrap break-words leading-6">
            {message.text}
          </p>
        )}
        <ReferenceChips text={message.text} />
      </MessageContent>
    </AIMessage>
  );
}

function AssistantTurn({
  worker,
  inspect,
  onRetry,
  turn,
  text = turn.text,
  artifacts,
  onOpenArtifact,
  onInspectSubagent,
}: {
  readonly turn: LiveTurn | Message;
  readonly onRetry?: () => void;
  readonly worker?: Worker;
  readonly inspect: boolean;
  readonly text?: string;
  readonly artifacts?: readonly Artifact[];
  readonly onOpenArtifact?: (site: string) => void;
  readonly onInspectSubagent?: (subagentId: string) => void;
}) {
  const { steps, tools } = turn;
  const live = 'status' in turn;
  const outcome = live ? null : turn.outcome;
  const sandbox = tools.find((tool) => tool.id === 'sandbox');
  const actions = tools.filter((tool) => tool.id !== 'sandbox');
  const { entries, models } = turnActivity(actions, steps, text);
  return (
    <AIMessage
      from="assistant"
      className={cn(
        'relative max-w-3xl flex-col sm:pl-9',
        live && !models.length && 'pl-9',
      )}
    >
      {!models.length && (
        <Octopus
          className={cn(
            'absolute left-0 top-0 size-6',
            live ? 'ink-swim' : 'hidden sm:block',
          )}
        />
      )}
      {(models.length > 0 || sandbox) && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <ModelByline models={models} live={live} />
          {sandbox && (
            <SandboxCheckpoint tool={sandbox} live={live} worker={worker} />
          )}
        </div>
      )}
      <AgentActivity
        tools={actions}
        entries={entries}
        live={live}
        onInspectSubagent={onInspectSubagent}
      />
      {outcome === 'failed' ? (
        <Confirmation variant="destructive">
          <ConfirmationTitle>This turn failed</ConfirmationTitle>
          {text &&
            text.trim().replace(/[.!]$/, '').toLowerCase() !==
              'this turn failed' && (
              <ConfirmationDescription>
                <MessageResponse>{text}</MessageResponse>
              </ConfirmationDescription>
            )}
          {onRetry && (
            <ConfirmationActions>
              <ConfirmationAction onClick={onRetry}>Retry</ConfirmationAction>
            </ConfirmationActions>
          )}
        </Confirmation>
      ) : text ? (
        <MessageContent from="assistant">
          <MessageResponse>{text}</MessageResponse>
        </MessageContent>
      ) : null}
      {text && (
        <ReferenceChips
          text={text}
          artifacts={artifacts}
          onOpenArtifact={onOpenArtifact}
        />
      )}
      {live && <TurnProgress {...turn} />}
      {text && !live ? (
        <MessageToolbar>
          <MessageActions>
            <CopyTextAction text={text} />
          </MessageActions>
        </MessageToolbar>
      ) : null}
      {inspect && (
        <details className="max-w-full text-xs text-muted-foreground">
          <summary className="cursor-pointer font-mono">
            agent.turn · inspect transcript data
          </summary>
          <pre className="overflow-auto whitespace-pre-wrap break-all">
            {JSON.stringify(
              {
                status: live ? turn.status : null,
                outcome,
                text,
                steps,
                'agent.toolcall': tools,
              },
              null,
              2,
            )}
          </pre>
        </details>
      )}
      <OutcomeBadge outcome={outcome} />
    </AIMessage>
  );
}

function NoticeRow({ message }: { readonly message: Message }) {
  const idle = idleCheckpoint(message.text);
  if (idle) return <IdleCheckpoint {...idle} at={message.createdAt} />;
  const section = lifecycleSection(message.text);
  if (section === 'Wake timer') {
    const { summary, detail } = wakeCopy(message.text);
    const started =
      summary.startsWith('Follow-up started') ||
      summary === 'Scheduled follow-up started';
    const cancelled = summary === 'Wake cancelled';
    const Icon = cancelled ? AlarmClockOff : started ? BellRing : Hourglass;
    const label = (
      <span className="inline-flex max-w-full items-center gap-2 px-2 py-1">
        <span
          className={cn(
            'grid size-6 shrink-0 place-items-center rounded-full',
            cancelled ? 'bg-secondary' : 'bg-primary/10 text-primary',
          )}
        >
          <Icon aria-hidden="true" className="size-3.5" />
        </span>
        <span className="min-w-0 text-left font-medium text-foreground [overflow-wrap:anywhere]">
          {summary}
        </span>
        <Timestamp
          at={message.createdAt}
          className="shrink-0 font-mono text-[11px]"
        />
        {detail && (
          <ChevronDown
            aria-hidden="true"
            className="size-3.5 shrink-0 motion-safe:transition-transform group-open/wake:rotate-180"
          />
        )}
      </span>
    );
    return (
      <Checkpoint>
        {detail ? (
          <details className="group/wake min-w-0 rounded-2xl border border-transparent open:border-primary/20 open:bg-primary/5">
            <summary className="flex cursor-pointer justify-center rounded-2xl hover:bg-primary/10 focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
              {label}
            </summary>
            <p className="mx-3 border-t border-primary/15 py-2 text-left leading-relaxed whitespace-pre-line [overflow-wrap:anywhere]">
              {detail}
            </p>
          </details>
        ) : (
          label
        )}
      </Checkpoint>
    );
  }
  if (section)
    return (
      <section aria-label={section} className="w-full">
        <Checkpoint>
          <CheckpointIcon>
            {message.text.startsWith('🔄') ? (
              <Brain aria-hidden="true" className="size-3.5" />
            ) : (
              <Server aria-hidden="true" className="size-3.5" />
            )}
          </CheckpointIcon>
          <span className="shrink-0 font-medium text-foreground">
            {section}
          </span>
          <span className="min-w-0 whitespace-pre-line [overflow-wrap:anywhere]">
            {checkpointText(message.text)}
          </span>
        </Checkpoint>
      </section>
    );
  return (
    <Checkpoint role="note">
      <CheckpointIcon />
      <span className="min-w-0 whitespace-pre-line [overflow-wrap:anywhere]">
        {checkpointText(message.text)}
      </span>
    </Checkpoint>
  );
}

export function messageExcerpt(text: string, limit: number) {
  const excerpt = text
    .slice(0, limit)
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1');
  return text.length > limit ? `${excerpt}…` : excerpt;
}

export function failureNotice(
  previous: Message | undefined,
  next: Message | undefined,
) {
  return (
    previous?.role === 'assistant' &&
    previous.outcome === 'failed' &&
    next?.role === 'notice' &&
    (next.text.startsWith('⚠️ the agent hit an error:') ||
      next.text.startsWith("⚠️ mate can't reach its memory"))
  );
}

export function MessageList({
  queued = false,
  inspect = false,
  view,
  threadId,
  emptyLabel,
  artifacts,
  onOpenArtifact,
  onInspectSubagent,
  shared = false,
  viewerId,
  onRetry,
}: {
  readonly queued?: boolean;
  readonly inspect?: boolean;
  readonly view: ThreadView;
  readonly threadId: string | null;
  readonly emptyLabel: string;
  readonly artifacts?: readonly Artifact[];
  readonly onOpenArtifact?: (site: string) => void;
  readonly onInspectSubagent?: (subagentId: string) => void;
  readonly onRetry?: () => void;
  readonly shared?: boolean;
  readonly viewerId?: string;
}) {
  const { messages, turn, awaiting, notice } = view;

  if (messages.length === 0 && !turn && !awaiting) {
    return (
      <ConversationEmptyState
        icon={<Sparkles className="size-7 text-primary" />}
        title={
          <span className="text-3xl tracking-tight sm:text-4xl">
            {emptyLabel}
          </span>
        }
        description="Start with a question, a rough idea, or something you want to make."
      />
    );
  }

  const hasSandbox = (row: LiveTurn | Message) =>
    row.tools.some((tool) => tool.id === 'sandbox');
  let latestSandbox: Message | LiveTurn | undefined =
    turn && hasSandbox(turn) ? turn : undefined;
  for (
    let i = messages.length - 1;
    view.sandbox && !latestSandbox && i >= 0;
    i--
  ) {
    const row = messages[i];
    if (row?.role === 'notice' && idleCheckpoint(row.text)) break;
    if (row?.role === 'assistant' && !row.imageName && hasSandbox(row))
      latestSandbox = row;
  }
  const rows = messages.filter(
    (message, index) => !failureNotice(messages[index - 1], message),
  );
  return (
    <>
      {messages.map((message, index) => {
        if (failureNotice(messages[index - 1], message)) return null;
        const next = messages[index + 1];
        if (message.role === 'user') {
          return (
            <ConversationItem key={message.id} messageId={message.id}>
              <UserBubble
                message={message}
                threadId={threadId}
                showAuthor={
                  (message.authorId ?? message.author) !== viewerId &&
                  (shared ||
                    Boolean(message.authorName) ||
                    message.kind === 'note')
                }
              />
            </ConversationItem>
          );
        }
        if (message.role === 'assistant' && message.imageName) {
          return (
            <ConversationItem key={message.id} messageId={message.id}>
              <AIMessage from="assistant">
                <MessageContent from="assistant">
                  <MessageImage message={message} threadId={threadId} />
                </MessageContent>
              </AIMessage>
            </ConversationItem>
          );
        }
        if (message.role === 'notice') {
          return (
            <ConversationItem key={message.id} messageId={message.id}>
              <NoticeRow message={message} />
            </ConversationItem>
          );
        }
        return (
          <ConversationItem key={message.id} messageId={message.id}>
            <AssistantTurn
              worker={latestSandbox === message ? view : undefined}
              inspect={inspect}
              turn={message}
              text={
                failureNotice(message, next)
                  ? [message.text, next?.text].filter(Boolean).join('\n\n')
                  : message.text
              }
              onRetry={
                !turn && !awaiting && !queued && message === rows.at(-1)
                  ? onRetry
                  : undefined
              }
              artifacts={artifacts}
              onOpenArtifact={onOpenArtifact}
              onInspectSubagent={onInspectSubagent}
            />
          </ConversationItem>
        );
      })}
      {!latestSandbox && view.sandbox && (
        <ConversationItem messageId="sandbox">
          <SandboxCheckpoint worker={view} />
        </ConversationItem>
      )}
      {turn && (
        <ConversationItem messageId="live-turn">
          <AssistantTurn
            worker={view}
            inspect={inspect}
            turn={turn}
            artifacts={artifacts}
            onOpenArtifact={onOpenArtifact}
            onInspectSubagent={onInspectSubagent}
          />
        </ConversationItem>
      )}
      {!turn && awaiting && (
        <ConversationItem messageId="awaiting">
          <TurnPulse
            label={queued ? 'Queued · waiting to start' : 'Calling Inky'}
          />
        </ConversationItem>
      )}
      {notice && (
        <ConversationItem messageId="notice">
          <Alert variant="warning" role="status" className="py-2 font-mono">
            <AlertDescription>{notice}</AlertDescription>
          </Alert>
        </ConversationItem>
      )}
    </>
  );
}

export type { LiveTurn };
