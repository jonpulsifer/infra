import {
  Activity,
  AlarmClockOff,
  Archive,
  ArrowUpRight,
  BellRing,
  BookText,
  ChevronDown,
  CircleAlert,
  Hourglass,
  MoonStar,
  Play,
  Trash2,
} from 'lucide-react';
import { Checkpoint } from '../../ui/ai-elements/checkpoint.tsx';
import { ContextRing } from '../../ui/ai-elements/context.tsx';
import { Button } from '../../ui/button.tsx';
import { CopyButton } from '../../ui/copy.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import { cn } from '../../ui/utils.ts';
import { checkpointText, toolStatus, wakeCopy } from './lib/activity.ts';
import type { SandboxState, Thread, ToolCall } from './lib/types.ts';
import { sandboxStateMeta } from './snapshot-panel.tsx';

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
    <span className="inline-flex min-w-0 items-center gap-2 py-1">
      {icon}
      <span className="min-w-0 text-left font-medium text-pretty [overflow-wrap:anywhere]">
        {summary}
      </span>
      <Timestamp at={at} localTitle className="shrink-0 tabular-nums" />
      {detail && (
        <ChevronDown
          aria-hidden="true"
          className="size-3 shrink-0 group-open/wake:rotate-180"
        />
      )}
    </span>
  );
  if (!detail) return <Checkpoint>{label}</Checkpoint>;
  return (
    <details className="group/wake min-w-0">
      <summary className="cursor-pointer list-none rounded-sm hover:[&_span]:text-foreground [&::-webkit-details-marker]:hidden">
        <Checkpoint>{label}</Checkpoint>
      </summary>
      <p className="mx-auto w-fit max-w-prose whitespace-pre-wrap px-4 py-1 text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
        {detail}
      </p>
    </details>
  );
}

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

  return (
    <Checkpoint>
      <span className="min-w-0 text-balance [overflow-wrap:anywhere]">
        <span className="inline-flex items-center gap-1.5 align-bottom font-medium">
          <Icon aria-hidden="true" className="size-3.5 shrink-0" />
          {label}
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
  onOpen: () => void;
}) {
  if (!usage && !compressed) return null;
  return (
    <button
      type="button"
      onClick={onOpen}
      title="Inspect turn in Workbench"
      aria-description={models.length ? models.join(' → ') : undefined}
      className="inline-flex min-h-8 shrink-0 items-center rounded-md px-1.5 text-xs text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:min-h-7 @max-md/activity:text-[11px]"
    >
      {usage ? (
        <ContextRing {...usage} />
      ) : (
        <BookText aria-hidden="true" className="size-4" />
      )}
      {compressed && (
        <span className="sr-only">Earlier messages summarized</span>
      )}
      <span className="sr-only">Context details</span>
    </button>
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

export function SandboxControls({
  state,
  worker,
  onOpen,
}: {
  state: SandboxState;
  worker?: string;
  onOpen?: OpenContext;
}) {
  const label = `Sandbox controls · ${sandboxStateMeta(state).label}`;
  const Icon = state === 'suspended' ? MoonStar : Archive;
  return (
    <button
      type="button"
      title="Open checkpoints in Workbench"
      aria-description={worker}
      onClick={() => onOpen?.({ section: 'sandbox' })}
      className="ml-auto inline-flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      {state === 'active' ? (
        <SandboxStack ready live={false} />
      ) : (
        <Icon aria-hidden="true" className="size-5 text-primary" />
      )}
      <span className="sr-only">{label}</span>
    </button>
  );
}

export function SandboxCheckpoint({
  compact = false,
  tool,
  live = false,
  worker,
  onOpen,
}: {
  compact?: boolean;
  tool?: ToolCall;
  live?: boolean;
  worker?: string;
  onOpen?: OpenContext;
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
  const details = worker && (ready || running);
  const content = (
    <>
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
    </>
  );
  const style = cn(
    'inline-flex min-w-0 max-w-full items-center gap-2 rounded-md px-2 py-0.5 font-medium [overflow-wrap:anywhere]',
    compact && 'min-h-7 px-1.5 sm:min-h-6',
    running ? 'bg-primary/10 text-primary' : !ready && 'text-destructive',
    live && ready && 'motion-safe:animate-sandbox-ready',
  );
  return (
    <section
      aria-label="Infrastructure"
      className={compact ? 'shrink-0' : 'min-w-0 flex-1 basis-64'}
    >
      <Checkpoint
        className={cn(
          running && 'sandbox-spooling',
          compact && 'gap-0 py-0 before:hidden after:hidden',
        )}
        aria-live={live ? 'polite' : undefined}
      >
        {details ? (
          <button
            type="button"
            className={cn(
              style,
              'hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring',
            )}
            title={
              compact
                ? `${label} · Open runtime in Workbench`
                : 'Open runtime in Workbench'
            }
            aria-description={worker}
            onClick={() => onOpen?.({ section: 'sandbox' })}
          >
            {content}
          </button>
        ) : (
          <span className={style} title={compact ? label : undefined}>
            {content}
          </span>
        )}
      </Checkpoint>
    </section>
  );
}
