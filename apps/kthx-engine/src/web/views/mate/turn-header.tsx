import * as Popover from '@radix-ui/react-popover';
import {
  Activity,
  AlarmClockOff,
  Archive,
  ArrowUpRight,
  Bell,
  BellRing,
  BookText,
  Brain,
  ChevronDown,
  CircleAlert,
  Hourglass,
  LoaderCircle,
  MoonStar,
  Play,
  Server,
  Trash2,
} from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { Checkpoint } from '../../ui/ai-elements/checkpoint.tsx';
import { ContextRing } from '../../ui/ai-elements/context.tsx';
import { Button } from '../../ui/button.tsx';
import { CopyButton } from '../../ui/copy.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import { cn } from '../../ui/utils.ts';
import {
  checkpointText,
  idleCheckpoint,
  lifecycleSection,
  toolStatus,
  wakeCopy,
  wakeDeadline,
} from './lib/activity.ts';
import type { Message, Thread, ToolCall } from './lib/types.ts';

export type ContextTarget =
  | { section: 'turn'; messageId?: string }
  | { section: 'sandbox' };
export type OpenContext = (target: ContextTarget) => void;

export function WorkerDetails({
  sandbox,
  workerMetricsUrl,
}: Pick<Thread, 'sandbox' | 'workerMetricsUrl'>) {
  if (!sandbox) return null;
  const metrics =
    workerMetricsUrl?.startsWith('https://') && URL.canParse(workerMetricsUrl)
      ? workerMetricsUrl
      : null;
  const pod = metrics ? new URL(metrics).searchParams.get('var-pod') : null;
  return (
    <>
      <span className="break-all font-mono text-[11px]">{sandbox}</span>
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
        <Button asChild variant="outline" size="xs" className="col-span-2 mt-1">
          <a href={metrics} target="_blank" rel="noopener noreferrer">
            <Activity aria-hidden="true" /> Grafana{' '}
            <ArrowUpRight aria-hidden="true" />
          </a>
        </Button>
      )}
    </>
  );
}

export function pendingWake(messages: readonly Message[]) {
  let wake: Message | undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.role === 'notice' && message.text.startsWith('⏰ ')) {
      wake = message;
      break;
    }
  }
  if (!wake || !/^⏰ (checking back at |watching PR #)/.test(wake.text))
    return null;
  return wake;
}

export function PendingWake({ messages }: { messages: readonly Message[] }) {
  const wake = pendingWake(messages);
  const due = wakeDeadline(wake?.text ?? '');
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!Number.isFinite(due)) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, [due]);
  if (!wake) return null;
  const { Icon, tone } = wakeStyle(wake.text);
  return (
    <div
      role="status"
      className="flex min-w-0 items-center gap-1.5 text-xs font-medium [overflow-wrap:anywhere]"
    >
      <Icon aria-hidden="true" className={cn('size-4 shrink-0', tone)} />
      <span
        title={Number.isFinite(due) ? wakeCopy(wake.text).summary : undefined}
        className={tone}
      >
        {wakeCopy(wake.text, now).summary}
      </span>
    </div>
  );
}

export function WakeCheckpoint({ text, at }: { text: string; at: string }) {
  const { summary, detail } = wakeCopy(text);
  const { Icon, tone } = wakeStyle(text);
  const cancelled = Icon === AlarmClockOff;
  if (cancelled && !detail) {
    return (
      <span className="inline-flex flex-wrap items-center gap-x-1.5 text-xs text-primary">
        <AlarmClockOff aria-hidden="true" className="size-3.5" />
        Follow-up cancelled
        <Timestamp
          at={at}
          className="text-muted-foreground tabular-nums before:mr-1.5 before:content-['·']"
        />
      </span>
    );
  }
  const icon = <Icon aria-hidden="true" className="size-4 shrink-0" />;
  const label = (
    <span
      className={cn(
        'inline-flex min-w-0 items-center gap-1.5 py-0 text-xs',
        tone,
      )}
    >
      {icon}
      <span className="min-w-0 text-left font-medium text-pretty [overflow-wrap:anywhere]">
        {summary}
      </span>
      <Timestamp
        at={at}
        localTitle
        className="text-muted-foreground shrink-0 tabular-nums"
      />
      {detail && (
        <ChevronDown
          aria-hidden="true"
          className="size-3 shrink-0 group-open/wake:rotate-180"
        />
      )}
    </span>
  );
  if (!detail) return label;
  return (
    <details className="group/wake min-w-0 w-fit max-w-full">
      <summary className="cursor-pointer list-none rounded-sm hover:underline [&::-webkit-details-marker]:hidden">
        {label}
      </summary>
      <p className="max-w-prose whitespace-pre-wrap py-1 pl-5 text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
        {detail}
      </p>
    </details>
  );
}

