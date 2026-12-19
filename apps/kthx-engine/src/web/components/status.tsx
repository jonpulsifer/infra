import {
  AudioLines,
  Check,
  CircleCheck,
  CircleDashed,
  CircleHelp,
  Clock3,
  Loader2,
  MessageCircle,
  MessageCircleMore,
  X,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type { Blame } from '../../adapters/deploy/contract.ts';
import {
  type AppListItem,
  type DeployPhase,
  deployPhaseWord,
  isInFlight,
  type StepStatus,
} from '../../commands/views.ts';
import { Badge, Dot } from '../ui/badge.tsx';
import { cn } from '../ui/utils.ts';
import type { Thread } from '../views/mate/lib/types.ts';

export function toneFor(phase: DeployPhase, faulty: boolean) {
  if (faulty || phase === 'FAILED') return 'destructive' as const;
  if (phase === 'LIVE') return 'success' as const;
  return 'warning' as const;
}

const DOT = {
  success: 'text-emerald-600 dark:text-emerald-400',
  warning: 'text-amber-600 dark:text-amber-400',
  destructive: 'text-destructive',
} as const satisfies Record<ReturnType<typeof toneFor>, string>;

export function PhaseDot({
  phase,
  faulty = false,
}: {
  phase: DeployPhase;
  faulty?: boolean;
}) {
  const word = faulty ? 'Faulty' : deployPhaseWord(phase);
  return (
    <span
      className={cn('inline-flex items-center', DOT[toneFor(phase, faulty)])}
    >
      <Dot pulse={isInFlight(phase)} title={word} />
      <span className="sr-only">{word}</span>
    </span>
  );
}

export type AppDotTone = 'live' | 'building' | 'failed' | 'idle';

const APP_DOT_TONE: Record<AppDotTone, string> = {
  live: 'text-status-live',
  building: 'text-status-building',
  failed: 'text-status-failed',
  idle: 'text-status-idle',
};

export function appDotTone(app: {
  readonly phase: DeployPhase;
  readonly faulty?: boolean;
  readonly deployId?: number;
}): AppDotTone {
  if (app.deployId === undefined && app.phase === 'PENDING') return 'idle';
  const tone = toneFor(app.phase, app.faulty ?? false);
  if (tone === 'success') return 'live';
  if (tone === 'destructive') return 'failed';
  return 'building';
}

export function AppDot({
  app,
  className,
}: {
  readonly app: Parameters<typeof appDotTone>[0];
  readonly className?: string;
}) {
  const tone = appDotTone(app);
  return (
    <Dot
      aria-hidden="true"
      pulse={tone === 'building'}
      hollow={tone === 'idle'}
      className={cn(APP_DOT_TONE[tone], className)}
    />
  );
}

export function SiteDot({
  release,
  className,
}: {
  readonly release: number | null;
  readonly className?: string;
}) {
  const tone: AppDotTone = release === null ? 'idle' : 'live';
  return (
    <Dot
      aria-hidden="true"
      hollow={tone === 'idle'}
      className={cn(APP_DOT_TONE[tone], className)}
    />
  );
}

export type SessionDotTone = 'active' | 'live' | 'quiet' | 'closed';

const SESSION_LIVE_WINDOW_MS = 24 * 60 * 60 * 1000;

export function sessionDotTone(
  thread: Pick<Thread, 'state' | 'updatedAt' | 'callPeers' | 'turns'>,
  nowMs = Date.now(),
): SessionDotTone {
  if (thread.state === 'running' || thread.state === 'queued') return 'active';
  if ((thread.callPeers?.length ?? 0) > 0) return 'live';
  if (thread.state === 'closed') return 'closed';
  const updatedMs = Date.parse(thread.updatedAt);
  if (
    Number.isFinite(updatedMs) &&
    nowMs - updatedMs < SESSION_LIVE_WINDOW_MS
  ) {
    return 'live';
  }
  return 'quiet';
}

export function sessionStatusWord(
  thread: Pick<Thread, 'state' | 'updatedAt' | 'callPeers' | 'turns' | 'wait'>,
) {
  if (thread.state === 'running') return 'Running';
  if (thread.state === 'queued') return 'Queued';
  if ((thread.callPeers?.length ?? 0) > 0) return 'On call';
  if (thread.state === 'closed') return 'Closed';
  if (thread.wait === 'timer') return 'Scheduled follow-up';
  if (thread.wait === 'reply') return 'Your move';
  return sessionDotTone(thread) === 'live' ? 'Active' : 'Idle';
}

const SESSION_DOT_TONE: Record<SessionDotTone, string> = {
  active: 'text-status-building',
  live: 'text-status-live',
  quiet: 'text-status-idle',
  closed: 'text-status-idle',
};

export function SessionIcon({ thread }: { readonly thread: Thread }) {
  const status = sessionStatusWord(thread);
  const Icon = {
    'Scheduled follow-up': Clock3,
    'Your move': CircleHelp,
    Running: Loader2,
    Queued: Clock3,
    'On call': AudioLines,
    Closed: CircleCheck,
    Active: MessageCircleMore,
    Idle: MessageCircle,
  }[status];
  return (
    <span
      title={status}
      aria-hidden="true"
      className={cn(
        'inline-flex',
        status === 'Scheduled follow-up'
          ? 'text-purple-400'
          : status === 'Your move'
            ? 'text-amber-400'
            : SESSION_DOT_TONE[sessionDotTone(thread)],
      )}
    >
      <Icon
        className={cn(
          'size-3.5',
          status === 'Running' && 'motion-safe:animate-spin',
          status === 'On call' && 'motion-safe:animate-pulse',
        )}
      />
    </span>
  );
}

export function SessionDot({
  thread,
  className,
}: {
  readonly thread: Pick<Thread, 'state' | 'updatedAt' | 'callPeers' | 'turns'>;
  readonly className?: string;
}) {
  const tone = sessionDotTone(thread);
  return (
    <Dot
      aria-hidden="true"
      pulse={tone === 'active' || (thread.callPeers?.length ?? 0) > 0}
      hollow={tone === 'quiet'}
      className={cn(SESSION_DOT_TONE[tone], className)}
    />
  );
}

export interface UsageLight {
  readonly turnsToday?: number;
  readonly dailyTurns?: number | null;
  readonly unlimited?: boolean;
  readonly fallback?: boolean;
}

export type UsageDotTone = 'live' | 'building' | 'failed' | 'idle';

export function usageDotTone(usage: UsageLight): UsageDotTone {
  if (usage.fallback) return 'building';
  const turns = usage.turnsToday ?? 0;
  const limit = usage.unlimited ? 0 : (usage.dailyTurns ?? 0);
  if (limit > 0) {
    const ratio = turns / limit;
    if (ratio >= 0.9) return 'failed';
    if (ratio >= 0.7) return 'building';
    if (turns > 0) return 'live';
    return 'idle';
  }
  return turns > 0 ? 'live' : 'idle';
}

export function UsageDot({
  usage,
  className,
}: {
  readonly usage: UsageLight;
  readonly className?: string;
}) {
  const tone = usageDotTone(usage);
  return (
    <Dot
      aria-hidden="true"
      pulse={usage.fallback === true}
      hollow={tone === 'idle'}
      className={cn(APP_DOT_TONE[tone], className)}
    />
  );
}

export function appsSummary(apps: readonly AppListItem[] | undefined): {
  readonly tone: AppDotTone;
  readonly badge: string | null;
  readonly detail: string;
} {
  if (!apps || apps.length === 0) {
    return {
      tone: 'idle',
      badge: null,
      detail: apps ? 'No apps deployed' : 'Loading apps',
    };
  }
  let failed = 0;
  let inFlight = 0;
  let live = 0;
  for (const app of apps) {
    const tone = appDotTone(app);
    if (tone === 'failed') failed += 1;
    else if (tone === 'building') inFlight += 1;
    else if (tone === 'live') live += 1;
  }
  if (failed > 0) {
    return {
      tone: 'failed',
      badge: `${failed} failed`,
      detail: `${failed} failed of ${apps.length}`,
    };
  }
  if (inFlight > 0) {
    return {
      tone: 'building',
      badge: `${inFlight} deploying`,
      detail: `${inFlight} deploying of ${apps.length}`,
    };
  }
  if (live > 0) {
    return {
      tone: 'live',
      badge:
        live === apps.length
          ? `${live} ${live === 1 ? 'app' : 'apps'} live`
          : `${live}/${apps.length} live`,
      detail: `${live} of ${apps.length} live`,
    };
  }
  return {
    tone: 'idle',
    badge: `${apps.length} pending`,
    detail: `${apps.length} pending`,
  };
}

export function AppsSummaryBadge({
  summary,
}: {
  readonly summary: ReturnType<typeof appsSummary>;
}) {
  if (!summary.badge) return null;
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-full bg-current/10 px-1.5 py-0.5 text-[10px] font-medium tabular-nums',
        APP_DOT_TONE[summary.tone],
      )}
    >
      <Dot
        aria-hidden="true"
        pulse={summary.tone === 'building'}
        hollow={summary.tone === 'idle'}
      />
      {summary.badge}
    </span>
  );
}

