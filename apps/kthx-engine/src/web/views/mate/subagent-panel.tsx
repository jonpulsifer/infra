import {
  Bot,
  CheckCircle2,
  GitBranch,
  Send,
  Shield,
  Square,
  Wrench,
  XCircle,
} from 'lucide-react';
import {
  type FormEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { Badge, Dot } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { cn } from '../../ui/utils.ts';
import { api } from './lib/api.ts';
import { subagentUsageLabel } from './lib/events.ts';
import { missionSummary, needsAttention } from './lib/mission.ts';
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

export function SubagentPanel({
  threadId,
  configureProfile,
  subagents,
  selectedId,
  onSelect,
  canDrive,
  onRefresh,
}: {
  readonly threadId: string;
  readonly configureProfile?: string | undefined;
  readonly subagents: readonly SubagentSummary[];
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  readonly canDrive: boolean;
  readonly onRefresh: () => void;
}) {
  const { groups, usage } = missionSummary(subagents);
  const [filter, setFilter] = useState<keyof typeof groups>('All');
  const selected =
    subagents.find((item) => item.id === selectedId) ?? subagents[0] ?? null;
  const [loaded, setDetail] = useState<{
    threadId: string;
    data: SubagentDetail;
  } | null>(null);
  const detail =
    loaded?.threadId === threadId && loaded.data.subagent.id === selected?.id
      ? loaded.data
      : null;
  const first = detail?.transcript[0];
  const prompt =
    first?.role === 'user' && first.text.trim() ? first.text : null;
  const transcript = detail?.transcript.slice(prompt ? 1 : 0) ?? [];
  const [loading, setLoading] = useState(false);
  const [acting, setActing] = useState(false);
  const [messageText, setMessageText] = useState('');
  const [steer, setSteer] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activeWorker = useRef(selected?.id);

  useEffect(() => {
    activeWorker.current = selected?.id;
    setMessageText('');
    setSteer(false);
    setError(null);
  }, [threadId, selected?.id]);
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
      setError(
        err instanceof Error ? err.message : 'Could not load subagent detail.',
      );
    } finally {
      if (request === latestRequest.current) setLoading(false);
    }
  }, [threadId, selected?.id]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail, selected?.updatedAt, selected?.status, selected?.turns]);

  const configure = configureProfile ? (
    <a
      className="inline-flex py-1 text-xs font-medium text-primary hover:underline"
      href={`#/agents?agent=${encodeURIComponent(configureProfile)}&section=subagents`}
      target="_blank"
      rel="noopener noreferrer"
    >
      Configure routing &amp; instructions ↗
    </a>
  ) : null;
  if (subagents.length === 0) {
    return (
      <div className="p-4 text-xs text-muted-foreground">
        <p>No subagents have started in this session.</p>
        {configure}
      </div>
    );
  }

  const handleStop = async () => {
    if (!selected || !canDrive || acting) return;
    setActing(true);
    setError(null);
    try {
      await api.stopSubagent(threadId, selected.id);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to stop subagent.');
    } finally {
      setActing(false);
    }
  };

  const handleSend = async (event: FormEvent) => {
    event.preventDefault();
    if (!selected || !canDrive || acting || !messageText.trim()) return;
    setActing(true);
    setError(null);
    try {
      await api.messageSubagent(threadId, selected.id, {
        text: messageText.trim(),
        steer,
      });
      if (activeWorker.current !== selected.id) return;
      setMessageText('');
      onRefresh();
      void loadDetail();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to message subagent.',
      );
    } finally {
      setActing(false);
    }
  };

  const shown =
    detail &&
    selected &&
    Date.parse(detail.subagent.updatedAt) >= Date.parse(selected.updatedAt)
      ? detail.subagent
      : selected;
  const meta = shown ? STATUS_META[shown.status] : STATUS_META.idle;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-b border-border p-3">
        <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <Bot aria-hidden="true" className="size-3.5" />
          <span>Coordinator</span>
          <span className="font-mono text-[11px]">
            ({subagents.length} subagent{subagents.length === 1 ? '' : 's'})
          </span>
        </div>
        <p className="text-xs text-muted-foreground">
          Reported worker usage · {subagentUsageLabel(usage)}
          {usage.costUsd > 0 && usage.totalTokens > 0
            ? ` · ${usage.totalTokens.toLocaleString('en-US')} tokens`
            : ''}{' '}
          · {usage.toolCount} tool calls
        </p>
        {configure}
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
          <p className="text-xs text-muted-foreground">No matching workers.</p>
        )}
        {selected && !groups[filter].includes(selected) && (
          <p className="text-xs text-muted-foreground">
            Inspector selection is outside this filter.
          </p>
        )}
        <div className="max-h-[26vh] space-y-1.5 overflow-y-auto pl-3 border-l border-border">
          {groups[filter].map((item) => {
            const itemMeta = STATUS_META[item.status];
            const active = selected?.id === item.id;
            return (
              <button
                key={item.id}
                aria-pressed={active}
                type="button"
                onClick={() => onSelect(item.id)}
                className={cn(
                  'w-full rounded-md border px-2.5 py-2 text-left text-xs transition-colors',
                  active
                    ? 'border-primary/40 bg-primary/5'
                    : 'border-border bg-background hover:bg-muted/50',
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    {item.status === 'running' && (
                      <Dot pulse className="text-primary" />
                    )}
                    <span className="font-semibold text-foreground truncate">
                      Role: {item.role}
                      {item.agent ? ` · Agent: ${item.agent}` : ''}
                    </span>
                    <Badge tone={itemMeta.tone}>{itemMeta.label}</Badge>
                  </div>
                  <span className="font-mono text-[11px] text-muted-foreground">
                    {subagentUsageLabel(item)}
                  </span>
                </div>
                <p className="mt-1 truncate text-foreground">{item.title}</p>
                {item.status === 'running' && item.currentTool && (
                  <p className="truncate text-primary">
                    Running: {item.currentTool}
                  </p>
                )}
                {needsAttention(item) && (
                  <p className="text-destructive">
                    Needs attention · {item.handoff?.status ?? item.status}
                  </p>
                )}
                <Started createdAt={item.createdAt} />
                <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
                  <span>{item.model}</span>
                  {item.branch && (
                    <span className="inline-flex items-center gap-1">
                      <GitBranch aria-hidden="true" className="size-3" />
                      {item.branch}
                    </span>
                  )}
                  {item.isolation === 'ephemeral-sandbox' && (
                    <span className="inline-flex items-center gap-1">
                      <Shield aria-hidden="true" className="size-3" />
                      ephemeral
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {shown && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h3 className="text-sm font-semibold text-foreground">
                  {shown.title}
                </h3>
                <Badge tone={meta.tone}>{meta.label}</Badge>
                <Badge tone="idle">{shown.mode}</Badge>
              </div>
              <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                {shown.id} · {shown.model} · turns {shown.turns} · tools{' '}
                {shown.toolCount}
                {shown.branch ? ` · ${shown.branch}` : ''}
              </p>
            </div>
            {canDrive && shown.status === 'running' && (
              <Button
                type="button"
                size="xs"
                variant="destructive"
                disabled={acting}
                onClick={() => void handleStop()}
              >
                <Square aria-hidden="true" className="size-3" />
                Stop
              </Button>
            )}
          </div>

          {error && (
            <div className="border-b border-destructive/40 bg-destructive/10 px-3 py-1.5 text-xs text-destructive">
              {error}
            </div>
          )}

          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
            {prompt && (
              <section className="rounded-md border border-primary/20 bg-primary/5 p-2.5 text-xs">
                <h4 className="mb-1 font-semibold">Initial prompt</h4>
                <p className="whitespace-pre-wrap break-words">{prompt}</p>
              </section>
            )}
            {shown.handoff && (
              <section className="rounded-md border border-border bg-secondary/40 p-2.5 text-xs">
                <div className="mb-1 flex items-center justify-between gap-2">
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
                </div>
                <p className="whitespace-pre-wrap text-foreground">
                  {shown.handoff.summary}
                </p>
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
              </section>
            )}

            {shown.error && (
              <div className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive">
                {shown.error}
              </div>
            )}

            <div className="space-y-2">
              <div className="text-xs font-medium text-muted-foreground">
                Transcript {loading ? '· refreshing…' : ''}
              </div>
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
                            className="size-3 text-emerald-600"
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
            </div>
          </div>

          {canDrive &&
            shown.mode === 'background' &&
            shown.status !== 'aborted' && (
              <form
                onSubmit={(event) => void handleSend(event)}
                className="border-t border-border p-2.5"
              >
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={messageText}
                    onChange={(event) => setMessageText(event.target.value)}
                    placeholder={
                      shown.status === 'running'
                        ? 'Steer or queue follow-up…'
                        : 'Send follow-up message…'
                    }
                    className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
                  />
                  <label className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={steer}
                      onChange={(event) => setSteer(event.target.checked)}
                    />
                    Steer
                  </label>
                  <Button
                    type="submit"
                    size="xs"
                    disabled={acting || !messageText.trim()}
                  >
                    <Send aria-hidden="true" className="size-3" />
                    Send
                  </Button>
                </div>
              </form>
            )}
        </div>
      )}
    </div>
  );
}