export function IdleCheckpoint({
  worker,
  onOpen,
  label,
  details,
  minutes,
  at,
}: {
  worker?: string;
  onOpen?: OpenContext;
  label: string;
  details: string[];
  minutes: string | null;
  at: string;
}) {
  const { Icon, tone } = idleStyle(label);
  return (
    <Checkpoint className={tone}>
      <span className="min-w-0 text-muted-foreground text-balance [overflow-wrap:anywhere]">
        <span
          className={cn(
            'inline-flex items-center gap-1.5 align-bottom font-medium',
            tone,
          )}
        >
          <Icon aria-hidden="true" className="size-3.5 shrink-0" />
          {worker && onOpen ? (
            <button
              type="button"
              title="Open runtime in Workbench"
              aria-description={worker}
              onClick={() => onOpen({ section: 'sandbox' })}
              className="hover:underline"
            >
              {label}
            </button>
          ) : (
            label
          )}
        </span>
        {minutes && ` · ${minutes} min idle`}
        {details.filter(Boolean).map((detail, i) => (
          <span key={i}> · {detail}</span>
        ))}{' '}
        <Timestamp
          at={at}
          localTitle
          className="whitespace-nowrap tabular-nums before:mr-1 before:content-['·']"
        />
      </span>
    </Checkpoint>
  );
}

export function ContextByline({
  models,
  usage,
  compressed,
  onOpen,
}: {
  models: readonly string[];
  usage?: ToolCall['context'];
  compressed: boolean;
  onOpen?: () => void;
}) {
  const [open, setOpen] = useState(false);
  if (!usage && !compressed) return null;
  const prompt = usage?.sizes?.find(({ label }) => label === 'Prompt')?.tokens;
  const tools = usage?.sizes?.filter(
    ({ label }) => label === 'Other tools' || label.startsWith('MCP · '),
  );
  const toolTokens = tools?.length
    ? tools.reduce((sum, size) => sum + size.tokens, 0)
    : undefined;
  const other = Math.max(
    0,
    (usage?.used ?? 0) - (prompt ?? 0) - (toolTokens ?? 0),
  );
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        type="button"
        title="Context details"
        aria-description={models.length ? models.join(' → ') : undefined}
        className="inline-flex min-h-11 shrink-0 items-center rounded-md px-1.5 text-xs text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:min-h-8"
      >
        {usage ? (
          <ContextRing {...usage} />
        ) : (
          <BookText aria-hidden="true" className="size-4" />
        )}
        <span className="sr-only">Context details</span>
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
            aria-label="Context breakdown"
            side="top"
            align="start"
            sideOffset={5}
            collisionPadding={10}
            className="z-50 w-[min(16rem,calc(100vw-20px))] space-y-2 rounded-xl border bg-popover p-3 text-xs text-popover-foreground shadow-xl"
          >
            <div className="flex items-center justify-between gap-2 font-semibold">
              <span>Context</span>
              {usage && <ContextRing {...usage} />}
            </div>
            {usage && (
              <>
                <div
                  aria-hidden="true"
                  className="h-1.5 overflow-hidden rounded-full bg-muted"
                >
                  <div
                    className="flex h-full"
                    style={{
                      width: `${Math.min(100, (100 * usage.used) / usage.limit)}%`,
                    }}
                  >
                    <span
                      className="bg-primary"
                      style={{ flex: prompt ?? 0 }}
                    />
                    <span
                      className="bg-status-live"
                      style={{ flex: toolTokens ?? 0 }}
                    />
                    <span
                      className="bg-status-building"
                      style={{ flex: other }}
                    />
                  </div>
                </div>
                <p className="text-muted-foreground">
                  {usage.used.toLocaleString()} / {usage.limit.toLocaleString()}{' '}
                  tokens ·{' '}
                  {Math.max(0, usage.limit - usage.used).toLocaleString()} left
                </p>
                {(prompt !== undefined || toolTokens !== undefined) && (
                  <div className="flex flex-wrap gap-x-3 gap-y-1">
                    {prompt !== undefined && (
                      <span className="text-primary">
                        Prompt {prompt.toLocaleString()}
                      </span>
                    )}
                    {toolTokens !== undefined && (
                      <span className="text-status-live">
                        Tools {toolTokens.toLocaleString()}
                      </span>
                    )}
                    <span className="text-status-building">
                      Other {other.toLocaleString()}
                    </span>
                  </div>
                )}
              </>
            )}
            {compressed && <p>Earlier messages summarized</p>}
            {onOpen && (
              <Popover.Close asChild>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={onOpen}
                >
                  Inspect in Workbench
                </Button>
              </Popover.Close>
            )}
          </Popover.Content>
        </Popover.Portal>
      )}
    </Popover.Root>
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
        ready ? 'text-status-live' : 'text-status-building',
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