export function PhasePill({
  phase,
  faulty = false,
  superseded = false,
  moving,
  children,
}: {
  phase: DeployPhase;
  faulty?: boolean;
  superseded?: boolean;
  moving?: boolean;
  children?: ReactNode;
}) {
  return (
    <Badge tone={superseded ? 'idle' : toneFor(phase, faulty)}>
      <Dot pulse={moving ?? isInFlight(phase)} />
      {children ??
        (faulty && !superseded ? 'Faulty' : deployPhaseWord(phase, superseded))}
    </Badge>
  );
}

export function BlameChip({ blame }: { blame: Blame | null }) {
  if (blame === null) return null;
  return (
    <span
      className={cn(
        'rounded-sm border px-1.5 py-1',
        'text-[10.5px] font-semibold uppercase leading-none tracking-[0.07em]',
        blame === 'developer'
          ? 'text-amber-600 dark:text-amber-400'
          : 'text-accent-foreground',
      )}
    >
      {blame}
    </span>
  );
}

const STATUS = {
  done: {
    icon: Check,
    tone: 'text-emerald-600 dark:text-emerald-400',
    word: 'done',
    spin: false,
  },
  running: {
    icon: Loader2,
    tone: 'text-amber-600 dark:text-amber-400',
    word: 'running',
    spin: true,
  },
  failed: { icon: X, tone: 'text-destructive', word: 'failed', spin: false },
  waiting: {
    icon: CircleDashed,
    tone: 'text-muted-foreground',
    word: 'queued',
    spin: false,
  },
} as const satisfies Record<
  StepStatus,
  { icon: typeof Check; tone: string; word: string; spin: boolean }
>;

export function StepGlyph({ status }: { status: StepStatus }) {
  const { icon: Icon, tone, spin } = STATUS[status];
  return (
    <Icon
      aria-hidden="true"
      pathLength={status === 'done' ? 1 : undefined}
      className={cn(
        'size-3.5 shrink-0',
        tone,
        spin && 'animate-spin',
        status === 'done' &&
          'motion-safe:[&_*]:[stroke-dasharray:1] motion-safe:[&_*]:animate-draw',
      )}
    />
  );
}

export function statusWord(status: StepStatus): string {
  return STATUS[status].word;
}
