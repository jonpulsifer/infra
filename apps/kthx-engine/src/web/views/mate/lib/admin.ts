import type { CodexSnapshot, Thread } from './types.ts';

export type StatusTone = 'ok' | 'warn' | 'bad' | 'muted';

export type StatusBadge = {
  label: string;
  tone: StatusTone;
};

const AUTOMATION_PROFILES = new Set(['custodian', 'dreamer', 'responder']);

export function isAutomationThread(
  thread: Pick<Thread, 'profile' | 'automationId'>,
): boolean {
  return (
    Boolean(thread.automationId) || AUTOMATION_PROFILES.has(thread.profile)
  );
}

export function partitionThreads(threads: readonly Thread[]): {
  automation: Thread[];
  conversations: Thread[];
} {
  const automation: Thread[] = [];
  const conversations: Thread[] = [];
  for (const thread of threads) {
    if (isAutomationThread(thread)) automation.push(thread);
    else conversations.push(thread);
  }
  return { automation, conversations };
}

export function groupThreads(
  threads: readonly Thread[],
  viewerId?: string,
): {
  spaces: Record<string, Thread[]> & { ops: Thread[]; household: Thread[] };
  shared: Thread[];
  mine: Thread[];
  automation: Thread[];
} {
  const spaces: ReturnType<typeof groupThreads>['spaces'] = Object.assign(
    Object.create(null),
    { ops: [], household: [] },
  );
  const shared: Thread[] = [];
  const mine: Thread[] = [];
  const automation: Thread[] = [];
  for (const thread of threads) {
    if (isAutomationThread(thread)) {
      automation.push(thread);
    } else if (thread.visibility === 'space') {
      const id = thread.spaceId ?? 'household';
      spaces[id] ??= [];
      spaces[id].push(thread);
    } else if (
      thread.visibility === 'household' ||
      (thread.memberCount ?? 0) > 0 ||
      (viewerId && thread.ownerId && thread.ownerId !== viewerId)
    ) {
      shared.push(thread);
    } else {
      mine.push(thread);
    }
  }
  return { spaces, shared, mine, automation };
}

export function codexBadge(codex: CodexSnapshot): StatusBadge {
  if (!codex.enabled) return { label: 'Disabled', tone: 'muted' };
  if (codex.pendingLogin) {
    return {
      label:
        codex.pendingLogin.state === 'proving'
          ? 'Verifying…'
          : 'Waiting for sign-in',
      tone: 'warn',
    };
  }
  switch (codex.signIn.state) {
    case 'good':
      return codex.signIn.expired
        ? { label: 'Token expired', tone: 'warn' }
        : { label: 'Connected', tone: 'ok' };
    case 'refused':
      return { label: 'Sign-in refused', tone: 'bad' };
    case 'none':
      return { label: 'Not connected', tone: 'warn' };
    case 'unknown':
      return { label: 'Checking…', tone: 'muted' };
  }
}

export function formatTimestamp(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(ms));
}

export function routeSummary(codex: CodexSnapshot): string {
  if (!codex.route) return `Turns use ${codex.model} directly.`;
  const { now } = codex.route;
  if (now.route === 'primary') return 'Routing requests to ChatGPT primary.';
  const detail =
    now.status === null ? now.message : `${now.message} (HTTP ${now.status})`;
  if (now.reason === 'paused' && now.retryAt) {
    return `${detail} until ${formatTimestamp(now.retryAt)}.`;
  }
  if (now.retryAt) {
    return `${detail}. Retrying at ${formatTimestamp(now.retryAt)}.`;
  }
  return `${detail}. Waiting for sign-in.`;
}
