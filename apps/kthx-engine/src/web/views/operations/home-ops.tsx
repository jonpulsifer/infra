import {
  Bot,
  ChevronRight,
  ExternalLink,
  Hash,
  PinOff,
  Sparkles,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { usePoll } from '../../poll.ts';
import { Badge, Dot } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Eyebrow } from '../../ui/card.tsx';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '../../ui/collapsible.tsx';
import { api } from '../mate/lib/api.ts';
import { askMateHref } from '../mate/lib/links.ts';
import { openSiteWithHandoff } from '../mate/lib/links-handoff.ts';
import { ago } from '../mate/lib/time.ts';
import type { Artifact, Thread } from '../mate/lib/types.ts';
import {
  ARTIFACT_IFRAME_ALLOW,
  ARTIFACT_IFRAME_SANDBOX,
} from '../mate/workbench.tsx';

function PinnedWidgetCard({
  artifact,
  thread,
  onNavigate,
  onUnpin,
}: {
  readonly artifact: Artifact;
  readonly thread?: Thread;
  readonly onNavigate: (path: string) => void;
  readonly onUnpin: (artifact: Artifact) => void;
}) {
  const household = artifact.visibility === 'household';
  const [handoff, setHandoff] = useState<string>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null);
  const src = handoff;

  useEffect(() => {
    let cancelled = false;
    void api
      .siteHandoff(artifact.site, { next: '/' })
      .then(({ url }) => {
        if (!cancelled) setHandoff(url);
      })
      .catch(() => {
        if (cancelled) return;
        if (household) setError('Could not open this household widget.');
        else setHandoff(artifact.url);
      });
    return () => {
      cancelled = true;
    };
  }, [artifact.site, artifact.url, household, retry]);

  useEffect(() => {
    function renew(event: MessageEvent) {
      if (
        event.source === frame.current?.contentWindow &&
        event.origin === new URL(artifact.url).origin &&
        event.data?.type === 'kthx:auth-expired' &&
        event.data.site === artifact.site
      ) {
        setRetry((attempt) => Math.min(attempt + 1, 2));
      }
    }
    window.addEventListener('message', renew);
    return () => window.removeEventListener('message', renew);
  }, [artifact.site, artifact.url]);

  const matePath = thread
    ? `/mate/${encodeURIComponent(thread.id)}?site=${encodeURIComponent(artifact.site)}`
    : askMateHref(`Inspect widget "${artifact.site}"`, {
        space: 'household',
        profile: 'builder',
      });

  const handleUnpin = async () => {
    if (!artifact.threadId || busy) return;
    setBusy(true);
    try {
      await api.patchArtifact(artifact.threadId, artifact.site, {
        pinnedToOps: false,
      });
      onUnpin(artifact);
    } catch {
      setError('Could not unpin this widget.');
      setBusy(false);
    }
  };

  return (
    <article className="flex flex-col overflow-hidden rounded-lg border border-border bg-card">
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="truncate text-sm font-semibold text-foreground">
            {artifact.pinnedTitle || artifact.title || artifact.site}
          </h3>
          <Badge tone="idle">{artifact.visibility}</Badge>
          {artifact.createdBy && (
            <span className="text-xs text-muted-foreground">
              {artifact.createdBy}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => onNavigate(matePath)}
            className="h-7 px-2 text-xs"
          >
            Open in Mate
          </Button>
          <a
            href={artifact.url}
            onClick={(event) => {
              openSiteWithHandoff(event, artifact.site, artifact.url);
            }}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Open ${artifact.site} in new tab`}
            className="inline-flex size-7 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
          >
            <ExternalLink aria-hidden="true" className="size-3.5" />
          </a>
          {thread?.canDrive && artifact.threadId ? (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              disabled={busy}
              aria-label={`Unpin ${artifact.site}`}
              onClick={() => void handleUnpin()}
              className="size-7 text-muted-foreground hover:text-foreground"
            >
              <PinOff aria-hidden="true" className="size-3.5" />
            </Button>
          ) : null}
        </div>
      </div>
      <div className="h-64 w-full bg-background p-1.5">
        {error && <p role="alert">{error}</p>}
        <iframe
          ref={frame}
          title={artifact.pinnedTitle || artifact.title || artifact.site}
          src={src}
          sandbox={ARTIFACT_IFRAME_SANDBOX}
          allow={ARTIFACT_IFRAME_ALLOW}
          className="h-full w-full rounded-sm border border-border bg-white"
        />
      </div>
    </article>
  );
}

export function HomeOpsSection({
  onNavigate,
  isAdmin,
  pinnedArtifacts,
  opsThreads,
}: {
  readonly onNavigate: (path: string) => void;
  readonly isAdmin: boolean;
  readonly pinnedArtifacts?: readonly Artifact[];
  readonly opsThreads?: readonly Thread[];
}) {
  const [pinError, setPinError] = useState(false);
  const [opsError, setOpsError] = useState(false);
  const [runMessage, setRunMessage] = useState('');
  const [starting, setStarting] = useState(false);
  const [report, setReport] = useState('');
  const [pinned, setPinned] = useState<Artifact[]>(() =>
    pinnedArtifacts ? [...pinnedArtifacts] : [],
  );
  const [threads, setThreads] = useState<Thread[]>(() =>
    opsThreads ? [...opsThreads] : [],
  );

  usePoll(
    async (signal) => {
      try {
        const list = pinnedArtifacts ?? (await api.pinnedArtifacts());
        if (!signal.aborted) {
          setPinned([...list]);
          setPinError(false);
        }
      } catch {
        if (!signal.aborted) setPinError(true);
      }
    },
    pinnedArtifacts ? null : 30_000,
    [pinnedArtifacts],
  );
  usePoll(
    async (signal) => {
      try {
        const list = opsThreads ?? (await api.threads());
        if (!signal.aborted) {
          setThreads([...list]);
          setOpsError(false);
        }
      } catch {
        if (!signal.aborted) setOpsError(true);
      }
    },
    opsThreads ? null : 15_000,
    [opsThreads],
  );

  const custodian = threads.find((t) => t.profile === 'custodian');
  const dream = threads.find((t) => t.profile === 'dreamer');
  const active = threads.filter(
    (t) => t.state === 'running' || t.state === 'queued',
  );
  const opsFeed = [
    ...new Set([custodian, dream, ...active].filter((t): t is Thread => !!t)),
  ];

  useEffect(() => {
    setReport('');
    if (!custodian) return;
    let cancelled = false;
    void api
      .messages(custodian.id)
      .then(({ messages }) => {
        const answer = [...messages]
          .reverse()
          .find((m) => m.role === 'assistant' && m.text)?.text;
        if (!cancelled && answer) setReport(answer);
      })
      .catch(() => {
        if (!cancelled) setReport('The latest report could not be loaded.');
      });
    return () => {
      cancelled = true;
    };
  }, [custodian?.id, custodian?.updatedAt]);

  async function runCustodian() {
    setStarting(true);
    try {
      const result = await api.triggerAutomation('custodian');
      if (result.threadId)
        onNavigate(`/mate/${encodeURIComponent(result.threadId)}`);
      else
        setRunMessage(
          result.started
            ? 'Custodian started.'
            : 'Custodian is already running.',
        );
    } catch {
      setRunMessage('Could not start Custodian.');
    } finally {
      setStarting(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <section aria-label="Pinned quick sites" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-baseline gap-3">
            <h2 className="text-lg font-semibold tracking-tight">
              Home Ops Widgets
            </h2>
            <p className="text-xs text-muted-foreground">
              Quick sites pinned from Mate for the household.
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() =>
              onNavigate(
                askMateHref(
                  'Build a quick-site widget and pin it to Home Ops.',
                  {
                    space: 'household',
                    profile: 'builder',
                  },
                ),
              )
            }
          >
            <Sparkles aria-hidden="true" className="size-3.5" />
            New widget in Mate
          </Button>
        </div>

        {pinError ? (
          <p role="alert">Pinned widgets could not be loaded.</p>
        ) : pinned.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-border bg-card/50 px-4 py-5">
            <div className="flex flex-col gap-1">
              <Eyebrow>No pinned widgets yet</Eyebrow>
              <p className="text-sm text-muted-foreground">
                Ask Mate to build a household dashboard, chore board, or ops
                view and pin it here.
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() =>
                onNavigate('/mate?space=household&profile=builder')
              }
            >
              Open Mate
            </Button>
          </div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {pinned.map((artifact) => (
              <PinnedWidgetCard
                key={`${artifact.site}:${artifact.threadId}:${artifact.visibility}`}
                artifact={artifact}
                thread={threads.find((t) => t.id === artifact.threadId)}
                onNavigate={onNavigate}
                onUnpin={(removed) =>
                  setPinned((prev) =>
                    prev.filter(
                      (item) =>
                        item.site !== removed.site ||
                        item.threadId !== removed.threadId,
                    ),
                  )
                }
              />
            ))}
          </div>
        )}
      </section>

      <section aria-label="Agentic Ops" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-baseline gap-3">
            <h2 className="text-lg font-semibold tracking-tight">
              Agentic Ops
            </h2>
            <p className="text-xs text-muted-foreground">
              Latest Custodian and Nightly Dream runs, and active conversations.
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onNavigate('/mate?space=ops&profile=operator')}
          >
            <Hash aria-hidden="true" className="size-3.5" />
            Ask Mate in #ops
          </Button>
        </div>

        {isAdmin && (
          <Button
            variant="outline"
            className="self-start"
            disabled={starting}
            onClick={() => void runCustodian()}
          >
            Run Custodian
          </Button>
        )}
        {runMessage && <p role="status">{runMessage}</p>}
        {report && (
          <Collapsible className="rounded-lg border border-border bg-card px-3.5 py-2.5">
            <CollapsibleTrigger className="flex w-full items-center gap-2 text-left text-xs font-medium text-foreground [&[data-state=open]_svg]:rotate-90">
              <ChevronRight
                aria-hidden="true"
                className="size-3.5 text-muted-foreground transition-transform"
              />
              <span>Latest Custodian report and action items</span>
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-2">
              <p className="whitespace-pre-wrap text-xs text-muted-foreground">
                {report}
              </p>
            </CollapsibleContent>
          </Collapsible>
        )}
        {opsError ? (
          <p role="alert">Mate activity could not be loaded.</p>
        ) : opsFeed.length === 0 ? (
          <div className="rounded-lg border border-border bg-card px-4 py-3 text-xs text-muted-foreground">
            No active Mate threads, Custodian checks, or Nightly Dream runs yet.
          </div>
        ) : (
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {opsFeed.map((thread) => (
              <button
                key={thread.id}
                type="button"
                onClick={() =>
                  onNavigate(`/mate/${encodeURIComponent(thread.id)}`)
                }
                className="flex flex-col gap-1 rounded-lg border border-border bg-card p-3 text-left transition-colors hover:border-primary"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
                    <Bot aria-hidden="true" className="size-3.5 text-primary" />
                    {thread.profile === 'dreamer'
                      ? 'Nightly Dream'
                      : thread.profile === 'custodian'
                        ? 'Daily Custodian'
                        : thread.profile}{' '}
                    · {thread.state}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {(thread.state === 'running' ||
                      thread.state === 'queued') && (
                      <Dot
                        pulse
                        className="text-amber-600 dark:text-amber-400"
                      />
                    )}
                    <span className="font-mono text-[10px] text-muted-foreground">
                      {ago(thread.updatedAt)}
                    </span>
                  </div>
                </div>
                <span className="line-clamp-1 text-sm font-medium text-foreground">
                  {thread.title || 'Untitled run'}
                </span>
                {thread.summary ? (
                  <p className="line-clamp-2 text-xs text-muted-foreground">
                    {thread.summary}
                  </p>
                ) : null}
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
