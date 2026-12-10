import {
  Check,
  Clock,
  Copy,
  ExternalLink,
  PanelRightOpen,
  Server,
  Sparkles,
} from 'lucide-react';
import { useState } from 'react';
import {
  Checkpoint,
  CheckpointIcon,
} from '../../ui/ai-elements/checkpoint.tsx';
import { ConversationEmptyState } from '../../ui/ai-elements/conversation.tsx';
import {
  Message as AIMessage,
  MessageAction,
  MessageActions,
  MessageContent,
  MessageResponse,
  MessageToolbar,
} from '../../ui/ai-elements/message.tsx';
import {
  Plan,
  PlanAction,
  PlanContent,
  PlanHeader,
  PlanTitle,
  PlanTrigger,
} from '../../ui/ai-elements/plan.tsx';
import {
  Reasoning,
  ReasoningContent,
  ReasoningTrigger,
} from '../../ui/ai-elements/reasoning.tsx';
import { Shimmer } from '../../ui/ai-elements/shimmer.tsx';
import {
  Source,
  Sources,
  SourcesContent,
  SourcesTrigger,
} from '../../ui/ai-elements/sources.tsx';
import {
  Terminal,
  TerminalActions,
  TerminalContent,
  TerminalCopyButton,
  TerminalHeader,
  TerminalStatus,
  TerminalTitle,
} from '../../ui/ai-elements/terminal.tsx';
import {
  Tool,
  ToolContent,
  ToolHeader,
  ToolOutput,
  type ToolState,
} from '../../ui/ai-elements/tool.tsx';
import { Alert, AlertDescription, AlertTitle } from '../../ui/alert.tsx';
import { Badge, Dot } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { cn } from '../../ui/utils.ts';
import { lifecycleSection, turnActivity } from './lib/activity.ts';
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
  const errors = calls.filter((call) => call.state === 'error').length;
  const running = calls.filter((call) => call.state === 'in_progress').length;
  return (
    <>
      {errors > 0 && (
        <Badge tone="destructive">
          {errors} {errors === 1 ? 'error' : 'errors'}
        </Badge>
      )}
      {running > 0 && (
        <Badge tone="warning">
          {running} {live ? 'running' : 'unfinished'}
        </Badge>
      )}
    </>
  );
}

function phaseToolState(calls: readonly ToolCall[]): ToolState {
  if (calls.some((call) => call.state === 'error')) return 'output-error';
  if (calls.some((call) => call.state === 'in_progress')) {
    return 'input-available';
  }
  return 'output-available';
}

