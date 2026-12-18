import * as Dialog from '@radix-ui/react-dialog';
import {
  Activity,
  AlarmClockOff,
  Archive,
  ArrowUpRight,
  BellRing,
  BookText,
  ChevronDown,
  CircleAlert,
  Gauge,
  Hourglass,
  MoonStar,
  Play,
  Server,
  Trash2,
} from 'lucide-react';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Checkpoint } from '../../ui/ai-elements/checkpoint.tsx';
import { ContextDetails, ContextRing } from '../../ui/ai-elements/context.tsx';
import { Dot } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { CopyButton } from '../../ui/copy.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import { cn } from '../../ui/utils.ts';
import { ContextInspectorSummary } from './context-inspector.tsx';
import { checkpointText, toolStatus, wakeCopy } from './lib/activity.ts';
import type { SandboxState, Thread, ToolCall } from './lib/types.ts';
import { sandboxStateMeta } from './snapshot-panel.tsx';

export type Worker = Pick<Thread, 'sandbox' | 'workerMetricsUrl'> & {
  release?: { text: string; createdAt: string };
};

export function WorkerDetails({
  sandbox,
  workerMetricsUrl,
  expanded = false,
}: Worker & { expanded?: boolean }) {
  if (!sandbox) return null;
  const metrics =
    workerMetricsUrl?.startsWith('https://') && URL.canParse(workerMetricsUrl)
      ? workerMetricsUrl
      : null;
  const pod =
    expanded && metrics ? new URL(metrics).searchParams.get('var-pod') : null;
  return (
    <>
      <span
        className={cn(
          'font-mono text-[11px]',
          expanded ? 'break-all' : 'truncate',
        )}
        title={sandbox}
      >
        {sandbox}
      </span>
      <CopyButton label="worker name" value={sandbox} />
      {pod && pod !== sandbox && (
        <>
          <span className="break-all font-mono text-[11px]">
            <span className="text-muted-foreground">Pod · </span>
            {pod}
          </span>
          <CopyButton label="pod name" value={pod} />
        </>
      )}
      {metrics && (
        <Button
          asChild
          variant="outline"
          size="xs"
          className={expanded ? 'col-span-2 mt-1' : undefined}
        >
          <a href={metrics} target="_blank" rel="noopener noreferrer">
            <Activity aria-hidden="true" /> Grafana{' '}
            <ArrowUpRight aria-hidden="true" />
          </a>
        </Button>
      )}
    </>
  );
}