export function BylinePopover({
  label,
  trigger,
  children,
  onChange,
}: {
  label: string;
  trigger: ReactNode;
  children: ReactNode;
  onChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        onChange?.(value);
      }}
    >
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      {open && (
        <Popover.Portal forceMount container={document.body}>
          <Popover.Content
            forceMount
            side="top"
            align="start"
            sideOffset={5}
            collisionPadding={10}
            aria-label={label}
            className="z-50 max-h-[min(70dvh,var(--radix-popover-content-available-height))] w-[min(21rem,90vw)] space-y-3 overflow-y-auto rounded-xl border bg-popover p-3 text-xs text-popover-foreground shadow-xl"
          >
            {children}
          </Popover.Content>
        </Popover.Portal>
      )}
    </Popover.Root>
  );
}

export function SandboxIndicator({
  tool,
  live = false,
  worker,
  checkpoints,
  workerMetricsUrl,
  rest,
}: {
  tool?: ToolCall;
  live?: boolean;
  worker?: string;
  checkpoints?: ReactNode;
  workerMetricsUrl?: string | null;
  rest?: 'sleeping' | 'waking';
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
  const label =
    rest === 'sleeping'
      ? 'Sleeping · Reply to wake'
      : rest === 'waking'
        ? 'Waking up…'
        : failed
          ? 'Sandbox failed'
          : ready
            ? tool
              ? 'Sandbox ready'
              : 'Sandbox attached'
            : running
              ? (phases.get(title) ??
                title.replace(
                  'waiting for a free worker',
                  'Waiting for a sandbox',
                ))
              : `${title} · ${status}`;

  if (failed)
    return (
      <section aria-label="Infrastructure" className="w-full">
        <Checkpoint
          className="text-destructive"
          aria-live={live ? 'polite' : undefined}
        >
          <span className="min-w-0 text-balance [overflow-wrap:anywhere]">
            <strong className="inline-flex items-center gap-1.5 align-bottom">
              <CircleAlert className="size-4 shrink-0" aria-hidden="true" />
              {label}
              {reason && ':'}
            </strong>
            {reason && ` ${reason}`}
          </span>
        </Checkpoint>
      </section>
    );
  return (
    <BylinePopover
      label="Sandbox and runtime"
      trigger={
        <button
          type="button"
          title="Sandbox details"
          data-slot="sandbox-glyph"
          aria-description={worker}
          className={cn(
            'grid size-10 shrink-0 place-items-center rounded-md hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring',
            running && 'sandbox-spooling',
            live && ready && !rest && 'motion-safe:animate-sandbox-ready',
          )}
        >
          {rest === 'sleeping' ? (
            <MoonStar aria-hidden="true" className="size-5 text-primary" />
          ) : rest === 'waking' ? (
            <LoaderCircle
              aria-hidden="true"
              className="size-5 text-status-building motion-safe:animate-spin"
            />
          ) : (
            <SandboxStack ready={ready} live={live} />
          )}
          <span className="sr-only">{label}</span>
        </button>
      }
    >
      <strong>{label}</strong>
      {checkpoints}
      {worker && (
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1">
          <WorkerDetails sandbox={worker} workerMetricsUrl={workerMetricsUrl} />
        </div>
      )}
    </BylinePopover>
  );
}

function idleStyle(label: string) {
  const Icon =
    label === 'Snapshot deleted' || label === 'Snapshot expired'
      ? Trash2
      : label === 'Sandbox resumed' || label === 'Snapshot restored'
        ? Play
        : label.startsWith('Snapshot') || label === 'Sandbox archived'
          ? Archive
          : MoonStar;

  return { Icon, tone: Icon === Play ? 'text-status-live' : 'text-primary' };
}
function wakeStyle(text: string) {
  if (text.startsWith('⏰ wake cancelled'))
    return { Icon: AlarmClockOff, tone: 'text-primary' };
  if (/^⏰ (wake(?:\n|$)|PR #)/.test(text))
    return { Icon: BellRing, tone: 'text-status-live' };
  return {
    Icon: Hourglass,
    tone: text.startsWith('⏰ watching PR #')
      ? 'text-status-building'
      : 'text-primary',
  };
}
export function noticeStyle(text: string) {
  const idle = idleCheckpoint(text);
  if (idle) return idleStyle(idle.label);
  if (text.startsWith('⏰ ')) return wakeStyle(text);
  if (text.startsWith('⚠️'))
    return { Icon: CircleAlert, tone: 'text-status-failed' };
  if (text.startsWith('⏳'))
    return { Icon: Hourglass, tone: 'text-status-building' };
  return {
    Icon: text.startsWith('🔄')
      ? Brain
      : lifecycleSection(text)
        ? Server
        : Bell,
    tone: 'text-primary',
  };
}
