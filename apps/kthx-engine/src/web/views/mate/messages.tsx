import * as Popover from '@radix-ui/react-popover';
import { AppWindow, Brain, Check, Copy, Server, Sparkles } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { consolePath } from '../../impersonation.ts';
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
  MessageContent,
  MessageResponse,
} from '../../ui/ai-elements/message.tsx';
import {
  Source,
  Sources,
  SourcesContent,
  SourcesTrigger,
} from '../../ui/ai-elements/sources.tsx';
import { Alert, AlertDescription } from '../../ui/alert.tsx';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import { cn } from '../../ui/utils.ts';
import { AgentActivity, activityRow } from './activity.tsx';
import { Decision, parseDecision } from './decision.tsx';
import {
  actionTools,
  activityReport,
  checkpointText,
  idleCheckpoint,
  lifecycleSection,
  toolStatus,
  turnActivity,
} from './lib/activity.ts';
import type { LiveTurn, ThreadView } from './lib/events.ts';
import { messageReferences } from './lib/references.ts';
import type { Artifact, Message, Outcome } from './lib/types.ts';
import {
  ContextByline,
  IdleCheckpoint,
  type OpenContext,
  SandboxCheckpoint,
  WakeCheckpoint,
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
    <div role="status" className={cn(activityRow, 'text-brand')}>
      <InkWave />
      <span className="truncate">{label}</span>
    </div>
  );
}

function progressLabel({ status, tools, text }: LiveTurn) {
  if (tools.some((tool) => tool.state === 'in_progress')) return;
  if (status && /^writing(…|\.\.\.)?$/i.test(status)) return 'Writing…';
  if (!status) return text ? 'Writing…' : 'Thinking…';
  if (
    /^(working|thinking)(…|\.\.\.)?$/i.test(status) ||
    status.startsWith('$ ') ||
    tools.some((tool) => status === `${tool.title}…`)
  )
    return 'Thinking…';
  return status;
}

export function ArtifactGlyph({
  artifacts,
  writing,
  onOpen,
}: {
  artifacts: readonly Artifact[];
  writing: boolean;
  onOpen: (site: string) => void;
}) {
  const [open, setOpen] = useState(false);
  if (!artifacts.length && !writing) return null;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label="Quick sites"
          title="Quick sites"
          className="inline-flex size-11 shrink-0 items-center justify-center rounded-md text-primary hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring"
        >
          <AppWindow
            aria-hidden="true"
            className={cn('size-5', writing && 'motion-safe:animate-pulse')}
          />
        </button>
      </Popover.Trigger>
      {open && (
        <Popover.Portal
          forceMount
          container={
            typeof document === 'undefined' ? undefined : document.body
          }
        >
          <Popover.Content
            forceMount
            aria-label="Quick sites"
            side="top"
            align="end"
            sideOffset={5}
            collisionPadding={10}
            className="z-50 max-h-64 w-[min(16rem,80vw)] overflow-y-auto rounded-xl border bg-popover p-2 text-popover-foreground shadow-xl"
          >
            <p className="px-2 py-1 text-xs font-medium">Quick sites</p>
            {artifacts.map((item) => (
              <Popover.Close key={item.site} asChild>
                <Button
                  type="button"
                  variant="ghost"
                  className="w-full justify-start"
                  onClick={() => onOpen(item.site)}
                >
                  <AppWindow aria-hidden="true" className="text-primary" />
                  <span className="truncate">
                    {item.title || item.site} · v{item.version}
                  </span>
                </Button>
              </Popover.Close>
            ))}
            {!artifacts.length && (
              <p className="px-2 py-1 text-xs">Writing site…</p>
            )}
          </Popover.Content>
        </Popover.Portal>
      )}
    </Popover.Root>
  );
}