function TurnPopover({
  title,
  icon,
  description,
  trigger,
  interactive = false,
  children,
  className,
}: {
  title: string;
  icon: ReactNode;
  description?: string;
  trigger: ReactNode;
  interactive?: boolean;
  children: ReactNode;
  className?: string;
}) {
  const anchor = `--turn-${useId()}`;
  const [open, setOpen] = useState(false);
  const hoverOnly = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  function leave() {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (hoverOnly.current) setOpen(false);
    }, 180);
  }
  function preserveFocus(event: Event) {
    if (hoverOnly.current) event.preventDefault();
  }
  return (
    <Dialog.Root
      modal={false}
      open={open}
      onOpenChange={(next) => {
        if (next) hoverOnly.current = false;
        setOpen(next);
      }}
    >
      <Dialog.Trigger
        style={{ anchorName: anchor }}
        aria-description={description}
        className={cn(
          'inline-flex min-w-0 items-center gap-1 rounded-full outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-expanded:text-foreground',
          className,
        )}
        onPointerEnter={(event) => {
          clearTimeout(timer.current);
          if (!interactive && !open && event.pointerType === 'mouse') {
            hoverOnly.current = true;
            setOpen(true);
          }
        }}
        onPointerLeave={leave}
        onClick={(event) => {
          if (open && hoverOnly.current) {
            event.preventDefault();
            hoverOnly.current = false;
          }
        }}
      >
        {trigger}
        <ChevronDown aria-hidden="true" className="mr-2 size-3 shrink-0" />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Content
          aria-describedby={undefined}
          style={{ positionAnchor: anchor }}
          onPointerEnter={() => clearTimeout(timer.current)}
          onPointerLeave={leave}
          onOpenAutoFocus={
            interactive
              ? (event) => {
                  event.preventDefault();
                  (event.target as HTMLElement).focus();
                }
              : preserveFocus
          }
          onCloseAutoFocus={preserveFocus}
          className="turn-detail fixed z-50 w-fit max-w-[calc(100vw-1.5rem)] rounded-xl border bg-popover p-3 text-popover-foreground shadow-xl motion-safe:animate-in motion-safe:fade-in motion-safe:zoom-in-95"
        >
          <Dialog.Title className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            {icon}
            {title}
          </Dialog.Title>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function WakeCheckpoint({ text, at }: { text: string; at: string }) {
  const { summary, detail } = wakeCopy(text);
  const cancelled = summary === 'Wake cancelled';
  if (cancelled && !detail) {
    return (
      <span className="inline-flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
        <AlarmClockOff aria-hidden="true" className="size-3.5" />
        Follow-up cancelled
        <Timestamp
          at={at}
          className="tabular-nums before:mr-1.5 before:content-['·']"
        />
      </span>
    );
  }
  const started =
    summary.startsWith('Follow-up started') ||
    summary === 'Scheduled follow-up started';
  const Icon = cancelled ? AlarmClockOff : started ? BellRing : Hourglass;
  const icon = (
    <Icon
      aria-hidden="true"
      className={cn('size-4 shrink-0', !cancelled && 'text-primary')}
    />
  );
  const label = (
    <>
      {icon}
      <span className="min-w-0 text-left font-medium [overflow-wrap:anywhere]">
        {summary}
      </span>
      <Timestamp at={at} className="shrink-0 tabular-nums" />
    </>
  );
  return (
    <Checkpoint>
      {detail ? (
        <TurnPopover
          title="Follow-up details"
          description={detail}
          icon={icon}
          className="max-w-full gap-2 py-1 pl-2 hover:bg-secondary aria-expanded:bg-secondary"
          trigger={label}
        >
          <div className="max-h-[50dvh] max-w-sm overflow-y-auto text-left text-xs leading-relaxed [overflow-wrap:anywhere]">
            {detail.split('\n').map((line, i) => (
              <p
                key={`${i}:${line}`}
                className={cn(
                  'py-1',
                  line.startsWith('Commit: ') &&
                    'font-mono text-muted-foreground',
                )}
              >
                {line}
              </p>
            ))}
          </div>
        </TurnPopover>
      ) : (
        <span className="inline-flex min-w-0 items-center gap-2 px-2 py-1">
          {label}
        </span>
      )}
    </Checkpoint>
  );
}

const lifecycleCopy: Record<string, string> = {
  'Sandbox suspended': 'The worker paused with its workspace on disk.',
  'Sandbox resumed': 'The worker resumed with the same workspace on disk.',
  'Sandbox released': 'The worker was removed.',
  'Sandbox archived': 'The workspace was stored and the worker was released.',
  'Snapshot created': 'A copy of the workspace was stored.',
  'Snapshot selected': 'The next worker will restore this snapshot.',
  'Snapshot restored': 'The worker loaded the stored workspace files.',
  'Snapshot deleted': 'This snapshot was removed from the restore list.',
  'Snapshot expired': 'The snapshot reached the end of its retention period.',
  'Session paused': 'Reply to continue with the same chat history.',
};

export function IdleCheckpoint({
  label,
  details,
  minutes,
  at,
}: {
  label: string;
  details: string[];
  minutes: string | null;
  at: string;
}) {
  const Icon =
    label === 'Snapshot deleted' || label === 'Snapshot expired'
      ? Trash2
      : label === 'Sandbox resumed' || label === 'Snapshot restored'
        ? Play
        : label.startsWith('Snapshot') || label === 'Sandbox archived'
          ? Archive
          : MoonStar;
  const instant = new Date(at);
  const valid = Number.isFinite(instant.getTime());
  const icon = (
    <Icon aria-hidden="true" className="size-4 shrink-0 text-primary" />
  );
  return (
    <Checkpoint>
      <TurnPopover
        title={label}
        icon={icon}
        className="flex-wrap justify-center gap-x-2 py-1 pl-2 hover:bg-secondary aria-expanded:bg-secondary"
        trigger={
          <>
            {icon}
            <span className="font-medium">{label}</span>
            {minutes && <span>· {minutes} min idle</span>}
            {valid && (
              <Timestamp
                at={at}
                className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[11px]"
              />
            )}
          </>
        }
      >
        <div className="max-w-72 space-y-2 text-xs leading-relaxed">
          {valid && (
            <time className="block text-muted-foreground" dateTime={at}>
              {instant.toLocaleString(undefined, {
                dateStyle: 'medium',
                timeStyle: 'long',
              })}
            </time>
          )}
          <p>{lifecycleCopy[label]}</p>
          {details.length > 0 && (
            <p className="border-t pt-2 font-mono text-muted-foreground">
              {details.join(' · ')}
            </p>
          )}
        </div>
      </TurnPopover>
    </Checkpoint>
  );
}

export function ContextByline({
  models,
  live,
  usage,
  compressions,
}: {
  models: readonly string[];
  live: boolean;
  usage?: ToolCall['context'];
  compressions: readonly ToolCall[];
}) {
  const current = models.at(-1);
  if (!usage && !compressions.length) return null;
  const switches = models.length - 1;
  return (
    <TurnPopover
      title="Context details"
      icon={<Gauge aria-hidden="true" className="size-3.5" />}
      description={current ? models.join(' → ') : undefined}
      className="min-h-8 max-w-full shrink-0 gap-1.5 pl-1 text-xs text-muted-foreground hover:bg-secondary aria-expanded:bg-secondary sm:min-h-7 @max-md/activity:gap-1 @max-md/activity:text-[11px]"
      trigger={
        <>
          {usage && <ContextRing {...usage} />}
          {compressions.length > 0 && (
            <>
              {!usage && (
                <BookText aria-hidden="true" className="size-4 shrink-0" />
              )}
              <span className="sr-only">Earlier messages summarized</span>
            </>
          )}
          <span className="sr-only">Context details</span>
        </>
      }
    >
      {current && (
        <ol className="max-h-64 space-y-1.5 overflow-y-auto pt-1 text-xs">
          {models.map((model, i) => {
            const last = i === switches;
            return (
              <li key={i} className="flex items-center gap-2">
                <Dot
                  hollow={!last}
                  pulse={last && live}
                  className={last ? 'text-primary' : 'text-muted-foreground'}
                />
                <code
                  className={cn(
                    'min-w-0 [overflow-wrap:anywhere]',
                    !last && 'text-muted-foreground',
                  )}
                >
                  {model}
                </code>
                {last && (
                  <span className="ml-auto text-primary">
                    {live ? 'Active' : 'Last'}
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {usage && (
        <div className={current ? 'mt-2 border-t pt-2' : undefined}>
          <ContextDetails {...usage} />
          {usage.inspector && (
            <div className="mt-2 border-t pt-2">
              <ContextInspectorSummary data={usage.inspector} />
            </div>
          )}
        </div>
      )}
      {compressions.length > 0 && (
        <div
          className={cn(
            'max-w-64 text-xs',
            (current || usage) && 'mt-2 border-t pt-2',
          )}
        >
          <p className="font-medium">Earlier messages summarized</p>
          <ul className="mt-1 space-y-1 text-muted-foreground">
            {compressions.map((call) => (
              <li key={call.id}>{call.title}</li>
            ))}
          </ul>
        </div>
      )}
    </TurnPopover>
  );
}

const phases = new Map([
  ["resuming this thread's suspended worker", 'Resuming worker'],
  ["waking this thread's worker", 'Waking sandbox'],
  ['grabbing a warm worker', 'Claiming warm sandbox'],
  ['updating its checkout', 'Refreshing checkout'],
  ['asking for a worker', 'Reserving sandbox'],
  ['booting a worker and cloning the repo', 'Booting sandbox · Cloning repo'],
  ['connecting to the worker', 'Connecting to sandbox'],
]);

function SandboxStack({ ready, live }: { ready: boolean; live: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className={cn(
        'size-5 shrink-0 overflow-visible',
        ready ? 'text-status-live' : 'text-primary',
      )}
      fill="currentColor"
    >
      <path d="M1 15.5 12 21l11-5.5V18L12 23.5 1 18Z" opacity=".45" />
      <path d="M1 10.5 12 16l11-5.5V13L12 18.5 1 13Z" opacity=".75" />
      <path d="M1 6.5 12 1l11 5.5V8l-11 5.5L1 8Z" />
      {ready && (
        <path
          d="m8.5 7 2.5 2 4.5-4"
          fill="none"
          stroke="var(--background)"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          pathLength="1"
          strokeDasharray="1"
          className={live ? 'motion-safe:animate-draw' : undefined}
        />
      )}
    </svg>
  );
}

function SandboxDetails({ worker }: { worker: Worker }) {
  return (
    <div className="grid w-[25rem] max-w-[calc(100vw-3.25rem)] grid-cols-[minmax(0,1fr)_auto] items-center gap-1.5">
      <WorkerDetails {...worker} expanded />
      {worker.release && (
        <div className="col-span-2 border-t pt-2 text-xs text-muted-foreground">
          {worker.release.text} · <Timestamp at={worker.release.createdAt} />
        </div>
      )}
    </div>
  );
}

export function SandboxControls({
  state,
  worker,
  children,
}: {
  state: SandboxState;
  worker?: Worker;
  children: ReactNode;
}) {
  const label = `Sandbox controls · ${sandboxStateMeta(state).label}`;
  const Icon = state === 'suspended' ? MoonStar : Archive;
  return (
    <TurnPopover
      interactive
      title="Sandbox controls"
      icon={<Server className="size-3.5" aria-hidden="true" />}
      description={worker?.sandbox ?? undefined}
      className="ml-auto min-h-9 shrink-0 gap-0.5 pl-1.5 text-muted-foreground hover:bg-secondary aria-expanded:bg-secondary"
      trigger={
        <>
          {state === 'active' ? (
            <SandboxStack ready live={false} />
          ) : (
            <Icon aria-hidden="true" className="size-5 text-primary" />
          )}
          <span className="sr-only">{label}</span>
        </>
      }
    >
      <div className="w-[25rem] max-w-[calc(100vw-3.25rem)] space-y-3 text-xs [overflow-wrap:anywhere]">
        {children}
        {worker && <SandboxDetails worker={worker} />}
      </div>
    </TurnPopover>
  );
}

export function SandboxCheckpoint({
  compact = false,
  tool,
  live = false,
  worker,
}: {
  compact?: boolean;
  tool?: ToolCall;
  live?: boolean;
  worker?: Worker;
}) {
  const status = tool ? toolStatus(tool, live) : 'Done';
  const running = status === 'Running';
  const ready = status === 'Done';
  const title = checkpointText(tool?.title ?? '');
  const failed = status === 'Failed';
  const reason = title.replace(
    /^couldn't start a worker: (?:could not start a sandbox: )?/,
    '',
  );
  const label = failed
    ? 'Sandbox failed'
    : ready
      ? tool
        ? 'Sandbox ready'
        : 'Sandbox attached'
      : running
        ? (phases.get(title) ??
          title.replace('waiting for a free worker', 'Waiting for a sandbox'))
        : `${title} · ${status}`;
  const details = worker?.sandbox && (ready || running);
  const content = (
    <span
      title={compact ? label : undefined}
      className={cn(
        'inline-flex min-w-0 items-center gap-2 py-0.5 pl-2 font-medium [overflow-wrap:anywhere]',
        !details && !failed && 'pr-2',
        compact && 'min-h-7 pl-1.5 sm:min-h-6',
      )}
    >
      {running || ready ? (
        <SandboxStack ready={ready} live={live} />
      ) : (
        <CircleAlert className="size-4 shrink-0" aria-hidden="true" />
      )}
      <span
        key={label}
        className={cn(
          compact &&
            (ready ? 'sr-only' : 'max-w-32 truncate @max-xl/activity:sr-only'),
          live && 'motion-safe:animate-rise',
        )}
      >
        {label}
      </span>
    </span>
  );
  return (
    <section
      aria-label="Infrastructure"
      className={compact ? 'shrink-0' : 'min-w-0 flex-1 basis-64'}
    >
      <Checkpoint
        className={cn(
          running && 'sandbox-spooling',
          compact &&
            'gap-0 py-0 before:hidden after:hidden @max-sm/activity:[&_button>svg]:hidden',
        )}
        aria-live={live ? 'polite' : undefined}
      >
        <span
          className={cn(
            'inline-flex min-w-0 max-w-full items-center rounded-full border',
            running
              ? 'border-primary/30 bg-primary/10 text-primary'
              : ready
                ? 'border-transparent'
                : 'border-destructive/20 bg-destructive/5 text-destructive',
            (details || failed) &&
              'hover:border-border hover:bg-secondary has-[[aria-expanded=true]]:border-border has-[[aria-expanded=true]]:bg-secondary',
            live && ready && 'motion-safe:animate-sandbox-ready',
          )}
        >
          {failed ? (
            <TurnPopover
              title="Sandbox startup failed"
              icon={
                <CircleAlert
                  className="size-3.5 text-destructive"
                  aria-hidden="true"
                />
              }
              description={reason}
              trigger={content}
            >
              <p className="max-w-sm text-sm [overflow-wrap:anywhere]">
                {reason}
              </p>
            </TurnPopover>
          ) : details ? (
            <TurnPopover
              title="Current sandbox"
              icon={<Server className="size-3.5" aria-hidden="true" />}
              description={worker.sandbox ?? undefined}
              trigger={content}
            >
              <SandboxDetails worker={worker} />
            </TurnPopover>
          ) : (
            content
          )}
        </span>
      </Checkpoint>
    </section>
  );
}
