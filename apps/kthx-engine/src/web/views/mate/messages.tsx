import {
  Brain,
  Check,
  CircleAlert,
  CircleDot,
  Clock,
  Copy,
  ExternalLink,
  ListTree,
  PanelRightOpen,
  Search,
  Server,
  Sparkles,
  Terminal,
} from 'lucide-react';
import { useState } from 'react';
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
import { Shimmer } from '../../ui/ai-elements/shimmer.tsx';
import {
  Source,
  Sources,
  SourcesContent,
  SourcesTrigger,
} from '../../ui/ai-elements/sources.tsx';
import { StackTrace } from '../../ui/ai-elements/stack-trace.tsx';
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
import { Marker, MarkerContent, MarkerIcon } from '../../ui/marker.tsx';
import { Spinner } from '../../ui/spinner.tsx';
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
import {
  checkpointText,
  lifecycleSection,
  turnActivity,
  wakeCopy,
} from './lib/activity.ts';
import type { LiveTurn, ThreadView } from './lib/events.ts';
import { messageReferences } from './lib/references.ts';
import type { Artifact, Message, Outcome, ToolCall } from './lib/types.ts';

function CallStatus({
  calls,
  live,
}: {
  readonly calls: readonly ToolCall[];
  readonly live: boolean;
}) {
  const errors = calls.filter(
    (call) => call.state === 'error' && call.diagnostic,
  ).length;
  const unknown = calls.filter(
    (call) => call.state === 'error' && !call.diagnostic,
  ).length;
  const running = calls.filter((call) => call.state === 'in_progress').length;
  return (
    <>
      {errors > 0 && (
        <Badge tone="destructive">
          {errors} {errors === 1 ? 'error' : 'errors'}
        </Badge>
      )}
      {unknown > 0 && <Badge tone="idle">{unknown} unknown</Badge>}
      {running > 0 && (
        <Badge tone="warning">
          {running} {live ? 'running' : 'unfinished'}
        </Badge>
      )}
    </>
  );
}

