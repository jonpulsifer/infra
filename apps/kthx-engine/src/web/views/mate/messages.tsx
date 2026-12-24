import * as Popover from '@radix-ui/react-popover';
import * as Tooltip from '@radix-ui/react-tooltip';
import {
  AppWindow,
  Check,
  Copy,
  Radio,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import {
  type ComponentProps,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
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
import { AgentActivity } from './activity.tsx';
import { AgentMark } from './agent-mark.tsx';
import { Decision, parseDecision } from './decision.tsx';
import {
  actionTools,
  activityReport,
  checkpointText,
  idleCheckpoint,
  lifecycleSection,
  timelineOnly,
  toolStatus,
  turnActivity,
} from './lib/activity.ts';
import type { LiveTurn, ThreadView } from './lib/events.ts';
import { messageReferences } from './lib/references.ts';
import type { Artifact, Message, Outcome } from './lib/types.ts';
import {
  BylinePopover,
  ContextByline,
  IdleCheckpoint,
  noticeStyle,
  type OpenContext,
  PendingWake,
  pendingWake,
  SandboxIndicator,
  WakeCheckpoint,
} from './turn-header.tsx';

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
          aria-label="Sites"
          title="Sites"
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
            aria-label="Sites"
            side="top"
            align="end"
            sideOffset={5}
            collisionPadding={10}
            className="z-50 max-h-64 w-[min(16rem,80vw)] overflow-y-auto rounded-xl border bg-popover p-2 text-popover-foreground shadow-xl"
          >
            <p className="px-2 py-1 text-xs font-medium">Sites</p>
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
        <Check className="size-3.5 text-status-live" />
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

function sameGroup(message: Message, other?: Message) {
  const author = message.authorId ?? message.author;
  return (
    !!author &&
    other?.role === 'user' &&
    other.kind === message.kind &&
    (other.authorId ?? other.author) === author &&
    other.authorName === message.authorName &&
    Math.abs(Date.parse(message.createdAt) - Date.parse(other.createdAt)) <
      5 * 60_000
  );
}
function UserBubble({
  continues,
  message,
  threadId,
  showAuthor = false,
}: {
  readonly message: Message;
  readonly threadId: string | null;
  readonly continues: boolean;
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
          className={cn(
            'block text-right text-[10px] leading-none tabular-nums text-muted-foreground',
            continues && 'max-sm:sr-only',
          )}
        />
      </MessageContent>
    </AIMessage>
  );
}

type BylineActions = {
  onOpenContext?: OpenContext;
  onInspectSubagent?: (subagentId: string) => void;
};

function bubbleProgress(turn: LiveTurn) {
  const connection =
    /^🔌\uFE0F? connecting to the (?:worker|agent)(?:…|\.\.\.)?$/u;
  if (
    connection.test(turn.status ?? '') ||
    turn.tools.some(
      (tool) =>
        tool.id === 'sandbox' &&
        tool.state === 'in_progress' &&
        connection.test(tool.title),
    )
  )
    return 'Connecting…';
  const phase =
    turn.status?.startsWith('↪️ ') &&
    turn.steps.some(
      (step) => step.startsWith('Model: ') && step.includes(' · Fallback:'),
    )
      ? 'Thinking…'
      : progressLabel(turn);
  if (phase && phase !== 'Thinking…') return phase;
  const { entries } = turnActivity(
    actionTools(turn.tools),
    turn.steps,
    turn.text,
  );
  const update = entries.filter((entry) => entry.kind === 'update').at(-1);
  if (update) return update.text;
  if (phase) return phase;
  const running = activityReport(entries, true)
    .attempts.filter((attempt) => attempt.status === 'Running')
    .at(-1);
  const subagent = running?.call.subagent;
  if (subagent) return `Asking ${subagent.agent || subagent.role}…`;
  switch (running?.label) {
    case 'Check CI':
      return 'Checking CI…';
    case 'Run tests':
      return 'Running tests…';
    case 'Search':
      return 'Searching…';
    case 'Edit files':
      return 'Editing files…';
    case 'Verify changes':
      return 'Checking changes…';
    default:
      return 'Working…';
  }
}

function AgentBubble({
  label,
  children,
  phase,
  active,
}: {
  label: string;
  children: ReactNode;
  phase: string;
  active: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [visible, setVisible] = useState(active);
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const previous = useRef(active);
  useEffect(() => {
    const show = active || previous.current;
    previous.current = active;
    setVisible(show);
    if (active || !show) return;
    const timer = setTimeout(() => setVisible(false), 2400);
    return () => clearTimeout(timer);
  }, [phase, active]);

  return (
    <Tooltip.Provider>
      <Tooltip.Root
        open={!open && (visible || hover || focus)}
        disableHoverableContent
      >
        <BylinePopover
          label="Agent activity"
          onChange={setOpen}
          trigger={
            <Tooltip.Trigger asChild>
              <button
                type="button"
                aria-label={label}
                data-slot="agent-avatar"
                aria-describedby={id}
                className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-md focus-visible:ring-2 focus-visible:ring-ring"
                onPointerEnter={(e) => setHover(e.pointerType === 'mouse')}
                onPointerLeave={() => setHover(false)}
                onFocus={(e) =>
                  setFocus(e.currentTarget.matches(':focus-visible'))
                }
                onBlur={() => setFocus(false)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setVisible(false);
                    setHover(false);
                    setFocus(false);
                  }
                }}
              >
                {children}
              </button>
            </Tooltip.Trigger>
          }
        >
          <strong>{label}</strong>
          <p aria-live="polite">{phase}</p>
        </BylinePopover>
        <span id={id} role="tooltip" aria-live="polite" className="sr-only">
          {phase}
        </span>
        <Tooltip.Portal>
          <Tooltip.Content
            aria-hidden="true"
            side="top"
            align="start"
            sideOffset={3}
            collisionPadding={8}
            hideWhenDetached
            className="pointer-events-none z-40 w-max max-w-[min(20rem,80vw)] rounded-xl border bg-popover px-3 py-1.5 text-xs text-popover-foreground shadow-lg [overflow-wrap:anywhere] motion-safe:animate-in motion-safe:zoom-in-95"
          >
            {phase === 'Connecting…' && (
              <Radio
                aria-hidden="true"
                className="mr-1.5 inline-block size-4 text-status-live motion-safe:animate-pulse"
              />
            )}
            {phase}
            <Tooltip.Arrow className="fill-popover" width={12} height={6} />
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
}
export function ComposerByline({
  closed = false,
  checkpoints,
  view,
  queued,
  children,
  avatar,
  agentLabel = 'Agent',
  ...actions
}: BylineActions & {
  closed?: boolean;
  checkpoints?: ReactNode;
  view: ThreadView;
  queued: boolean;
  children?: ReactNode;
  avatar?: ComponentProps<typeof AgentMark>;
  agentLabel?: string;
}) {
  const { turn, awaiting } = view;
  const latest = view.messages.at(-1);
  const active = !!turn || awaiting || queued;
  const sleeping =
    closed ||
    view.sandboxState === 'suspended' ||
    view.sandboxState === 'snapshotted';
  const watching = !turn && !awaiting && pendingWake(view.messages);
  const waking =
    sleeping &&
    active &&
    !queued &&
    !turn?.text &&
    !turn?.tools.some((tool) => tool.id === 'sandbox');
  const phase = queued
    ? 'Queued…'
    : turn
      ? bubbleProgress(turn)
      : awaiting
        ? 'Starting…'
        : latest?.role !== 'assistant'
          ? 'Ready when you are.'
          : latest.outcome === 'failed'
            ? 'Something went wrong.'
            : latest.outcome === 'stopped'
              ? 'Stopped.'
              : 'All done!';
  const sandbox = turn?.tools.find((tool) => tool.id === 'sandbox');
  const rest = waking ? 'waking' : sleeping && !active ? 'sleeping' : undefined;
  const worker =
    view.sandboxState === 'none' ? undefined : (view.sandbox ?? undefined);
  return (
    <>
      <AgentBubble
        label={agentLabel}
        phase={rest === 'sleeping' ? 'Sleeping' : phase}
        active={active}
      >
        {avatar && (
          <AgentMark
            {...avatar}
            pose={rest === 'sleeping' ? 'sleep' : avatar.pose}
          />
        )}
      </AgentBubble>
      {(rest || worker || sandbox) && sandbox?.state !== 'error' && (
        <SandboxIndicator
          tool={sandbox}
          live={!!turn}
          rest={rest}
          worker={worker}
          workerMetricsUrl={view.workerMetricsUrl}
          checkpoints={checkpoints}
        />
      )}
      {watching && <PendingWake messages={view.messages} />}
      {turn ? (
        <TurnByline turn={turn} composer {...actions}>
          {children}
        </TurnByline>
      ) : (
        <div className="ml-auto shrink-0">{children}</div>
      )}
    </>
  );
}

function TurnByline({
  worker,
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
  worker?: string;
}) {
  const live = 'status' in turn;
  const { entries, models } = turnActivity(
    actionTools(turn.tools),
    turn.steps,
    text,
  );

  const sandbox = turn.tools.find((tool) => tool.id === 'sandbox');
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
          mobileAction={copy && <CopyTextAction text={text} />}
          model={composer ? undefined : models.at(-1)}
          report={activityReport(entries, live)}
          models={models}
          live={live}
          onInspectSubagent={onInspectSubagent}
        />
      )}

      {!composer && (sandbox ? sandbox.state === 'complete' : worker) && (
        <SandboxIndicator tool={sandbox} worker={worker} />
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
      {copy && (
        <div className="hidden sm:contents">
          <CopyTextAction text={text} />
        </div>
      )}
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

function sandboxStart(messages: readonly Message[], end: number) {
  for (let i = end - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.role !== 'notice') break;
    const idle = idleCheckpoint(message.text);
    if (!idle) continue;
    if (idle.label === 'Sandbox resumed' || idle.label === 'Snapshot restored')
      return message;
    if (idle.released || idle.label === 'Sandbox suspended') break;
  }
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
      {!live && (
        <TurnByline
          turn={turn}
          text={text}
          worker={worker}
          copy={!!text && !live}
          onOpenContext={onOpenContext}
          onInspectSubagent={onInspectSubagent}
        />
      )}
      {sandbox && toolStatus(sandbox, live) === 'Failed' && (
        <SandboxIndicator tool={sandbox} live={live} />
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

function NoticeRow({
  message,
  worker,
  onOpen,
}: {
  readonly message: Message;
  worker?: string;
  onOpen?: OpenContext;
}) {
  const idle = idleCheckpoint(message.text);
  if (idle)
    return (
      <IdleCheckpoint
        worker={worker}
        onOpen={onOpen}
        {...idle}
        at={message.createdAt}
      />
    );
  if (message.text.startsWith('🔄 Crew restarted · '))
    return (
      <div
        role="status"
        className="flex items-center justify-center gap-2 text-xs text-muted-foreground"
      >
        <RefreshCw aria-hidden="true" className="size-3.5 shrink-0" />
        <span>{checkpointText(message.text)}</span>
      </div>
    );
  const section = lifecycleSection(message.text);
  if (section === 'Wake timer')
    return <WakeCheckpoint text={message.text} at={message.createdAt} />;
  const { Icon, tone } = noticeStyle(message.text);
  if (section)
    return (
      <section aria-label={section} className="w-full">
        <Checkpoint className={tone}>
          <CheckpointIcon>
            <Icon aria-hidden="true" className="size-3.5" />
          </CheckpointIcon>
          <span className="shrink-0 font-medium">{section}</span>
          <span className="min-w-0 text-muted-foreground whitespace-pre-line [overflow-wrap:anywhere]">
            {checkpointText(message.text)}
          </span>
        </Checkpoint>
      </section>
    );
  return (
    <Checkpoint role="note" className={tone}>
      <CheckpointIcon>
        <Icon aria-hidden="true" className="size-3.5" />
      </CheckpointIcon>
      <span className="min-w-0 text-muted-foreground whitespace-pre-line [overflow-wrap:anywhere]">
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
  const activeWake = pendingWake(messages);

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
  const current = turn ?? latest;
  const currentStart = current?.tools.some(
    (tool) => tool.id === 'sandbox' && tool.state === 'complete',
  )
    ? sandboxStart(
        messages,
        !turn && latest ? messages.lastIndexOf(latest) : messages.length,
      )
    : undefined;
  return (
    <>
      {messages.map((message, index) => {
        if (
          (message === activeWake
            ? !turn && !awaiting
            : message.role === 'notice' &&
              message.text.startsWith('⏰ watching PR #')) ||
          message === staleRelease ||
          failureNotice(messages[index - 1], message)
        )
          return null;
        const next = messages[index + 1];
        if (message.role === 'user') {
          const previous = messages[index - 1];
          const grouped = sameGroup(message, previous);
          return (
            <ConversationItem
              className={grouped ? 'max-sm:-mt-2' : undefined}
              key={message.id}
              messageId={message.id}
            >
              <UserBubble
                continues={sameGroup(message, next)}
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
          if (timelineOnly(message.text)) return null;
          return (
            <ConversationItem key={message.id} messageId={message.id}>
              <NoticeRow
                message={message}
                worker={message === currentStart ? worker : undefined}
                onOpen={onOpenContext}
              />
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
            turn={turn}
            artifacts={artifacts}
            onInspectSubagent={onInspectSubagent}
          />
        </ConversationItem>
      )}

      {view.delivery && (
        <ConversationItem messageId="delivery">
          <Alert role="status" className="py-2">
            <AlertDescription>{view.delivery}</AlertDescription>
          </Alert>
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
