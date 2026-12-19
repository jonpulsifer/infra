import { Bot, CheckCircle2, Send, Wrench, XCircle } from 'lucide-react';
import {
  type FormEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Badge, Dot } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { cn } from '../../ui/utils.ts';
import { AssignmentButtons } from './assignment-buttons.tsx';
import { api } from './lib/api.ts';
import {
  type AssignmentActions,
  acceptsMessages,
  assignmentKey,
} from './lib/chat-controls.ts';
import { compareAssignment, subagentUsageLabel } from './lib/events.ts';
import { assignmentState, missionSummary } from './lib/mission.ts';
import type {
  SubagentDetail,
  SubagentStatus,
  SubagentSummary,
} from './lib/types.ts';

const STATUS_META: Record<
  SubagentStatus,
  {
    readonly label: string;
    readonly tone: 'success' | 'warning' | 'destructive' | 'idle' | 'accent';
  }
> = {
  running: { label: 'Running', tone: 'accent' },
  idle: { label: 'Idle', tone: 'success' },
  done: { label: 'Done', tone: 'success' },
  failed: { label: 'Failed', tone: 'destructive' },
  aborted: { label: 'Stopped', tone: 'warning' },
};

function Started({ createdAt }: { createdAt: string }) {
  const date = new Date(createdAt);
  if (!Number.isFinite(date.getTime())) return null;
  return (
    <time
      dateTime={date.toISOString()}
      className="block mt-1 text-[11px] text-muted-foreground"
    >
      Started{' '}
      {date.toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
      })}
    </time>
  );
}

function RetryForm({
  worker,
  retryRun,
  busy,
  onRetry,
}: {
  worker: SubagentSummary;
  retryRun: number;
  busy: boolean;
  onRetry: (text: string) => Promise<boolean>;
}) {
  const [text, setText] = useState('');
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = async () => {
    if (busy || sent || !confirmation) return;
    setConfirmation(null);
    setError(null);
    try {
      if (await onRetry(confirmation)) {
        setText('');
        setSent(true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to retry worker.');
    }
  };

  return (
    <form
      className="space-y-2 text-xs max-md:[&_button]:min-h-11"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && !sent && !confirmation && text.trim()) {
          setConfirmation(text.trim());
        }
      }}
    >
      <label className="block">
        New retry instructions
        <input
          type="text"
          value={text}
          disabled={busy || sent || confirmation !== null}
          onChange={(event) => setText(event.target.value)}
          className="mt-1 h-8 max-md:h-11 max-md:text-base w-full rounded-md border border-input bg-background px-2.5"
        />
      </label>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {sent ? (
        <p role="status">Retry requested.</p>
      ) : confirmation ? (
        <div
          role="group"
          aria-label="Confirm worker retry"
          className="space-y-2"
        >
          <p>
            Retry {worker.title} ({worker.id}), original run #{retryRun}? This
            can repeat side effects and incur additional costs.
          </p>
          <div className="flex gap-2">
            <Button
              type="button"
              size="xs"
              disabled={busy}
              onClick={() => void confirm()}
            >
              Confirm retry
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => setConfirmation(null)}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <Button
          type="submit"
          className="max-md:w-full"
          size="xs"
          disabled={busy || !text.trim()}
        >
          Preview retry
        </Button>
      )}
    </form>
  );
}

