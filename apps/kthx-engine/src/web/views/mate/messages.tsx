import {
  Brain,
  Check,
  Copy,
  ExternalLink,
  PanelRightOpen,
  Server,
  Sparkles,
} from 'lucide-react';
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
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from '../../ui/item.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import { cn } from '../../ui/utils.ts';
import { AgentActivity } from './activity.tsx';
import { AgentMark } from './agent-mark.tsx';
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
import { siteLink } from './lib/links-handoff.ts';
import { messageReferences } from './lib/references.ts';
import type { Artifact, Message, Outcome, Thread } from './lib/types.ts';
import {
  ContextByline,
  IdleCheckpoint,
  type OpenContext,
  SandboxCheckpoint,
  SandboxControls,
  WakeCheckpoint,
} from './turn-header.tsx';

type TurnAgent = Pick<Thread, 'profile' | 'sprite'>;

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
      {label}
    </div>
  );
}

function progressLabel({ status, tools, text }: LiveTurn) {
  if (tools.some((tool) => tool.state === 'in_progress')) return;
  if (!status) return text ? 'Writing...' : 'Thinking…';
  if (
    /^(working|thinking)(…|\.\.\.)?$/i.test(status) ||
    status.startsWith('$ ') ||
    tools.some((tool) => status === `${tool.title}…`)
  )
    return 'Thinking…';
  return status;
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
                    {bound.visibility === 'household'
                      ? 'Internal'
                      : bound.visibility}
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
                  href={
                    bound
                      ? siteLink(bound.site, bound.visibility, ref.href)
                      : ref.href
                  }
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

function ResponseToolbar({
  text,
  children,
}: {
  text: string;
  children?: ReactNode;
}) {
  return (
    <MessageToolbar className="flex-wrap gap-x-3 gap-y-1">
      <MessageActions>
        <CopyTextAction text={text} />
      </MessageActions>
      {children}
    </MessageToolbar>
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
  return (message.imageNames ?? [message.imageName]).map((name, index) => (
    <span key={`${index}:${name}`} className="flex flex-col gap-1.5">
      {threadId && (
        <img
          src={consolePath(
            `/api/mate/threads/${encodeURIComponent(threadId)}/images/${encodeURIComponent(message.id)}${index ? `?index=${index}` : ''}`,
          )}
          alt={name}
          loading="lazy"
          className={
            thumbnail
              ? 'h-20 max-w-full rounded-md object-contain object-left'
              : 'max-h-72 max-w-full rounded-md object-contain'
          }
        />
      )}
      {!thumbnail && <Badge tone="accent">{name}</Badge>}
    </span>
  ));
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
        <Timestamp
          compact
          at={message.createdAt}
          className="block text-right text-[10px] leading-none tabular-nums text-muted-foreground"
        />
      </MessageContent>
    </AIMessage>
  );
}

function AssistantTurn({
  agent,
  worker,
  onOpenContext,
  sandboxControls,
  inspect,
  onRetry,
  turn,
  copyInNotice = false,
  text = turn.text,
  artifacts,
  onOpenArtifact,
  onInspectSubagent,
}: {
  readonly agent?: TurnAgent;
  readonly turn: LiveTurn | Message;
  readonly onRetry?: () => void;
  readonly worker?: string;
  readonly onOpenContext?: OpenContext;
  readonly sandboxControls?: ReactNode;
  readonly inspect: boolean;
  readonly copyInNotice?: boolean;
  readonly text?: string;
  readonly artifacts?: readonly Artifact[];
  readonly onOpenArtifact?: (site: string) => void;
  readonly onInspectSubagent?: (subagentId: string) => void;
}) {
  const { steps, tools } = turn;
  const live = 'status' in turn;
  const outcome = live ? null : turn.outcome;
  const progress = live ? progressLabel(turn) : undefined;
  const usage = tools.find((tool) => tool.id === 'context')?.context;
  const compressed = tools.some((tool) => tool.id.startsWith('compression:'));
  const sandbox = tools.find((tool) => tool.id === 'sandbox');
  const { entries, models } = turnActivity(actionTools(tools), steps, text);
  const update =
    entries.length === 1 && entries[0]?.kind === 'update'
      ? entries[0].text
      : undefined;
  const hasActivity = entries.length > 0 && !update;
  const failedStartup = sandbox && toolStatus(sandbox, live) === 'Failed';
  const header =
    hasActivity ||
    !!(usage || compressed || (sandbox && !failedStartup) || sandboxControls);
  const copy = !!text && !live && !copyInNotice;
  return (
    <AIMessage
      from="assistant"
      className={cn(
        'relative max-w-3xl flex-col sm:min-h-14 sm:pl-16',
        hasActivity && 'gap-1',
      )}
    >
      <AgentMark
        name={agent?.profile}
        sprite={agent?.sprite}
        live={live}
        className={cn(
          'absolute left-0 top-0 size-7 sm:size-14',
          !header && 'hidden sm:block',
        )}
      />
      {header && (
        <div
          data-slot="turn-header"
          className={cn(
            '@container/activity flex min-h-7 min-w-0 items-center gap-1 pl-8 sm:pl-0',
            !hasActivity && 'flex-wrap',
          )}
        >
          {hasActivity && (
            <div className="@container/trace flex min-w-0 flex-1 items-center gap-1">
              <AgentActivity
                report={activityReport(entries, live)}
                live={live}
                progress={progress}
                onInspectSubagent={onInspectSubagent}
              />
              {copy && <CopyTextAction text={text} />}
            </div>
          )}
          {!hasActivity && copy && <CopyTextAction text={text} />}
          <ContextByline
            models={models}
            usage={usage}
            compressed={compressed}
            onOpen={() =>
              onOpenContext?.({
                section: 'turn',
                messageId: live ? undefined : turn.id,
              })
            }
          />
          {sandboxControls ??
            (sandbox && !failedStartup && (
              <SandboxCheckpoint
                onOpen={onOpenContext}
                tool={sandbox}
                live={live}
                worker={worker}
                compact={hasActivity}
              />
            ))}
        </div>
      )}
      {update && (
        <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {update}
        </p>
      )}
      {failedStartup && <SandboxCheckpoint tool={sandbox} live={live} />}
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
      {text && (
        <ReferenceChips
          text={text}
          artifacts={artifacts}
          onOpenArtifact={onOpenArtifact}
        />
      )}
      {progress && progress !== update && !hasActivity && (
        <TurnPulse label={progress} />
      )}
      {!header && copy && <ResponseToolbar text={text} />}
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

function sharesToolbar(reply?: Message, notice?: Message) {
  return (
    reply?.role === 'assistant' &&
    !reply.imageName &&
    !!reply.text &&
    notice?.role === 'notice' &&
    notice.text === '⏰ wake cancelled'
  );
}

export function MessageList({
  agent,
  hasCheckpoints,
  onOpenContext,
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
  onDecision,
  onRetry,
}: {
  readonly agent?: TurnAgent;
  readonly hasCheckpoints?: boolean;
  readonly onOpenContext?: OpenContext;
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

  const hasSandbox = (row: LiveTurn | Message) =>
    row.tools.some((tool) => tool.id === 'sandbox');
  const active = view.sandbox && (view.sandboxState ?? 'active') === 'active';
  let release: Message | undefined;
  const liveSandbox = turn && hasSandbox(turn) ? turn : undefined;
  let latestSandbox: Message | LiveTurn | undefined = liveSandbox;
  for (let i = messages.length - 1; (active || liveSandbox) && i >= 0; i--) {
    const row = messages[i];
    if (row?.role === 'notice') {
      const idle = idleCheckpoint(row.text);
      if (idle?.released && !idle.details.length) release = row;
      if (
        idle &&
        !['Snapshot created', 'Snapshot deleted', 'Snapshot expired'].includes(
          idle.label,
        )
      )
        break;
    }
    if (row?.role === 'assistant' && !row.imageName && hasSandbox(row))
      latestSandbox ??= row;
  }
  const controlsTurn = hasCheckpoints
    ? (turn ??
      messages
        .filter((row) => row.role === 'assistant' && !row.imageName)
        .at(-1))
    : undefined;
  const startup = controlsTurn
    ? controlsTurn.tools.find((tool) => tool.id === 'sandbox')
    : undefined;
  const showControls =
    controlsTurn && (!startup || startup.state === 'complete');
  if (showControls && active) latestSandbox = controlsTurn;
  const worker = active ? (view.sandbox ?? undefined) : undefined;
  const controls = showControls ? (
    <SandboxControls
      state={view.sandboxState ?? (active ? 'active' : 'none')}
      worker={worker}
      onOpen={onOpenContext}
    />
  ) : null;
  const rows = messages.filter(
    (message, index) => !failureNotice(messages[index - 1], message),
  );
  const latest = rows.filter((row) => row.role !== 'notice').at(-1);
  return (
    <>
      {messages.map((message, index) => {
        if (message === release || failureNotice(messages[index - 1], message))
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
                  <MessageImage message={message} threadId={threadId} />
                </MessageContent>
              </AIMessage>
            </ConversationItem>
          );
        }
        if (message.role === 'notice') {
          const previous = messages[index - 1];
          if (previous && sharesToolbar(previous, message)) {
            return (
              <ConversationItem
                key={message.id}
                messageId={message.id}
                className="-mt-4 sm:pl-16"
              >
                <ResponseToolbar text={previous.text}>
                  <NoticeRow message={message} />
                </ResponseToolbar>
              </ConversationItem>
            );
          }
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
              agent={agent}
              worker={latestSandbox === message ? worker : undefined}
              sandboxControls={controlsTurn === message ? controls : null}
              inspect={inspect}
              turn={message}
              copyInNotice={sharesToolbar(message, next)}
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
              onOpenArtifact={onOpenArtifact}
              onInspectSubagent={onInspectSubagent}
            />
            {decision && onDecision ? (
              <div className="mt-2 sm:pl-16">
                <Decision decision={decision} send={onDecision} />
              </div>
            ) : (
              pending && (
                <div
                  role="status"
                  className="mt-2 text-sm font-medium text-primary sm:pl-16"
                >
                  Your move
                </div>
              )
            )}
          </ConversationItem>
        );
      })}
      {!latestSandbox && worker && (
        <ConversationItem messageId="sandbox">
          <SandboxCheckpoint worker={worker} onOpen={onOpenContext} />
        </ConversationItem>
      )}
      {turn && (
        <ConversationItem messageId="live-turn">
          <AssistantTurn
            onOpenContext={onOpenContext}
            agent={agent}
            worker={worker}
            sandboxControls={controls}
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
          <TurnPulse label={queued ? 'Queued...' : 'Starting…'} />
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
