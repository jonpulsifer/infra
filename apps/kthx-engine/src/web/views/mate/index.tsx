import {
  Cpu,
  GitFork,
  Globe,
  Hash,
  Headphones,
  Mic,
  PanelRight,
  Phone,
  Sparkles,
  User,
  Users,
  X,
} from 'lucide-react';
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { Principal } from '../../../commands/types.ts';
import { Roflcopter } from '../../components/roflcopter.tsx';
import { SessionDot, UsageDot } from '../../components/status.tsx';
import { Wordmark } from '../../components/wordmark.tsx';
import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
} from '../../ui/ai-elements/conversation.tsx';
import { OptionSelector } from '../../ui/ai-elements/model-selector.tsx';
import { Suggestion, Suggestions } from '../../ui/ai-elements/suggestion.tsx';
import { Alert, AlertDescription } from '../../ui/alert.tsx';
import { Badge, Dot } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { ErrorState } from '../../ui/error-state.tsx';
import { cn } from '../../ui/utils.ts';
import { CallPanel } from './call-panel.tsx';
import { Composer } from './composer.tsx';
import { isAutomationThread } from './lib/admin.ts';
import { ApiError, api } from './lib/api.ts';
import { Drafts } from './lib/drafts.ts';
import { isRunning } from './lib/events.ts';
import {
  publishMateMe,
  publishMateThreads,
  upsertMateThread,
} from './lib/sessions-store.ts';
import { ago } from './lib/time.ts';
import type {
  Artifact,
  ArtifactEvent,
  Attachment,
  Me,
  PresenceState,
  SpaceId,
  Thread,
  UploadImage,
} from './lib/types.ts';
import { useThreadView } from './lib/useThreadView.ts';
import { MessageList } from './messages.tsx';
import { ShareModal } from './share-modal.tsx';
import { Call, type CallState } from './voice/call.ts';
import { emptyTranscript, type Transcript, transcribe } from './voice/talk.ts';
import { ArtifactWorkbench } from './workbench.tsx';

type LoadState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly me: Me }
  | { readonly kind: 'refused' }
  | { readonly kind: 'failed'; readonly message: string };

type CallView = {
  readonly state: CallState;
  readonly transcript: Transcript;
};

function placeholderThread(id: string): Thread {
  return {
    id,
    title: '',
    profile: '',
    state: 'idle',
    updatedAt: '',
    ...(id.startsWith('slack:') ? { source: 'slack' as const } : {}),
    ...(id.startsWith('discord:') ? { source: 'discord' as const } : {}),
  };
}