export function SubagentPanel({
  threadId,
  subagents,
  selectedId,
  onSelect,
  actions,
  onRefresh,
}: {
  readonly threadId: string;
  readonly subagents: readonly SubagentSummary[];
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  readonly actions: AssignmentActions;
  readonly onRefresh: () => void;
}) {
  const { canDrive } = actions;
  const { groups: states, usage } = missionSummary(subagents);
  const groups = { All: subagents, ...states };
  const [filter, setFilter] = useState<keyof typeof groups>('All');
  const focus = [
    ...groups.Running.filter((item) => item.toolGate?.held),
    ...groups.Running.filter((item) => !item.toolGate?.held),
    ...groups['Needs you'].slice().reverse(),
  ];
  const history = groups.History.slice().reverse();
  const selected =
    selectedId === null
      ? focus[0]
      : subagents.find((item) => item.id === selectedId);
  useEffect(() => {
    if (selectedId === null && selected) onSelect(selected.id);
  }, [selectedId, selected, onSelect]);
  const [loaded, setDetail] = useState<{
    threadId: string;
    data: SubagentDetail;
  } | null>(null);
  const candidate =
    loaded?.threadId === threadId && loaded.data.subagent.id === selected?.id
      ? loaded.data
      : null;
  const detail =
    candidate &&
    selected &&
    candidate.subagent.createdAt === selected.createdAt &&
    candidate.subagent.run === selected.run
      ? candidate
      : null;
  const conflictingDetail =
    candidate &&
    selected &&
    !detail &&
    (compareAssignment(candidate.subagent, selected) > 0 ||
      Date.parse(candidate.subagent.updatedAt) >
        Date.parse(selected.updatedAt));
  const first = detail?.transcript[0];
  const prompt =
    first?.role === 'user' && first.text.trim() ? first.text : null;
  const transcript = detail?.transcript.slice(prompt ? 1 : 0) ?? [];
  const [loading, setLoading] = useState(false);
  const [acting, setActing] = useState(false);
  const actionPending = useRef(false);
  const [messageText, setMessageText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const activeWorker = useRef<string | null>(null);
  const failed = selected?.status === 'failed';

  useEffect(() => {
    setMessageText('');
    setError(null);
  }, [
    threadId,
    selected?.id,
    selected?.createdAt,
    selected?.retryRun,
    failed,
    canDrive,
  ]);
  const latestRequest = useRef(0);
  const loadDetail = useCallback(async () => {
    const request = ++latestRequest.current;
    if (!selected) {
      setDetail(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const got = await api.subagentDetail(threadId, selected.id);
      if (request !== latestRequest.current) return;
      setDetail({ threadId, data: got });
      setError(null);
    } catch (err) {
      if (request !== latestRequest.current) return;
      setDetail(null);
      setError(
        err instanceof Error ? err.message : 'Could not load subagent detail.',
      );
    } finally {
      if (request === latestRequest.current) setLoading(false);
    }
  }, [threadId, selected?.id, selected?.createdAt]);

  useEffect(() => {
    void loadDetail();
  }, [
    loadDetail,
    selected?.updatedAt,
    selected?.status,
    selected?.turns,
    selected?.retryRun,
    selected?.run,
    selected?.stopping,
    selected?.lastIntervention,
    selected?.toolGate?.run,
    selected?.toolGate?.revision,
  ]);

  const shown =
    detail && selected && compareAssignment(detail.subagent, selected) > 0
      ? detail.subagent
      : selected;
  const selectedGate =
    selected?.mode === 'background' && selected.status === 'running'
      ? selected.toolGate
      : undefined;
  const detailWorker = detail?.subagent;
  const pendingReview = canDrive
    ? (detailWorker?.pendingReview ?? shown?.pendingReview)
    : undefined;
  const detailGate =
    detailWorker?.createdAt === selected?.createdAt &&
    detailWorker?.mode === 'background' &&
    detailWorker.status === 'running'
      ? detailWorker.toolGate
      : undefined;
  const gateMatches =
    selected &&
    selectedGate &&
    detailGate &&
    detailGate.run === selectedGate.run &&
    detailGate.revision === selectedGate.revision &&
    detailGate.held === selectedGate.held;
  const shownGate =
    shown?.createdAt === selected?.createdAt &&
    shown?.mode === 'background' &&
    shown.status === 'running'
      ? selectedGate && detailGate?.run === selectedGate.run
        ? detailGate.revision > selectedGate.revision
          ? detailGate
          : selectedGate
        : shown.toolGate
      : undefined;
  const held = shownGate?.held === true;
  const stopping = Boolean(
    selected &&
      (selected.stopping ||
        actions.stopState(selected) ||
        shown?.stopping ||
        (shown && actions.stopState(shown))),
  );
  const canMessage = Boolean(
    canDrive &&
      !stopping &&
      selected &&
      shown &&
      assignmentKey(shown) === assignmentKey(selected) &&
      acceptsMessages(selected) &&
      acceptsMessages(shown),
  );
  const run = selected?.retryRun;
  const retryRun =
    !conflictingDetail &&
    !stopping &&
    selected?.mode === 'background' &&
    selected.status === 'failed' &&
    shown?.mode === 'background' &&
    shown.status === 'failed' &&
    shown.createdAt === selected.createdAt &&
    shown.retryRun === run &&
    Number.isFinite(Date.parse(selected.createdAt)) &&
    typeof run === 'number' &&
    Number.isSafeInteger(run) &&
    run > 0
      ? run
      : undefined;
  const actionKey =
    canDrive && selected && (retryRun !== undefined || (canMessage && !held))
      ? JSON.stringify([
          threadId,
          assignmentKey(selected),
          retryRun,
          selected.status,
        ])
      : null;
  useLayoutEffect(() => {
    activeWorker.current = actionKey;
    return () => {
      activeWorker.current = null;
    };
  }, [actionKey]);
  const gateKey =
    canDrive &&
    !stopping &&
    gateMatches &&
    !loading &&
    Number.isFinite(Date.parse(selected.createdAt))
      ? JSON.stringify([
          threadId,
          selected.id,
          selected.createdAt,
          selectedGate.run,
          selectedGate.revision,
          selectedGate.held,
        ])
      : null;
  const activeGate = useRef<string | null>(null);
  const gatePending = useRef(false);
  const submittedGate = useRef<string | null>(null);
  const [changingGate, setChangingGate] = useState(false);
  const [gateError, setGateError] = useState<{
    key: string;
    message: string;
  } | null>(null);
  useLayoutEffect(() => {
    activeGate.current = gateKey;
    return () => {
      activeGate.current = null;
    };
  }, [gateKey]);

  const changeGate = async () => {
    if (
      !selected ||
      !selectedGate ||
      !gateKey ||
      activeGate.current !== gateKey ||
      gatePending.current ||
      submittedGate.current === gateKey ||
      actionPending.current
    )
      return;
    gatePending.current = true;
    setChangingGate(true);
    setGateError(null);
    try {
      const result = await api.setSubagentToolGate(threadId, selected.id, {
        createdAt: selected.createdAt,
        run: selectedGate.run,
        revision: selectedGate.revision,
        held: !selectedGate.held,
      });
      if (result.updated !== true)
        throw new Error('Tool gate change was not accepted.');
      submittedGate.current = gateKey;
    } catch (err) {
      setGateError({
        key: gateKey,
        message:
          err instanceof Error
            ? err.message
            : 'Could not change worker tool gate.',
      });
    } finally {
      onRefresh();
      if (activeGate.current === gateKey) void loadDetail();
      gatePending.current = false;
      setChangingGate(false);
    }
  };

  if (subagents.length === 0) {
    return (
      <div className="p-4 text-xs text-muted-foreground">
        <p>No assignments yet.</p>
      </div>
    );
  }

  const handleRetry = async (text: string) => {
    if (
      !canDrive ||
      !selected ||
      !retryRun ||
      !actionKey ||
      activeWorker.current !== actionKey ||
      !text.trim() ||
      actionPending.current
    ) {
      return false;
    }
    actionPending.current = true;
    setActing(true);
    try {
      const { sent } = await api.messageSubagent(threadId, selected.id, {
        text: text.trim(),
        retryRun,
        retryCreatedAt: selected.createdAt,
      });
      if (!sent) throw new Error('Worker retry was not accepted.');
      return true;
    } finally {
      onRefresh();
      actionPending.current = false;
      setActing(false);
    }
  };

  const handleSend = async (event: FormEvent) => {
    event.preventDefault();
    if (
      !selected ||
      !canMessage ||
      !actionKey ||
      activeWorker.current !== actionKey ||
      held ||
      gatePending.current ||
      actionPending.current ||
      !messageText.trim()
    )
      return;
    actionPending.current = true;
    setActing(true);
    setError(null);
    try {
      const { sent } = await api.messageSubagent(threadId, selected.id, {
        text: messageText.trim(),
        steer: false,
      });
      if (!sent) throw new Error('Follow-up not accepted.');
      if (activeWorker.current !== actionKey) return;
      setMessageText('');
      void loadDetail();
    } catch (err) {
      if (activeWorker.current !== actionKey) return;
      setError(
        err instanceof Error ? err.message : 'Failed to message subagent.',
      );
    } finally {
      onRefresh();
      actionPending.current = false;
      setActing(false);
    }
  };

  const meta = shown ? STATUS_META[shown.status] : STATUS_META.idle;

  const rows = (items: readonly SubagentSummary[]) =>
    items.map((item) => {
      const itemMeta = STATUS_META[item.status];
      const active = selected?.id === item.id;
      return (
        <button
          key={item.id}
          aria-pressed={active}
          type="button"
          onClick={() => onSelect(item.id)}
          className={cn(
            'block min-h-11 w-full rounded-md px-2 py-1.5 text-left text-xs transition-colors',
            active ? 'bg-primary/10' : 'hover:bg-muted/50',
          )}
        >
          <div className="flex items-center gap-2">
            {item.status === 'running' && (
              <Dot pulse className="text-primary" />
            )}
            <span className="min-w-0 flex-1 truncate font-medium">
              {item.title}
            </span>
            <Badge tone={itemMeta.tone}>
              {actions.stopState(item) ??
                (item.status === 'running' && item.toolGate?.held
                  ? 'Tools held'
                  : itemMeta.label)}
            </Badge>
          </div>
          <div
            className={cn(
              'truncate text-muted-foreground',
              item.status !== 'running' && 'max-md:sr-only',
            )}
          >
            Role: {item.role}
            {item.agent ? ` · Agent: ${item.agent}` : ''}
            {item.status === 'running' &&
              item.currentTool &&
              ` · Running: ${item.currentTool}`}
          </div>
          {assignmentState(item) === 'Needs you' && (
            <p className="text-muted-foreground">
              {item.status === 'failed'
                ? 'Needs you'
                : item.error
                  ? 'Run error'
                  : item.status !== 'running' &&
                      item.handoff &&
                      item.handoff.status !== 'complete'
                    ? `Handoff: ${item.handoff.status}`
                    : null}
              {canDrive && !!item.pendingReview?.length && (
                <span> {item.pendingReview.length} unsent</span>
              )}
            </p>
          )}
          <span className="sr-only">
            <Started createdAt={item.createdAt} />
          </span>
        </button>
      );
    });
  return (
    <div className="min-w-0 [overflow-wrap:anywhere]">
      <div className="p-3 pb-0 text-xs">
        <h3 className="flex items-center gap-2 font-semibold">
          <Bot aria-hidden="true" className="size-4" />
          Assignments · {subagents.length}
        </h3>
        <details
          className="text-muted-foreground"
          open={filter !== 'All' || undefined}
        >
          <summary className="cursor-pointer py-2">Filters &amp; usage</summary>
          <p className="text-xs text-muted-foreground">
            Reported worker usage · {subagentUsageLabel(usage)}
            {usage.costUsd > 0 && usage.totalTokens > 0
              ? ` · ${usage.totalTokens.toLocaleString('en-US')} tokens`
              : ''}{' '}
            · {usage.toolCount} tool calls
          </p>
          <div
            role="group"
            aria-label="Filter workers"
            className="my-2 flex flex-wrap gap-1"
          >
            {(Object.keys(groups) as (keyof typeof groups)[]).map((name) => (
              <button
                key={name}
                type="button"
                aria-pressed={name === filter}
                onClick={() => setFilter(name)}
                className="rounded border px-2 py-1 text-xs hover:bg-muted aria-pressed:border-primary aria-pressed:text-primary"
              >
                {name} {groups[name].length}
              </button>
            ))}
          </div>
          {groups[filter].length === 0 && (
            <p className="text-xs text-muted-foreground">
              No matching workers.
            </p>
          )}
          {!selected && selectedId !== null && (
            <p role="status" className="text-xs text-muted-foreground">
              Assignment unavailable. Choose another to inspect.
            </p>
          )}
          {selected && !groups[filter].includes(selected) && (
            <p className="text-xs text-muted-foreground">
              Inspector selection is outside this filter.
            </p>
          )}
        </details>
        <div className="max-h-[30dvh] overflow-y-auto">
          {filter === 'All' ? (
            <>
              {rows(focus)}
              {history.length > 0 && (
                <details>
                  <summary className="cursor-pointer py-3 text-muted-foreground">
                    History · {history.length}
                  </summary>
                  {rows(history)}
                </details>
              )}
            </>
          ) : (
            rows(groups[filter])
          )}
        </div>
      </div>
      {shown && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h3 className="text-sm font-semibold text-foreground max-md:sr-only">
                  {shown.title}
                </h3>
                {!actions.stopState(shown) && (
                  <Badge className="max-md:sr-only" tone={meta.tone}>
                    {meta.label}
                  </Badge>
                )}
              </div>
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer py-2">
                  Run details
                  {subagentUsageLabel(shown) !== '—' &&
                    ` · ${subagentUsageLabel(shown)}`}
                </summary>
                <span className="md:hidden">
                  {shown.title} · {meta.label} ·{' '}
                </span>
                <Badge tone="idle">{shown.mode}</Badge>
                <Started createdAt={shown.createdAt} />
                {shown.isolation}
                <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                  {shown.id}
                  {shown.run !== undefined && ` · Run #${shown.run}`} ·{' '}
                  {shown.model} · total turns {shown.turns} · tools{' '}
                  {shown.toolCount}
                  {shown.maxTurns
                    ? ` · limit ${shown.maxTurns} per run`
                    : ' · per-run limit unknown'}
                  {shown.branch ? ` · ${shown.branch}` : ''}
                </p>
              </details>
            </div>
            {selected && assignmentKey(shown) === assignmentKey(selected) && (
              <AssignmentButtons
                worker={shown}
                actions={actions}
                held={held || changingGate}
              />
            )}
          </div>

          {shownGate && (
            <div className="space-y-2 border-b border-border px-3 py-2 text-xs">
              <p role="status">{held ? 'Tools held' : 'Tools not held'}</p>
              <p className="text-muted-foreground">
                Holding blocks future tools only. In-flight work, model charges,
                and deadlines continue.{' '}
                {held &&
                  (canDrive && !stopping
                    ? 'Steering and follow-ups are paused. Resume tools to allow them.'
                    : 'Steering and follow-ups are paused while tools are held.')}
              </p>
              {canDrive && !stopping && (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={
                    !gateKey ||
                    acting ||
                    changingGate ||
                    submittedGate.current === gateKey
                  }
                  onClick={() => void changeGate()}
                >
                  {held ? 'Resume tools' : 'Hold tools'}
                </Button>
              )}
              {gateError && gateError.key === gateKey && (
                <p role="alert" className="text-destructive">
                  {gateError.message}
                </p>
              )}
            </div>
          )}

          {error && (
            <div className="border-b border-destructive/40 bg-destructive/10 px-3 py-1.5 text-xs text-destructive">
              {error}
            </div>
          )}

          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
            {shown.status === 'failed' && (
              <div className="space-y-1 text-xs">
                <p className="font-medium text-destructive">
                  {shown.error ||
                    shown.handoff?.summary ||
                    'Assignment failed.'}
                </p>
                {canDrive && retryRun
                  ? 'Retry is optional. Check for partial work before you confirm.'
                  : 'No retry is available to you here.'}
              </div>
            )}
            {assignmentState(shown) === 'Needs you' &&
              !(
                shown.status === 'failed' && shown.handoff?.status === 'failed'
              ) &&
              (shown.handoff?.status === 'partial' ||
                shown.handoff?.status === 'blocked' ||
                shown.handoff?.status === 'failed') && (
                <p className="text-xs">
                  The worker reports {shown.handoff.status} work. Check the
                  handoff for next steps. This status doesn’t request approval.
                </p>
              )}
            {shown.lastIntervention && (
              <p className="text-xs break-words">
                Last intervention: {shown.lastIntervention}
              </p>
            )}
            {Boolean(pendingReview?.length) && (
              <section className="rounded-md border p-2 text-xs">
                <h4 className="font-semibold">Unsent messages</h4>
                <p>
                  A run failed before these queued messages could be delivered.
                  They won’t send on retry. No approval is required. Include
                  anything still needed in new instructions.
                </p>
                <ul className="list-disc pl-4 whitespace-pre-wrap break-words">
                  {pendingReview?.map((text, i) => (
                    <li key={i}>{text}</li>
                  ))}
                </ul>
              </section>
            )}
            {canDrive && retryRun !== undefined && (
              <RetryForm
                key={JSON.stringify([
                  threadId,
                  shown.id,
                  shown.createdAt,
                  retryRun,
                ])}
                worker={shown}
                retryRun={retryRun}
                busy={acting}
                onRetry={handleRetry}
              />
            )}
            {prompt && (
              <details key={shown.id + shown.createdAt} className="text-xs">
                <summary className="cursor-pointer py-2 font-semibold">
                  Initial prompt
                </summary>
                <p className="whitespace-pre-wrap break-words">{prompt}</p>
              </details>
            )}
            {shown.handoff && (
              <details
                key={`${shown.id}:${shown.run}:handoff`}
                open={shown.status !== 'failed'}
                className="text-xs"
              >
                <summary className="mb-1 cursor-pointer py-2 space-x-2">
                  <span className="font-semibold text-foreground">Handoff</span>
                  <Badge
                    tone={
                      shown.handoff.status === 'complete'
                        ? 'success'
                        : shown.handoff.status === 'failed'
                          ? 'destructive'
                          : 'warning'
                    }
                  >
                    {shown.handoff.status}
                  </Badge>
                </summary>
                <p className="text-muted-foreground">
                  Source: {shown.handoff.source || 'worker'}
                </p>
                {(shown.status !== 'failed' ||
                  (shown.error && shown.error !== shown.handoff.summary)) && (
                  <p className="whitespace-pre-wrap text-foreground">
                    {shown.handoff.summary}
                  </p>
                )}
                {(['findings', 'artifacts', 'nextSteps'] as const).map(
                  (key) => {
                    const values = shown.handoff?.[key];
                    if (!values?.length) return null;
                    return (
                      <div className="mt-2" key={key}>
                        <h4 className="font-semibold">
                          {
                            {
                              findings: 'Findings',
                              artifacts: 'Artifacts',
                              nextSteps: 'Next steps',
                            }[key]
                          }
                        </h4>
                        <ul className="list-disc pl-4 [overflow-wrap:anywhere]">
                          {values.map((text, index) => (
                            <li key={index}>{text}</li>
                          ))}
                        </ul>
                      </div>
                    );
                  },
                )}
                {shown.handoff.filesChanged &&
                  shown.handoff.filesChanged.length > 0 && (
                    <p className="mt-1.5 font-mono text-[11px] text-muted-foreground">
                      Files: {shown.handoff.filesChanged.join(', ')}
                    </p>
                  )}
                {shown.handoff.verification &&
                  shown.handoff.verification.length > 0 && (
                    <p className="mt-1 font-mono text-[11px] text-muted-foreground">
                      Verified: {shown.handoff.verification.join(' · ')}
                    </p>
                  )}
              </details>
            )}

            {assignmentState(shown) === 'Needs you' &&
              shown.status !== 'failed' &&
              shown.error && (
                <div className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive">
                  {shown.error}
                </div>
              )}

            <details className="space-y-2" key={shown.id}>
              <summary className="cursor-pointer py-2 text-xs font-medium text-muted-foreground">
                Transcript {loading ? '· refreshing…' : ''}
              </summary>
              {transcript.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  {shown.status === 'running'
                    ? shown.currentTool
                      ? `Running: ${shown.currentTool}`
                      : 'Waiting for child output…'
                    : prompt
                      ? 'No responses recorded.'
                      : 'No transcript entries recorded.'}
                </p>
              ) : (
                transcript.map((item) => (
                  <div
                    key={item.id}
                    className={cn(
                      'rounded-md border px-2.5 py-2 text-xs',
                      item.role === 'user'
                        ? 'border-primary/20 bg-primary/5'
                        : item.role === 'tool'
                          ? 'border-border bg-muted/40 font-mono text-[11px]'
                          : 'border-border bg-card',
                    )}
                  >
                    <div className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                      {item.role === 'tool' ? (
                        item.isError ? (
                          <XCircle
                            aria-hidden="true"
                            className="size-3 text-destructive"
                          />
                        ) : item.toolState === 'complete' ? (
                          <CheckCircle2
                            aria-hidden="true"
                            className="size-3 text-status-live"
                          />
                        ) : (
                          <Wrench aria-hidden="true" className="size-3" />
                        )
                      ) : null}
                      <span>
                        {item.role === 'user'
                          ? 'Prompt'
                          : item.role === 'assistant'
                            ? 'Subagent'
                            : item.toolName || 'Tool'}
                      </span>
                    </div>
                    <p className="whitespace-pre-wrap break-words text-foreground">
                      {item.text}
                    </p>
                  </div>
                ))
              )}
              {shown.status === 'running' &&
                shown.currentTool &&
                !transcript.some(
                  (entry) => entry.text === shown.currentTool,
                ) && (
                  <div className="rounded-md border border-border bg-muted/40 px-2.5 py-2 font-mono text-[11px] text-foreground">
                    Running: {shown.currentTool}
                  </div>
                )}
            </details>
          </div>

          {canDrive &&
            !stopping &&
            selected &&
            shown.mode === 'background' &&
            selected.mode === 'background' &&
            (shown.status === 'running' || shown.status === 'idle') &&
            (selected.status === 'running' || selected.status === 'idle') && (
              <form
                onSubmit={(event) => void handleSend(event)}
                className="border-t border-border p-2.5"
              >
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    aria-label="Follow-up message"
                    value={messageText}
                    disabled={!canMessage || held || changingGate || acting}
                    onChange={(event) => setMessageText(event.target.value)}
                    placeholder={
                      shown.status === 'running'
                        ? 'Queue follow-up…'
                        : 'Send follow-up message…'
                    }
                    className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
                  />
                  <Button
                    type="submit"
                    size="xs"
                    disabled={
                      !canMessage ||
                      acting ||
                      held ||
                      changingGate ||
                      !messageText.trim()
                    }
                  >
                    <Send aria-hidden="true" className="size-3" />
                    {shown.status === 'running'
                      ? 'Queue follow-up'
                      : 'Send follow-up'}
                  </Button>
                </div>
              </form>
            )}
        </div>
      )}
    </div>
  );
}