function ToolActivity({
  tools,
  live,
}: {
  readonly tools: readonly ToolCall[];
  readonly live: boolean;
}) {
  const { infrastructure, wakes, phases } = turnActivity(tools);
  const completedPhases = phases.filter(
    ({ calls }) => phaseToolState(calls) === 'output-available',
  ).length;

  return (
    <div className="flex w-full flex-col gap-2">
      {(
        [
          ['Infrastructure', infrastructure],
          ['Wake timer', wakes],
        ] as const
      ).map(
        ([title, calls]) =>
          calls.length > 0 && (
            <section key={title} aria-label={title} className="w-full">
              {calls.map((call) => (
                <Checkpoint key={call.id}>
                  <CheckpointIcon>
                    {title === 'Wake timer' ? (
                      <Clock aria-hidden="true" className="size-3.5" />
                    ) : (
                      <Server aria-hidden="true" className="size-3.5" />
                    )}
                  </CheckpointIcon>
                  <span className="font-medium text-foreground">{title}</span>
                  <span>
                    {title === 'Wake timer' ? 'Follow-up request' : call.title}
                  </span>
                  <CallStatus calls={[call]} live={live} />
                </Checkpoint>
              ))}
            </section>
          ),
      )}
      {phases.length > 0 && (
        <Plan isStreaming={live} defaultOpen={live}>
          <PlanHeader>
            <PlanTitle>
              {live ? 'Working through execution steps…' : 'Execution plan'}
            </PlanTitle>
            <PlanAction>
              <Badge tone={live ? 'warning' : 'idle'}>
                {completedPhases}/{phases.length}
              </Badge>
              <PlanTrigger />
            </PlanAction>
          </PlanHeader>
          <PlanContent className="flex flex-col gap-2">
            {phases.map(({ label, calls }, index) => (
              <Tool
                key={calls[0]?.id ?? `${label}-${index}`}
                defaultOpen={live}
              >
                <ToolHeader
                  title={live ? `${index + 1}. ${label}` : label}
                  state={phaseToolState(calls)}
                  summary={`${calls.length} ${calls.length === 1 ? 'call' : 'calls'}`}
                />
                <ToolContent>
                  <ToolOutput
                    output={
                      <ul className="space-y-2 font-mono text-caption text-muted-foreground">
                        {calls.map((call) =>
                          call.title.startsWith('$ ') ? (
                            <li key={call.id}>
                              <Terminal
                                output={call.title}
                                isStreaming={
                                  live && call.state === 'in_progress'
                                }
                              >
                                <TerminalHeader className="py-1.5">
                                  <TerminalTitle>Command</TerminalTitle>
                                  <TerminalActions>
                                    {live && call.state === 'in_progress' ? (
                                      <TerminalStatus label="Running" />
                                    ) : null}
                                    <CallStatus calls={[call]} live={live} />
                                    <TerminalCopyButton />
                                  </TerminalActions>
                                </TerminalHeader>
                                <TerminalContent className="py-2 text-xs" />
                              </Terminal>
                            </li>
                          ) : (
                            <li
                              key={call.id}
                              className="flex flex-wrap items-center justify-between gap-2"
                            >
                              <span className="min-w-0 break-all text-foreground">
                                {call.title}
                              </span>
                              <CallStatus calls={[call]} live={live} />
                            </li>
                          ),
                        )}
                      </ul>
                    }
                  />
                </ToolContent>
              </Tool>
            ))}
          </PlanContent>
        </Plan>
      )}
    </div>
  );
}

function StepSummary({ steps }: { readonly steps: readonly string[] }) {
  const models = steps.filter((s) => s.startsWith('Model: '));
  const detail = steps.filter((s) => !s.startsWith('Model: '));

  if (models.length === 0 && detail.length === 0) return null;

  return (
    <div className="mt-1 flex w-full flex-col gap-1.5">
      {models.length > 0 && (
        <p className="font-mono text-caption text-muted-foreground">
          {models.join(' → ').replaceAll(' → Model: ', ' → ')}
        </p>
      )}
      {detail.length === 1 && (
        <p className="font-mono text-caption text-muted-foreground">
          {detail[0]}
        </p>
      )}
      {detail.length > 1 && (
        <Reasoning>
          <ReasoningTrigger
            label={`${detail.at(-1)} (${detail.length} steps)`}
          />
          <ReasoningContent>
            {detail
              .slice(0, -1)
              .map((step, index) => `${index + 1}. ${step}`)
              .join('\n')}
          </ReasoningContent>
        </Reasoning>
      )}
    </div>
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
          <div
            key={ref.href}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-secondary/60 px-3.5 py-2.5 shadow-xs"
          >
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="truncate text-caption font-semibold text-foreground">
                  {bound?.title || ref.label}
                </span>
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
              </div>
              <p className="truncate font-mono text-[11px] text-muted-foreground">
                {bound?.url ?? ref.href}
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              {onOpenArtifact && (
                <Button
                  type="button"
                  size="xs"
                  variant="default"
                  onClick={() => onOpenArtifact(ref.label)}
                >
                  <PanelRightOpen aria-hidden="true" className="size-3.5" />
                  Open in Workbench
                </Button>
              )}
              <a
                href={bound?.url ?? ref.href}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-card px-2 font-mono text-[11px] text-foreground transition-colors hover:border-primary"
              >
                <ExternalLink aria-hidden="true" className="size-3" />
              </a>
            </div>
          </div>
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
  if (outcome === 'failed') {
    return (
      <Alert variant="destructive" className="mt-1 py-2">
        <AlertTitle className="text-caption">This turn failed</AlertTitle>
      </Alert>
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
        <Check className="size-3.5 text-success" />
      ) : (
        <Copy className="size-3.5" />
      )}
    </MessageAction>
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
      <MessageContent
        from="user"
        className={cn(
          isNote
            ? 'border-border bg-secondary/75'
            : 'border-border bg-secondary',
        )}
      >
        {(showAuthor || isNote || message.authorName) && speaker && (
          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
            <span className="font-semibold text-foreground">{speaker}</span>
            {isNote && <Badge tone="idle">Note</Badge>}
          </div>
        )}
        {message.imageName && (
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
        )}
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
  tools,
  text,
  steps,
  status,
  outcome,
  artifacts,
  onOpenArtifact,
}: {
  readonly tools: readonly ToolCall[];
  readonly text: string;
  readonly steps: readonly string[];
  readonly status: string | null;
  readonly outcome: Outcome | null;
  readonly artifacts?: readonly Artifact[];
  readonly onOpenArtifact?: (site: string) => void;
}) {
  return (
    <AIMessage from="assistant" className="max-w-3xl">
      <ToolActivity tools={tools} live={status !== null} />
      <MessageContent from="assistant">
        {text ? (
          <MessageResponse>{text}</MessageResponse>
        ) : status ? null : (
          <Shimmer className="font-mono text-caption">Thinking…</Shimmer>
        )}
      </MessageContent>
      {text && (
        <ReferenceChips
          text={text}
          artifacts={artifacts}
          onOpenArtifact={onOpenArtifact}
        />
      )}
      {status && (
        <p
          aria-live="polite"
          className="mt-1 flex items-center gap-2 font-mono text-caption text-muted-foreground"
        >
          <Dot pulse className="text-warning" />
          <Shimmer duration={1.5}>{status}</Shimmer>
        </p>
      )}
      <StepSummary steps={steps} />
      {text && !status ? (
        <MessageToolbar>
          <MessageActions>
            <CopyTextAction text={text} />
          </MessageActions>
        </MessageToolbar>
      ) : null}
      <OutcomeBadge outcome={outcome} />
    </AIMessage>
  );
}