function ReferenceChips({
  text,
  artifacts,
}: {
  text: string;
  artifacts?: readonly Artifact[];
}) {
  const refs = messageReferences(text).filter(
    (ref) =>
      ref.provider !== 'kthx' ||
      !artifacts?.some((item) => item.site === ref.label),
  );
  if (!refs.length) return null;
  return (
    <Sources defaultOpen>
      <SourcesTrigger count={refs.length} />
      <SourcesContent>
        {refs.map((ref) => (
          <Source
            key={ref.href}
            href={ref.href}
            title={`${ref.provider}: ${ref.label}`}
          />
        ))}
      </SourcesContent>
    </Sources>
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
  return (message.imageNames ?? [message.imageName]).map((name, index) => {
    const url = threadId
      ? consolePath(
          `/api/mate/threads/${encodeURIComponent(threadId)}/images/${encodeURIComponent(message.id)}${index ? `?index=${index}` : ''}`,
        )
      : null;
    const image = url && (
      <img
        src={url}
        alt={name}
        loading="lazy"
        className={
          thumbnail
            ? 'h-20 max-w-full rounded-md object-contain'
            : 'max-h-72 max-w-full rounded-md object-contain'
        }
      />
    );
    return (
      <span key={`${index}:${name}`} className="flex min-w-0 flex-col gap-1.5">
        {thumbnail && url ? (
          <a href={url} target="_blank" rel="noopener noreferrer" title={name}>
            {image}
          </a>
        ) : (
          image
        )}
        {(!thumbnail || !url) && <Badge tone="accent">{name}</Badge>}
      </span>
    );
  });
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
        {message.imageName && (
          <div className="flex flex-wrap gap-2">
            <MessageImage message={message} threadId={threadId} thumbnail />
          </div>
        )}
        {message.text && (
          <p className="whitespace-pre-wrap break-words leading-6">
            {message.text}
          </p>
        )}
        <ReferenceChips text={message.text} />
        <Timestamp
          compact
          at={message.createdAt}
          className="block text-right text-[10px] leading-none tabular-nums text-muted-foreground"
        />
      </MessageContent>
    </AIMessage>
  );
}

type BylineActions = {
  onOpenContext?: OpenContext;
  onInspectSubagent?: (subagentId: string) => void;
};

export function ComposerByline({
  view,
  queued,
  children,
  ...actions
}: BylineActions & {
  view: ThreadView;
  queued: boolean;
  children?: ReactNode;
}) {
  const fallback = <div className="ml-auto shrink-0">{children}</div>;
  if (!view.turn && view.awaiting)
    return (
      <>
        <TurnPulse label={queued ? 'Queued…' : 'Starting…'} />
        {fallback}
      </>
    );
  const latestReply =
    view.turn ??
    [...view.messages]
      .reverse()
      .find((message) => message.role === 'assistant' && !message.imageName);
  return latestReply ? (
    <TurnByline turn={latestReply} composer {...actions}>
      {children}
    </TurnByline>
  ) : (
    fallback
  );
}

function TurnByline({
  children,
  composer = false,
  turn,
  text = turn.text,
  copy = false,
  onOpenContext,
  onInspectSubagent,
}: BylineActions & {
  turn: LiveTurn | Message;
  text?: string;
  copy?: boolean;
  children?: ReactNode;
  composer?: boolean;
}) {
  const live = 'status' in turn;
  const { entries, models } = turnActivity(
    actionTools(turn.tools),
    turn.steps,
    text,
  );
  const progress = live ? progressLabel(turn) : undefined;
  const hasActivity =
    !live ||
    entries.some(({ kind }) => kind !== 'update') ||
    entries.length > 1;
  return (
    <div
      data-slot="turn-header"
      className={cn('flex min-w-0 items-center gap-0.5', composer && 'flex-1')}
    >
      {hasActivity && (
        <AgentActivity
          report={activityReport(entries, live)}
          models={models}
          live={live}
          progress={progress}
          onInspectSubagent={onInspectSubagent}
        />
      )}
      {composer &&
        !hasActivity &&
        progress &&
        !(entries[0]?.kind === 'update' && entries[0].text === progress) && (
          <TurnPulse label={progress} />
        )}
      {composer && <div className="flex-1" />}
      {children}
      <ContextByline
        models={models}
        usage={turn.tools.find((tool) => tool.id === 'context')?.context}
        compressed={turn.tools.some((tool) =>
          tool.id.startsWith('compression:'),
        )}
        onOpen={
          onOpenContext &&
          (() =>
            onOpenContext({
              section: 'turn',
              messageId: live ? undefined : turn.id,
            }))
        }
      />
      {copy && <CopyTextAction text={text} />}
    </div>
  );
}

function AssistantAuthor({ message }: { message: Message }) {
  return message.authorName ? (
    <div className="text-xs font-semibold text-foreground [overflow-wrap:anywhere]">
      <bdi>{message.authorName}</bdi>
    </div>
  ) : null;
}