export function MateScreen({
  principal,
  threadId,
  onNavigate,
  initialAsk = null,
  initialSpace = null,
  initialProfile = null,
  initialSite = null,
}: {
  readonly principal: Principal;
  readonly threadId: string | null;
  readonly onNavigate: (path: string) => void;
  readonly initialAsk?: string | null;
  readonly initialSpace?: SpaceId | null;
  readonly initialProfile?: string | null;
  readonly initialSite?: string | null;
}) {
  const [load, setLoad] = useState<LoadState>({ kind: 'loading' });

  const fetchMe = useCallback(async () => {
    try {
      const me = await api.me();
      setLoad({ kind: 'ready', me });
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) {
        setLoad({ kind: 'refused' });
      } else {
        setLoad({
          kind: 'failed',
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }, []);

  useEffect(() => {
    void fetchMe();
  }, [fetchMe]);

  if (load.kind === 'loading') {
    return (
      <div className="flex h-[calc(100dvh-3rem)] items-center justify-center p-6 text-sm text-muted-foreground">
        Loading chat…
      </div>
    );
  }

  if (load.kind === 'refused') {
    return (
      <div className="mx-auto max-w-lg px-6 py-16">
        <ErrorState
          title="Household sign-in required"
          message={`You (${principal.displayName}) are not on the household list yet.`}
        />
      </div>
    );
  }

  if (load.kind === 'failed') {
    return (
      <div className="mx-auto max-w-lg px-6 py-16">
        <ErrorState
          title="Chat is unavailable"
          message={load.message}
          onRetry={() => void fetchMe()}
        />
      </div>
    );
  }

  return (
    <MateWorkspace
      me={load.me}
      threadId={threadId}
      onNavigate={onNavigate}
      initialAsk={initialAsk}
      initialSpace={initialSpace}
      initialProfile={initialProfile}
      initialSite={initialSite}
    />
  );
}

function MateWorkspace({
  me,
  threadId,
  onNavigate,
  initialAsk = null,
  initialSpace = null,
  initialProfile = null,
  initialSite = null,
}: {
  readonly me: Me;
  readonly threadId: string | null;
  readonly onNavigate: (path: string) => void;
  readonly initialAsk?: string | null;
  readonly initialSpace?: SpaceId | null;
  readonly initialProfile?: string | null;
  readonly initialSite?: string | null;
}) {
  const [threads, setThreads] = useState<Thread[]>([]);
  const [profile, setProfile] = useState(() =>
    initialProfile && me.profiles.includes(initialProfile)
      ? initialProfile
      : me.person.profile,
  );
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const [voiceProfile, setVoiceProfile] = useState('');
  const [starterText, setStarterText] = useState<string | null>(initialAsk);
  const [starterNonce, setStarterNonce] = useState(0);
  const [sending, setSending] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const [call, setCall] = useState<CallView | null>(null);
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [selectedSite, setSelectedSite] = useState<string | null>(initialSite);
  const [workbenchOpen, setWorkbenchOpen] = useState(false);
  const [mobilePane, setMobilePane] = useState<'chat' | 'preview'>('chat');
  const [workbenchPct, setWorkbenchPct] = useState(48);
  const [targetSpace, setTargetSpace] = useState<SpaceId | null>(initialSpace);
  const [presence, setPresence] = useState<PresenceState>({
    participants: [],
    typing: [],
  });
  const [shareOpen, setShareOpen] = useState(false);
  const [sendKind, setSendKind] = useState<'prompt' | 'note'>('prompt');
  const typingTimerRef = useRef<number | null>(null);
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const callRef = useRef<Call | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);

  const drafts = useMemo(() => new Drafts(me.person.id), [me.person.id]);

  useEffect(() => {
    publishMateMe(me);
  }, [me]);

  useEffect(() => {
    if (initialSpace === 'ops' || initialSpace === 'household') {
      setTargetSpace(initialSpace);
    }
  }, [initialSpace]);

  useEffect(() => {
    setStarterText(initialAsk);
  }, [initialAsk]);

  useEffect(() => {
    if (initialProfile && me.profiles.includes(initialProfile)) {
      setProfile(initialProfile);
    }
  }, [initialProfile, me.profiles]);

  useEffect(() => {
    if (initialSite) setSelectedSite(initialSite);
  }, [initialSite]);

  const current = threadId
    ? (threads.find((t) => t.id === threadId) ?? placeholderThread(threadId))
    : null;
  const slack = current?.source === 'slack';
  const readOnly = Boolean(current?.source) && !slack;
  const canDrive = current?.canDrive !== false;
  const isSharedThread =
    (current?.visibility ?? 'private') !== 'private' ||
    (current?.memberCount ?? 0) > 0;
  const effectiveSendKind: 'prompt' | 'note' = canDrive ? sendKind : 'note';
  const busy =
    !current?.source &&
    (current?.state === 'running' || current?.state === 'queued');

  const refreshThreads = useCallback(async () => {
    try {
      const list = await api.threads();
      setThreads(list);
      publishMateThreads(list);
    } catch {}
  }, []);

  useEffect(() => {
    void refreshThreads();
    const onFocus = () => void refreshThreads();
    addEventListener('focus', onFocus);
    return () => removeEventListener('focus', onFocus);
  }, [refreshThreads]);

  useEffect(() => {
    return () => callRef.current?.hangup();
  }, []);

  const handleArtifactEvent = useCallback((event: ArtifactEvent) => {
    setArtifacts((prev) => {
      if (event.deleted) {
        const next = prev.filter((item) => item.site !== event.site);
        if (next.length === 0) setWorkbenchOpen(false);
        return next;
      }
      const existing = prev.find((item) => item.site === event.site);
      const merged: Artifact = {
        site: event.site,
        url: event.url || existing?.url || '',
        title: event.title ?? existing?.title ?? null,
        visibility: event.visibility,
        version: event.version,
        pinnedToOps: event.pinnedToOps,
        pinnedTitle:
          event.pinnedTitle !== undefined
            ? event.pinnedTitle
            : (existing?.pinnedTitle ?? null),
      };
      return [merged, ...prev.filter((item) => item.site !== event.site)];
    });
    if (!event.deleted) {
      setSelectedSite(event.site);
      setWorkbenchOpen(true);
    }
  }, []);

  useEffect(() => {
    if (!current || current.source) {
      setArtifacts([]);
      setSelectedSite(null);
      setWorkbenchOpen(false);
      setMobilePane('chat');
      return;
    }
    let cancelled = false;
    void api
      .artifacts(current.id)
      .then((list) => {
        if (cancelled) return;
        setArtifacts(list);
        if (list.length > 0) {
          setSelectedSite((prev) =>
            prev && list.some((item) => item.site === prev)
              ? prev
              : list[0]!.site,
          );
          setWorkbenchOpen(true);
        } else {
          setSelectedSite(null);
          setWorkbenchOpen(false);
        }
      })
      .catch(() => {
        if (!cancelled) setArtifacts([]);
      });
    return () => {
      cancelled = true;
    };
  }, [current?.id, current?.source]);

  useEffect(() => {
    setPresence({ participants: [], typing: [] });
    setSendKind('prompt');
    setShareOpen(false);
  }, [threadId]);

  const { view, hasEarlier, loadEarlier, awaiting, add } = useThreadView(
    current?.id ?? null,
    busy,
    () => void refreshThreads(),
    current?.source,
    handleArtifactEvent,
    setPresence,
  );
  const running = isRunning(view);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [view.messages.length, view.turn?.text, threadId]);

  const selectedModel =
    model && me.models?.includes(model)
      ? model
      : (me.profileModels?.[profile] ?? me.models?.[0] ?? '');

  const efforts = me.modelEfforts?.[selectedModel] ?? [];
  const selectedEffort = efforts.includes(effort) ? effort : '';

  const selectedVoiceProfile = me.voiceProfiles?.some(
    ({ id }) => id === voiceProfile,
  )
    ? voiceProfile
    : '';

  const showFlash = useCallback((message: string) => {
    setFlash(message);
  }, []);

  const handleSend = useCallback(
    async ({
      text,
      attachments,
      image,
    }: {
      text: string;
      attachments: Attachment[];
      image?: UploadImage;
    }): Promise<boolean> => {
      if (readOnly || sending) return false;
      setSending(true);
      setFlash(null);
      try {
        const body = {
          text,
          ...(attachments.length ? { attachments } : {}),
          ...(image ? { image } : {}),
        };
        if (!current) {
          const created = await api.createThread({
            ...body,
            ...(profile ? { profile } : {}),
            ...(selectedModel ? { model: selectedModel } : {}),
            ...(selectedEffort ? { effort: selectedEffort } : {}),
            ...(targetSpace
              ? { visibility: 'space' as const, spaceId: targetSpace }
              : {}),
          });
          setTargetSpace(null);
          upsertMateThread(created);
          setThreads((prev) => [
            created,
            ...prev.filter((item) => item.id !== created.id),
          ]);
          onNavigate(`/mate/${encodeURIComponent(created.id)}`);
          return true;
        }
        const isNote = effectiveSendKind === 'note';
        if (!slack && !running && !isNote) awaiting(true);
        const sent = await api.send(current.id, {
          ...body,
          ...(isNote ? { kind: 'note' as const } : {}),
        });
        if (sent) add(sent);
        void refreshThreads();
        return true;
      } catch (error) {
        if (!running) awaiting(false);
        showFlash(
          error instanceof Error ? error.message : 'The message was not sent.',
        );
        return false;
      } finally {
        setSending(false);
      }
    },
    [
      readOnly,
      sending,
      current,
      profile,
      selectedModel,
      selectedEffort,
      targetSpace,
      effectiveSendKind,
      onNavigate,
      slack,
      running,
      awaiting,
      add,
      refreshThreads,
      showFlash,
    ],
  );

  const handleFork = useCallback(async () => {
    if (!current || sending) return;
    setSending(true);
    setFlash(null);
    try {
      const forked = await api.forkThread(current.id);
      upsertMateThread(forked);
      setThreads((prev) => [forked, ...prev]);
      onNavigate(`/mate/${encodeURIComponent(forked.id)}`);
    } catch (error) {
      showFlash(
        error instanceof Error ? error.message : 'Could not fork thread.',
      );
    } finally {
      setSending(false);
    }
  }, [current, sending, onNavigate, showFlash]);

  const handleTyping = useCallback(
    (typing: boolean) => {
      if (!current || current.source || !isSharedThread) return;
      if (typingTimerRef.current !== null) {
        clearTimeout(typingTimerRef.current);
        typingTimerRef.current = null;
      }
      void api.setTyping(current.id, typing).catch(() => {});
      if (typing) {
        typingTimerRef.current = setTimeout(() => {
          void api.setTyping(current.id, false).catch(() => {});
        }, 4_000) as unknown as number;
      }
    },
    [current, isSharedThread],
  );

  const handleStop = useCallback(async () => {
    if (!current || current.source) return;
    try {
      await api.stop(current.id);
    } catch (error) {
      showFlash(
        error instanceof Error ? error.message : 'Could not stop the turn.',
      );
    }
  }, [current, showFlash]);

  const startCall = useCallback(
    (mode: 'talk' | 'listen' = 'talk') => {
      if (callRef.current) return;
      setFlash(null);
      setCall({ state: 'connecting', transcript: emptyTranscript });
      callRef.current = new Call(
        current?.id ?? null,
        selectedVoiceProfile,
        {
          onState: (state, reason) => {
            if (state === 'ended') {
              callRef.current = null;
              setCall(null);
              if (reason && reason !== 'you hung up') showFlash(reason);
              void refreshThreads();
              return;
            }
            setCall((prev) => (prev ? { ...prev, state } : prev));
          },
          onMessage: (message) => {
            if (message.type === 'ready') {
              onNavigate(`/mate/${encodeURIComponent(message.thread)}`);
              return;
            }
            setCall((prev) =>
              prev
                ? { ...prev, transcript: transcribe(prev.transcript, message) }
                : prev,
            );
          },
        },
        mode,
      );
    },
    [current?.id, selectedVoiceProfile, onNavigate, refreshThreads, showFlash],
  );

  const capped = me.dailyTurns !== undefined && me.turnsToday !== undefined;

  const draftKey = current
    ? `thread:${current.id}`
    : initialAsk
      ? `ask:${initialAsk}`
      : 'new';

  const firstName = me.person.name.trim().split(/\s+/)[0] || me.person.name;
  const usage = {
    turnsToday: me.turnsToday,
    dailyTurns: me.dailyTurns,
    fallback: me.fallback,
  };
  const recentSessions = threads
    .filter(
      (t) =>
        !isAutomationThread(t) || t.state === 'running' || t.state === 'queued',
    )
    .slice(0, 3);
  const starterPrompts = me.person.admin
    ? ([
        {
          label: 'Check cluster health',
          prompt: 'Check cluster health across pods, Flux, and active alerts.',
        },
        {
          label: 'Build a quick site',
          prompt: 'Build a quick site: ',
          profile: 'builder',
        },
        {
          label: 'Review recent deploys',
          prompt: 'Summarize recent builds and deploys in kthx.',
        },
        {
          label: 'Check network & weather',
          prompt: 'How are the network and local weather looking today?',
        },
      ] as const)
    : ([
        {
          label: 'Build a quick site',
          prompt: 'Build a quick site: ',
          profile: 'builder',
        },
        {
          label: 'Check the weather',
          prompt: 'What is the weather forecast today?',
        },
        {
          label: 'Plan a project',
          prompt: 'Help me plan a new project: ',
        },
        {
          label: 'Summarize updates',
          prompt: 'What is new across household spaces and widgets?',
        },
      ] as const);

  const pickStarter = (item: {
    readonly prompt: string;
    readonly profile?: string;
  }) => {
    if (item.profile && me.profiles.includes(item.profile)) {
      setProfile(item.profile);
    }
    setStarterText(item.prompt);
    setStarterNonce((n) => n + 1);
  };

  return (
    <div className="relative flex h-[calc(100dvh-3rem)] min-h-0 flex-1 overflow-hidden">
      <div className="flex min-w-0 flex-1 flex-col">
        {current ? (
          <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-card/60 px-4 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <SessionDot thread={current} />
              <h1 className="truncate text-sm font-semibold">
                {current.title || 'Untitled session'}
              </h1>
              <Badge tone="idle">{current.profile || me.person.profile}</Badge>
              {current.visibility === 'space' && current.spaceId && (
                <Badge tone="accent">#{current.spaceId}</Badge>
              )}
              {current.visibility === 'household' && (
                <Badge tone="accent">
                  <Globe aria-hidden="true" className="size-3" />
                  Household
                </Badge>
              )}
              {presence.participants.length > 1 && (
                <div
                  role="group"
                  aria-label="Active participants"
                  className="hidden items-center gap-1 sm:flex"
                >
                  {presence.participants.map((p) => (
                    <span
                      key={p.personId}
                      title={p.name}
                      className="inline-flex h-5 items-center rounded-md border border-border bg-secondary px-1.5 text-xs text-foreground"
                    >
                      {p.name.split(/\s+/)[0]}
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {me.person.voice && (me.voiceProfiles?.length ?? 0) > 0 && (
                <OptionSelector
                  label="Voice profile"
                  value={selectedVoiceProfile}
                  icon={
                    <Mic
                      aria-hidden="true"
                      className="size-3.5 text-muted-foreground"
                    />
                  }
                  options={[
                    { value: '', label: 'Default voice' },
                    ...(me.voiceProfiles?.map((vp) => ({
                      value: vp.id,
                      label: vp.label,
                    })) ?? []),
                  ]}
                  onValueChange={setVoiceProfile}
                />
              )}

              {me.person.voice && !call && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => startCall('talk')}
                >
                  <Phone aria-hidden="true" className="size-3.5" />
                  Call
                </Button>
              )}

              {!current.source && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setShareOpen(true)}
                >
                  <Users aria-hidden="true" className="size-3.5" />
                  Share
                </Button>
              )}

              {artifacts.length > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant={workbenchOpen ? 'default' : 'outline'}
                  onClick={() => setWorkbenchOpen((open) => !open)}
                >
                  <PanelRight aria-hidden="true" className="size-3.5" />
                  Workbench ({artifacts.length})
                </Button>
              )}
            </div>
          </header>
        ) : null}

        {artifacts.length > 0 && (
          <div className="flex shrink-0 items-center justify-center border-b border-border bg-secondary/40 px-3 py-1.5 lg:hidden">
            <div
              role="tablist"
              aria-label="Mobile view switcher"
              className="inline-flex rounded-sm border border-border bg-background p-0.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={mobilePane === 'chat'}
                onClick={() => setMobilePane('chat')}
                className={cn(
                  'rounded-sm px-3 py-1 text-xs font-medium',
                  mobilePane === 'chat'
                    ? 'bg-accent text-accent-foreground'
                    : 'text-muted-foreground',
                )}
              >
                Chat
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mobilePane === 'preview'}
                onClick={() => {
                  setWorkbenchOpen(true);
                  setMobilePane('preview');
                }}
                className={cn(
                  'rounded-sm px-3 py-1 text-xs font-medium',
                  mobilePane === 'preview'
                    ? 'bg-accent text-accent-foreground'
                    : 'text-muted-foreground',
                )}
              >
                Preview ({artifacts.length})
              </button>
            </div>
          </div>
        )}

        {(current?.callPeers?.length ?? 0) > 0 && !call && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-secondary/70 px-4 py-2 text-xs">
            <div className="flex items-center gap-2">
              <Dot pulse className="text-status-live" />
              <span className="font-medium text-foreground">
                {current?.callPeers?.map((p) => p.name).join(', ')}{' '}
                {(current?.callPeers?.length ?? 0) === 1 ? 'is' : 'are'} on a
                call
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              {canDrive && me.person.voice && (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => startCall('talk')}
                  className="h-7 px-2.5 text-xs"
                >
                  <Phone aria-hidden="true" className="size-3" />
                  Join call
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => startCall('listen')}
                className="h-7 px-2.5 text-xs"
              >
                <Headphones aria-hidden="true" className="size-3" />
                Listen in
              </Button>
            </div>
          </div>
        )}

        {call && (
          <div className="shrink-0 border-b border-border px-4 py-2">
            <CallPanel
              state={call.state}
              transcript={call.transcript}
              onHangup={() => callRef.current?.hangup()}
            />
          </div>
        )}

        {flash && (
          <Alert
            variant="destructive"
            className="flex shrink-0 items-center justify-between gap-2 rounded-none border-x-0 border-t-0 px-4 py-2"
          >
            <AlertDescription className="col-start-1 text-destructive">
              {flash}
            </AlertDescription>
            <button
              type="button"
              aria-label="Dismiss error"
              onClick={() => setFlash(null)}
              className="text-destructive hover:opacity-80"
            >
              <X aria-hidden="true" className="size-3.5" />
            </button>
          </Alert>
        )}

        <div
          ref={splitContainerRef}
          className="flex min-h-0 flex-1 flex-col lg:flex-row"
        >
          {!current ? (
            <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overflow-x-hidden">
              <div className="contents max-sm:hidden">
                <Roflcopter hover />
              </div>
              <div className="relative z-10 mx-auto flex w-full max-w-2xl flex-1 flex-col items-center px-3 py-5 sm:justify-center sm:px-6 sm:py-8">
                <Wordmark
                  setting="hero"
                  className="text-xl sm:text-[clamp(28px,4vw,42px)]"
                />
                <h1 className="mt-2 text-center text-xl sm:mt-3 font-semibold tracking-tight text-foreground sm:text-3xl">
                  Ready, {firstName}. What are we shipping?
                </h1>
                <div className="mt-2.5 flex flex-wrap items-center justify-center gap-2 font-mono text-caption text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-0.5">
                    <UsageDot usage={usage} />
                    <span>
                      {capped
                        ? `${me.turnsToday}/${me.dailyTurns} turns today`
                        : `${threads.length} sessions`}
                    </span>
                  </span>
                  {me.fallback && (
                    <Badge tone="warning">
                      <Dot pulse />
                      Fallback active
                    </Badge>
                  )}
                  {targetSpace && (
                    <button
                      type="button"
                      onClick={() => setTargetSpace(null)}
                      title="Clear target space"
                      className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary px-2 py-0.5 text-secondary-foreground hover:opacity-80"
                    >
                      #{targetSpace}
                      <X aria-hidden="true" className="size-3" />
                    </button>
                  )}
                </div>

                <div className="mt-4 w-full sm:mt-6">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-1.5 max-sm:[&_button]:min-h-9 sm:mb-1">
                    <div className="ml-1 flex flex-wrap items-center gap-1.5">
                      {me.profiles.length > 0 && (
                        <OptionSelector
                          label="Profile"
                          value={profile}
                          icon={
                            <User
                              aria-hidden="true"
                              className="size-3.5 text-muted-foreground"
                            />
                          }
                          options={me.profiles.map((p) => ({
                            value: p,
                            label: p,
                          }))}
                          onValueChange={setProfile}
                        />
                      )}
                      <OptionSelector
                        label="Space"
                        value={targetSpace ?? ''}
                        icon={
                          <Hash
                            aria-hidden="true"
                            className="size-3.5 text-muted-foreground"
                          />
                        }
                        options={[
                          { value: '', label: 'Private' },
                          { value: 'ops', label: '#ops' },
                          { value: 'household', label: '#household' },
                        ]}
                        onValueChange={(val) =>
                          setTargetSpace(
                            val === 'ops' || val === 'household' ? val : null,
                          )
                        }
                      />
                    </div>
                    {me.person.voice && !call ? (
                      <div className="flex items-center gap-1.5">
                        {(me.voiceProfiles?.length ?? 0) > 0 && (
                          <OptionSelector
                            label="Voice profile"
                            value={selectedVoiceProfile}
                            icon={
                              <Mic
                                aria-hidden="true"
                                className="size-3.5 text-muted-foreground"
                              />
                            }
                            options={[
                              { value: '', label: 'Default voice' },
                              ...(me.voiceProfiles?.map((vp) => ({
                                value: vp.id,
                                label: vp.label,
                              })) ?? []),
                            ]}
                            onValueChange={setVoiceProfile}
                            align="end"
                          />
                        )}
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => startCall('talk')}
                          className="h-7 rounded-full px-2.5 text-xs"
                        >
                          <Phone aria-hidden="true" className="size-3" />
                          Call
                        </Button>
                      </div>
                    ) : null}
                  </div>
                  <Composer
                    variant="hero"
                    drafts={drafts}
                    draftKey={draftKey}
                    prefill={starterText}
                    prefillNonce={starterNonce}
                    running={running}
                    sending={sending}
                    disabled={false}
                    placeholder={
                      targetSpace
                        ? `Start a session in #${targetSpace}…`
                        : 'Ask anything…'
                    }
                    toolbarLeft={
                      (me.models?.length ?? 0) > 0 ? (
                        <>
                          <OptionSelector
                            label="Model"
                            searchable
                            className="h-6 px-1.5 text-xs"
                            value={selectedModel}
                            icon={
                              <Cpu
                                aria-hidden="true"
                                className="size-3.5 text-muted-foreground"
                              />
                            }
                            options={
                              me.models?.map((m) => ({
                                value: m,
                                label: m.slice(m.indexOf('/') + 1),
                                meta: m.split('/')[0],
                              })) ?? []
                            }
                            onValueChange={(value) => {
                              setModel(value);
                              setEffort('');
                            }}
                          />
                          {efforts.length > 0 && (
                            <OptionSelector
                              label="Effort"
                              value={selectedEffort}
                              options={[
                                { value: '', label: 'Default' },
                                ...efforts.map((level) => ({
                                  value: level,
                                  label: level,
                                })),
                              ]}
                              onValueChange={setEffort}
                              className="h-6 px-1.5 text-xs"
                            />
                          )}
                        </>
                      ) : null
                    }
                    onSend={handleSend}
                    onStop={() => void handleStop()}
                    onError={showFlash}
                  />
                </div>

                <Suggestions className="mt-3 max-sm:grid max-sm:grid-cols-2 sm:mt-4 sm:justify-center">
                  {starterPrompts.map((item) => (
                    <Suggestion
                      key={item.label}
                      suggestion={item.label}
                      className="max-sm:min-h-11 max-sm:justify-start max-sm:whitespace-normal max-sm:rounded-xl max-sm:px-2 max-sm:text-left"
                      onClick={() => pickStarter(item)}
                    >
                      <Sparkles
                        aria-hidden="true"
                        className="size-3 text-muted-foreground"
                      />
                      {item.label}
                    </Suggestion>
                  ))}
                </Suggestions>

                {recentSessions.length > 0 && (
                  <section
                    aria-label="Recent sessions"
                    className="mt-8 w-full border-t border-border pt-4"
                  >
                    <h2 className="mb-2.5 font-mono text-caption font-semibold uppercase tracking-eyebrow text-muted-foreground">
                      Recent sessions
                    </h2>
                    <div className="grid gap-2.5 sm:grid-cols-3">
                      {recentSessions.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() =>
                            onNavigate(`/mate/${encodeURIComponent(t.id)}`)
                          }
                          className="flex flex-col gap-1.5 rounded-lg border border-border bg-card px-3.5 py-2.5 text-left shadow-xs transition-colors hover:bg-accent/70"
                        >
                          <div className="flex items-center gap-1.5">
                            <SessionDot thread={t} />
                            <span className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground">
                              {t.title || 'Untitled'}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2 font-mono text-[11px] text-muted-foreground">
                            <span className="truncate">
                              {t.spaceId ? `#${t.spaceId}` : t.profile}
                            </span>
                            <span className="shrink-0 tabular-nums">
                              {t.turns && t.turns > 0
                                ? `${t.turns}t · ${ago(t.updatedAt)}`
                                : ago(t.updatedAt)}
                            </span>
                          </div>
                        </button>
                      ))}
                    </div>
                  </section>
                )}
              </div>
            </div>
          ) : (
            <div
              className={cn(
                'flex min-h-0 min-w-0 flex-1 flex-col',
                artifacts.length > 0 &&
                  mobilePane === 'preview' &&
                  'hidden lg:flex',
              )}
            >
              <Conversation>
                <ConversationContent ref={viewportRef}>
                  {hasEarlier && (
                    <div className="mb-2 flex justify-center">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void loadEarlier()}
                      >
                        Load earlier messages
                      </Button>
                    </div>
                  )}
                  <MessageList
                    view={view}
                    threadId={threadId}
                    emptyLabel={current.title || 'Chat'}
                    artifacts={artifacts}
                    shared={isSharedThread}
                    onOpenArtifact={(site) => {
                      setSelectedSite(site);
                      setWorkbenchOpen(true);
                      setMobilePane('preview');
                    }}
                  />
                </ConversationContent>
                <ConversationScrollButton />
              </Conversation>

              {!current.source && !canDrive && (
                <div
                  role="note"
                  className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-secondary/60 px-4 py-2 text-xs text-muted-foreground sm:px-6"
                >
                  <span>
                    Read-only on operator turns — post a note for the room or
                    Fork as Builder to drive your own copy
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={sending}
                    onClick={() => void handleFork()}
                    className="h-7 px-2.5 text-xs"
                  >
                    <GitFork aria-hidden="true" className="size-3.5" />
                    Fork as Builder
                  </Button>
                </div>
              )}

              {presence.typing.some((t) => t.personId !== me.person.id) && (
                <div className="border-t border-border/50 px-4 py-1 font-mono text-[11px] text-muted-foreground sm:px-6">
                  {presence.typing
                    .filter((t) => t.personId !== me.person.id)
                    .map((t) => t.name)
                    .join(', ')}{' '}
                  is typing…
                </div>
              )}

              <div className="mx-auto w-full max-w-3xl shrink-0 bg-background px-3 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-2 sm:px-6 sm:pb-5">
                <Composer
                  drafts={drafts}
                  draftKey={draftKey}
                  prefill={null}
                  running={running}
                  sending={sending}
                  disabled={readOnly}
                  sendKind={effectiveSendKind}
                  canDrive={canDrive}
                  onSendKindChange={!current.source ? setSendKind : undefined}
                  onTyping={handleTyping}
                  placeholder={
                    readOnly
                      ? 'Discord channel history is read-only'
                      : effectiveSendKind === 'note'
                        ? 'Post a note to household members…'
                        : 'Reply…'
                  }
                  onSend={handleSend}
                  onStop={() => void handleStop()}
                  onError={showFlash}
                />
              </div>
            </div>
          )}

          {current && artifacts.length > 0 && workbenchOpen && (
            <>
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize workbench"
                onMouseDown={(event) => {
                  event.preventDefault();
                  const container = splitContainerRef.current;
                  if (!container) return;
                  const move = (ev: MouseEvent) => {
                    const rect = container.getBoundingClientRect();
                    if (rect.width <= 0) return;
                    const rightPct =
                      ((rect.right - ev.clientX) / rect.width) * 100;
                    setWorkbenchPct(Math.max(32, Math.min(68, rightPct)));
                  };
                  const up = () => {
                    removeEventListener('mousemove', move);
                    removeEventListener('mouseup', up);
                  };
                  addEventListener('mousemove', move);
                  addEventListener('mouseup', up);
                }}
                className="hidden w-1.5 shrink-0 cursor-col-resize border-l border-border bg-secondary/40 hover:bg-primary/40 lg:block"
              />
              <div
                style={{ '--wb-width': `${workbenchPct}%` } as CSSProperties}
                className={cn(
                  'min-h-0 w-full flex-1 lg:w-[var(--wb-width)] lg:flex-none',
                  mobilePane === 'chat'
                    ? 'hidden lg:flex lg:flex-col'
                    : 'flex flex-col',
                )}
              >
                <ArtifactWorkbench
                  artifacts={artifacts}
                  selectedSite={selectedSite}
                  onSelectSite={setSelectedSite}
                  threadId={current.id}
                  me={me}
                  onUpdateArtifact={(updated) => {
                    setArtifacts((prev) =>
                      prev.map((item) =>
                        item.site === updated.site ? updated : item,
                      ),
                    );
                  }}
                  onDeleteArtifact={(site) => {
                    setArtifacts((prev) => {
                      const next = prev.filter((item) => item.site !== site);
                      if (next.length === 0) {
                        setWorkbenchOpen(false);
                        setMobilePane('chat');
                      } else {
                        setSelectedSite(next[0]!.site);
                      }
                      return next;
                    });
                  }}
                  onSendPrompt={(promptText) =>
                    void handleSend({ text: promptText, attachments: [] })
                  }
                  onClose={() => {
                    setWorkbenchOpen(false);
                    setMobilePane('chat');
                  }}
                />
              </div>
            </>
          )}
        </div>
      </div>

      {shareOpen && current && !current.source && (
        <ShareModal
          thread={current}
          meId={me.person.id}
          isAdmin={me.person.admin === true}
          onUpdated={(updated) => {
            upsertMateThread(updated);
            setThreads((prev) =>
              prev.map((item) => (item.id === updated.id ? updated : item)),
            );
          }}
          onClose={() => setShareOpen(false)}
        />
      )}
    </div>
  );
}