function NoticeRow({ message }: { readonly message: Message }) {
  const section = lifecycleSection(message.text);
  if (section)
    return (
      <section aria-label={section} className="w-full">
        <Checkpoint>
          <CheckpointIcon>
            {section === 'Wake timer' ? (
              <Clock aria-hidden="true" className="size-3.5" />
            ) : (
              <Server aria-hidden="true" className="size-3.5" />
            )}
          </CheckpointIcon>
          <span className="font-medium text-foreground">{section}</span>
          <span className="truncate">{message.text}</span>
        </Checkpoint>
      </section>
    );
  return (
    <div
      role="note"
      className="mx-auto max-w-xl rounded-full border border-border-soft bg-secondary/55 px-4 py-1.5 text-center font-mono text-caption text-muted-foreground"
    >
      {message.text}
    </div>
  );
}

export function MessageList({
  view,
  threadId,
  emptyLabel,
  artifacts,
  onOpenArtifact,
  shared = false,
}: {
  readonly view: ThreadView;
  readonly threadId: string | null;
  readonly emptyLabel: string;
  readonly artifacts?: readonly Artifact[];
  readonly onOpenArtifact?: (site: string) => void;
  readonly shared?: boolean;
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

  return (
    <div className="flex flex-col gap-6">
      {messages.map((message) => {
        if (message.role === 'user') {
          return (
            <UserBubble
              key={message.id}
              message={message}
              threadId={threadId}
              showAuthor={shared}
            />
          );
        }
        if (message.role === 'notice') {
          return <NoticeRow key={message.id} message={message} />;
        }
        return (
          <AssistantTurn
            key={message.id}
            tools={message.tools}
            text={message.text}
            steps={message.steps}
            status={null}
            outcome={message.outcome}
            artifacts={artifacts}
            onOpenArtifact={onOpenArtifact}
          />
        );
      })}
      {turn && (
        <AssistantTurn
          tools={turn.tools}
          text={turn.text}
          steps={turn.steps}
          status={turn.status ?? 'Working…'}
          outcome={null}
          artifacts={artifacts}
          onOpenArtifact={onOpenArtifact}
        />
      )}
      {!turn && awaiting && (
        <div className="flex items-center gap-2 font-mono text-caption text-muted-foreground">
          <Dot pulse className="text-warning" />
          <Shimmer>Waiting for mate…</Shimmer>
        </div>
      )}
      {notice && (
        <Alert variant="warning" role="status" className="py-2 font-mono">
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}

export type { LiveTurn };