function AssistantTurn({
  worker,
  onOpenContext,
  inspect,
  onRetry,
  turn,
  text = turn.text,
  artifacts,
  onInspectSubagent,
}: {
  onOpenContext?: OpenContext;
  worker?: string;
  inspect: boolean;
  onRetry?: () => void;
  turn: LiveTurn | Message;
  text?: string;
  artifacts?: readonly Artifact[];
  onInspectSubagent?: (subagentId: string) => void;
}) {
  const { steps, tools } = turn;
  const live = 'status' in turn;
  const outcome = live ? null : turn.outcome;
  const sandbox = tools.find((tool) => tool.id === 'sandbox');
  const { entries } = turnActivity(actionTools(tools), steps, text);
  const update =
    entries.length === 1 && entries[0]?.kind === 'update'
      ? entries[0].text
      : undefined;
  const hasActivity = entries.length > 0 && !update;

  return (
    <AIMessage from="assistant" className="max-w-3xl flex-col gap-1">
      {!live && <AssistantAuthor message={turn} />}
      <TurnByline
        turn={turn}
        text={text}
        copy={!!text && !live}
        onOpenContext={onOpenContext}
        onInspectSubagent={onInspectSubagent}
      />
      {sandbox &&
        (toolStatus(sandbox, live) === 'Failed' ||
          (live && sandbox.state === 'in_progress') ||
          sandbox.state === 'complete') && (
          <SandboxCheckpoint
            tool={sandbox}
            live={live}
            worker={worker}
            onOpen={onOpenContext}
          />
        )}
      {update && (
        <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {update}
        </p>
      )}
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
          <MessageResponse
            className={cn(
              hasActivity &&
                'text-[15px] [&>p:first-child_strong:first-child]:text-base',
            )}
          >
            {text}
          </MessageResponse>
        </MessageContent>
      ) : null}
      {text && <ReferenceChips text={text} artifacts={artifacts} />}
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
  if (section === 'Wake timer')
    return <WakeCheckpoint text={message.text} at={message.createdAt} />;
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
  onOpenContext,
  queued = false,
  inspect = false,
  view,
  threadId,
  emptyLabel,
  artifacts,
  onInspectSubagent,
  shared = false,
  viewerId,
  onDecision,
  onRetry,
}: {
  readonly onOpenContext?: OpenContext;
  readonly queued?: boolean;
  readonly inspect?: boolean;
  readonly view: ThreadView;
  readonly threadId: string | null;
  readonly emptyLabel: string;
  readonly artifacts?: readonly Artifact[];
  readonly onInspectSubagent?: (subagentId: string) => void;
  readonly onRetry?: () => void;
  readonly shared?: boolean;
  readonly viewerId?: string;
  readonly onDecision?: (text: string) => void;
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

  let staleRelease: Message | undefined;
  const worker =
    (view.sandboxState ?? 'active') === 'active'
      ? (view.sandbox ?? undefined)
      : undefined;
  if (worker) {
    for (const message of [...messages].reverse()) {
      if (message.role !== 'notice') continue;
      const idle = idleCheckpoint(message.text);
      if (
        !idle ||
        ['Snapshot created', 'Snapshot deleted', 'Snapshot expired'].includes(
          idle.label,
        )
      )
        continue;
      if (idle.released && !idle.details.length) staleRelease = message;
      break;
    }
  }
  const rows = messages.filter(
    (message, index) => !failureNotice(messages[index - 1], message),
  );
  const latest = rows.filter((row) => row.role !== 'notice').at(-1);
  return (
    <>
      {messages.map((message, index) => {
        if (
          message === staleRelease ||
          failureNotice(messages[index - 1], message)
        )
          return null;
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
                  <AssistantAuthor message={message} />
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
        const handoff =
          message.outcome === 'done' &&
          /\r?\n\r?\nYour move\s*$/.exec(message.text);
        const reply = handoff
          ? message.text.slice(0, handoff.index)
          : message.text;
        const pending =
          handoff && message === latest && !turn && !awaiting && !queued;
        const decision = pending && onDecision ? parseDecision(reply) : null;
        return (
          <ConversationItem key={message.id} messageId={message.id}>
            <AssistantTurn
              onOpenContext={onOpenContext}
              inspect={inspect}
              worker={!turn && message === latest ? worker : undefined}
              turn={message}
              text={
                failureNotice(message, next)
                  ? [message.text, next?.text].filter(Boolean).join('\n\n')
                  : (decision?.context ?? reply)
              }
              onRetry={
                !turn && !awaiting && !queued && message === rows.at(-1)
                  ? onRetry
                  : undefined
              }
              artifacts={artifacts}
              onInspectSubagent={onInspectSubagent}
            />
            {decision && onDecision ? (
              <div className="mt-2">
                <Decision decision={decision} send={onDecision} />
              </div>
            ) : (
              pending && (
                <div
                  role="status"
                  className="mt-2 text-sm font-medium text-primary"
                >
                  Your move
                </div>
              )
            )}
          </ConversationItem>
        );
      })}
      {turn && (
        <ConversationItem messageId="live-turn">
          <AssistantTurn
            onOpenContext={onOpenContext}
            inspect={inspect}
            worker={worker}
            turn={turn}
            artifacts={artifacts}
            onInspectSubagent={onInspectSubagent}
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