function AgentActivity({
  steps,
  tools,
  live,
}: {
  readonly tools: readonly ToolCall[];
  readonly live: boolean;
  readonly steps: readonly string[];
}) {
  const { infrastructure, wakes, phases } = turnActivity(tools);
  if (!tools.length && !steps.length) return null;
  const models = steps.filter((step) => step.startsWith('Model: '));
  const updates = [
    ...new Set(steps.filter((step) => !step.startsWith('Model: '))),
  ];
  const hasFailures = tools.some((call) => call.state === 'error');
  return (
    <Trace className="w-full">
      <TraceCollapsible defaultOpen={live || hasFailures}>
        <TraceCollapsibleTrigger className="w-full">
          <TraceLine status={live ? 'running' : undefined} className="w-full">
            <TraceIcon>
              <Brain aria-hidden="true" />
            </TraceIcon>
            <TraceTitle>Agent activity</TraceTitle>
            <CallStatus calls={tools} live={live} />
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="flex flex-col gap-2">
          {updates.length > 0 && (
            <ul
              aria-label="Progress updates"
              className="space-y-1 text-sm text-foreground"
            >
              {updates.map((update) => (
                <li key={update}>{update}</li>
              ))}
            </ul>
          )}
          {(tools.length > 0 || models.length > 0) && (
            <TraceCollapsible>
              <TraceCollapsibleTrigger>
                <TraceLine>
                  <TraceIcon>
                    <ListTree aria-hidden="true" />
                  </TraceIcon>
                  <TraceTitle>
                    {tools.length ? 'Tool details' : 'Model details'}
                  </TraceTitle>
                  {tools.length > 0 && (
                    <TraceDescription>
                      {tools.length} {tools.length === 1 ? 'call' : 'calls'}
                    </TraceDescription>
                  )}
                </TraceLine>
              </TraceCollapsibleTrigger>
              <TraceCollapsibleContent className="flex flex-col gap-2">
                {models.length > 0 && (
                  <p className="font-mono text-xs text-muted-foreground">
                    {models.join(' → ').replaceAll(' → Model: ', ' → ')}
                  </p>
                )}
                {(
                  [
                    ['Infrastructure', infrastructure],
                    ['Wake timer', wakes],
                  ] as const
                ).map(
                  ([title, calls]) =>
                    calls.length > 0 && (
                      <section
                        key={title}
                        aria-label={title}
                        className="w-full"
                      >
                        {calls.map((call) => (
                          <Checkpoint key={call.id}>
                            <CheckpointIcon>
                              {title === 'Wake timer' ? (
                                <Clock
                                  aria-hidden="true"
                                  className="size-3.5"
                                />
                              ) : (
                                <Server
                                  aria-hidden="true"
                                  className="size-3.5"
                                />
                              )}
                            </CheckpointIcon>
                            <span className="font-medium text-foreground">
                              {title}
                            </span>
                            <span className="min-w-0 [overflow-wrap:anywhere]">
                              {title === 'Wake timer'
                                ? 'Follow-up request'
                                : checkpointText(call.title)}
                            </span>
                            <CallStatus calls={[call]} live={live} />
                          </Checkpoint>
                        ))}
                      </section>
                    ),
                )}
                {phases.map(({ label, calls }) => (
                  <section
                    key={calls[0]?.id}
                    aria-label={label}
                    className="flex flex-col gap-1"
                  >
                    <h3 className="relative text-sm font-medium text-foreground">
                      <span className="absolute -left-6 top-0.5 flex size-4 items-center justify-center bg-background text-muted-foreground">
                        {label === 'Search' ? (
                          <Search aria-hidden="true" className="size-3.5" />
                        ) : (
                          <Terminal aria-hidden="true" className="size-3.5" />
                        )}
                      </span>
                      {label}
                    </h3>
                    <ul
                      className={
                        label === 'Search'
                          ? 'flex flex-wrap gap-1.5'
                          : 'space-y-1'
                      }
                    >
                      {calls.map((call) => (
                        <li
                          key={call.id}
                          className={
                            label === 'Search'
                              ? 'min-w-0 max-w-full rounded-md border bg-muted/40 px-2 py-1 font-mono text-xs'
                              : 'min-w-0 font-mono text-xs'
                          }
                        >
                          <span className="inline-flex items-baseline gap-2">
                            {call.state === 'complete' ? (
                              <Check
                                aria-hidden="true"
                                className="size-3 shrink-0 text-emerald-600 dark:text-emerald-400"
                              />
                            ) : call.state === 'error' && call.diagnostic ? (
                              <CircleAlert
                                aria-hidden="true"
                                className="size-3 shrink-0 text-destructive"
                              />
                            ) : (
                              <CircleDot
                                aria-hidden="true"
                                className={
                                  call.state === 'error'
                                    ? 'size-3 shrink-0 text-muted-foreground'
                                    : 'size-3 shrink-0 text-amber-600 dark:text-amber-400'
                                }
                              />
                            )}
                            <span className="sr-only">
                              {call.state === 'in_progress'
                                ? live
                                  ? 'Running'
                                  : 'Unfinished'
                                : call.state === 'error' && !call.diagnostic
                                  ? 'Outcome unknown'
                                  : call.state}
                              :
                            </span>
                            <span className="min-w-0 [overflow-wrap:anywhere]">
                              {call.title}
                            </span>
                            {call.state === 'error' && !call.diagnostic && (
                              <span aria-hidden="true">Outcome unknown</span>
                            )}
                          </span>
                          {call.state === 'error' && call.diagnostic && (
                            <StackTrace trace={call.diagnostic} />
                          )}
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </TraceCollapsibleContent>
            </TraceCollapsible>
          )}
        </TraceCollapsibleContent>
      </TraceCollapsible>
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

function MessageImage({
  message,
  threadId,
}: {
  readonly message: Message;
  readonly threadId: string | null;
}) {
  if (!message.imageName) return null;
  return (
    <div className="flex flex-col gap-1.5">
      {threadId && (
        <img
          src={`/api/mate/threads/${encodeURIComponent(threadId)}/images/${encodeURIComponent(message.id)}`}
          alt={message.imageName}
          loading="lazy"
          className="max-h-72 max-w-full rounded-md object-contain"
        />
      )}
      <Badge tone="accent">{message.imageName}</Badge>
    </div>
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
  inspect,
  onRetry,
  tools,
  text,
  steps,
  status,
  outcome,
  artifacts,
  onOpenArtifact,
}: {
  readonly tools: readonly ToolCall[];
  readonly onRetry?: () => void;
  readonly inspect: boolean;
  readonly text: string;
  readonly steps: readonly string[];
  readonly status: string | null;
  readonly outcome: Outcome | null;
  readonly artifacts?: readonly Artifact[];
  readonly onOpenArtifact?: (site: string) => void;
}) {
  return (
    <AIMessage from="assistant" className="max-w-3xl flex-col">
      <AgentActivity
        tools={tools}
        steps={steps.filter(
          (step) => !text.trimStart().startsWith(step.trim()),
        )}
        live={status !== null}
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
      ) : (
        <MessageContent from="assistant">
          {text ? (
            <MessageResponse>{text}</MessageResponse>
          ) : status ? null : (
            <Shimmer className="font-mono text-xs">Thinking…</Shimmer>
          )}
        </MessageContent>
      )}
      {text && (
        <ReferenceChips
          text={text}
          artifacts={artifacts}
          onOpenArtifact={onOpenArtifact}
        />
      )}
      {status && (
        <Marker role="status" className="mt-1 text-xs">
          <MarkerIcon>
            <Spinner />
          </MarkerIcon>
          <MarkerContent className="shimmer font-mono">{status}</MarkerContent>
        </Marker>
      )}
      {text && !status ? (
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
              { status, outcome, text, steps, 'agent.toolcall': tools },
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
  const section = lifecycleSection(message.text);
  if (section === 'Wake timer') {
    const { summary, detail } = wakeCopy(message.text);
    const label = (
      <span className="inline-flex items-center gap-1.5">
        <Clock aria-hidden="true" className="size-3.5 shrink-0" />
        <span>{summary}</span>
      </span>
    );
    return (
      <Checkpoint>
        {detail ? (
          <details className="min-w-0 [overflow-wrap:anywhere]">
            <summary className="cursor-pointer">{label}</summary>
            <p className="mt-1 whitespace-pre-line text-left">{detail}</p>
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

function failureNotice(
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
            <ConversationItem
              key={message.id}
              messageId={message.id}
              scrollAnchor
            >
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
              inspect={inspect}
              tools={message.tools}
              text={
                failureNotice(message, next)
                  ? [message.text, next?.text].filter(Boolean).join('\n\n')
                  : message.text
              }
              steps={message.steps}
              status={null}
              outcome={message.outcome}
              onRetry={
                !turn && !awaiting && !queued && message === rows.at(-1)
                  ? onRetry
                  : undefined
              }
              artifacts={artifacts}
              onOpenArtifact={onOpenArtifact}
            />
          </ConversationItem>
        );
      })}
      {turn && (
        <ConversationItem messageId="live-turn">
          <AssistantTurn
            inspect={inspect}
            tools={turn.tools}
            text={turn.text}
            steps={turn.steps}
            status={turn.status ?? 'Working…'}
            outcome={null}
            artifacts={artifacts}
            onOpenArtifact={onOpenArtifact}
          />
        </ConversationItem>
      )}
      {!turn && awaiting && (
        <ConversationItem messageId="awaiting">
          <Marker role="status" className="text-xs">
            <MarkerIcon>
              <Spinner />
            </MarkerIcon>
            <MarkerContent className="shimmer font-mono">
              {queued ? 'Queued · waiting to start' : 'Waiting for mate…'}
            </MarkerContent>
          </Marker>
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
