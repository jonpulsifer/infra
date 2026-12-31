import * as Popover from '@radix-ui/react-popover';
import type { Pose } from '@repo/agent-sprites';
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  GitFork,
  Globe,
  Hash,
  Headphones,
  Lock,
  PanelRight,
  Phone,
  RefreshCw,
  SquarePen,
  Star,
  Users,
  X,
} from 'lucide-react';
import {
  type CSSProperties,
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { Principal } from '../../../commands/types.ts';
import {
  SessionDot,
  sessionStatusWord,
  UsageDot,
} from '../../components/status.tsx';
import { onCrewResume } from '../../crew.ts';
import { memberView } from '../../impersonation.ts';
import { usePoll } from '../../poll.ts';
import { Checkpoint } from '../../ui/ai-elements/checkpoint.tsx';
import {
  Conversation,
  ConversationItem,
} from '../../ui/ai-elements/conversation.tsx';
import { OptionSelector } from '../../ui/ai-elements/model-selector.tsx';
import { Alert, AlertDescription } from '../../ui/alert.tsx';
import { Badge, Dot } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { ErrorState } from '../../ui/error-state.tsx';
import { useMessageScroller } from '../../ui/message-scroller.tsx';
import { cn } from '../../ui/utils.ts';
import { AgentMark } from './agent-mark.tsx';
import { AudioPanel } from './audio-panel.tsx';
import { CallPanel } from './call-panel.tsx';
import { Composer, TurnStop } from './composer.tsx';
import {
  AgentMenu,
  profileLabel as agentLabel,
  defaultAgent,
  profileSprite,
} from './default-agent.tsx';
import { GhostFleet } from './ghost-fleet.tsx';
import { ApiError, api } from './lib/api.ts';
import { privateAudioThread } from './lib/audio.ts';
import { chatAccess, useChatControls } from './lib/chat-controls.ts';
import { reconnectDelay } from './lib/connect.ts';
import { Drafts } from './lib/drafts.ts';
import { isRunning, runningModel } from './lib/events.ts';
import { setSessionArchived } from './lib/session-actions.ts';
import {
  publishMateMe,
  publishMateThreads,
  updateMateThreadPreferences,
  upsertMateThread,
  useSessionSnapshot,
} from './lib/sessions-store.ts';
import { defaultSpaces, spaceOptions } from './lib/spaces.ts';
import type {
  Artifact,
  ArtifactEvent,
  Attachment,
  DiscordVoice,
  Me,
  PresenceState,
  SandboxState,
  SnapshotEvent,
  SpaceId,
  Thread,
  ThreadSnapshot,
  UploadImage,
} from './lib/types.ts';
import { useThreadView } from './lib/useThreadView.ts';
import { ArtifactGlyph, ComposerByline, MessageList } from './messages.tsx';
import { ModelPicker } from './model-picker.tsx';
import { ReadingPosition } from './reading-position.tsx';
import { SessionContext } from './session-context.tsx';
import { SessionMenu } from './session-menu.tsx';
import { SessionTimeline } from './session-timeline.tsx';
import { ShareModal } from './share-modal.tsx';
import { SnapshotSection } from './snapshot-panel.tsx';
import { SubagentPanel } from './subagent-panel.tsx';
import type { ContextTarget } from './turn-header.tsx';
import { Call, type CallState } from './voice/call.ts';
import { emptyTranscript, type Transcript, transcribe } from './voice/talk.ts';
import { WhatsActive } from './whats-active.tsx';
import { ArtifactWorkbench, type WorkbenchTab } from './workbench.tsx';

type LoadState =
  | { readonly kind: 'loading'; readonly attempt: number }
  | { readonly kind: 'ready'; readonly me: Me }
  | { readonly kind: 'refused' }
  | { readonly kind: 'failed' };

type CallView = {
  readonly mode: 'talk' | 'listen';
  readonly state: CallState;
  readonly transcript: Transcript;
};

function ConversationNavigator({
  ref,
}: {
  ref: Ref<ReturnType<typeof useMessageScroller>>;
}) {
  const scroller = useMessageScroller();
  useImperativeHandle(ref, () => scroller, [scroller]);
  return null;
}

function placeholderThread(id: string): Thread {
  return {
    id,
    title: '',
    profile: '',
    state: 'idle',
    updatedAt: '',
  };
}

export function MateScreen({
  version,
  principal,
  threadId,
  onNavigate,
  inspect = false,
  initialAsk = null,
  initialSpace = null,
  initialProfile = null,
  sidebarTrigger,
  initialSite = null,
}: {
  readonly principal: Principal;
  readonly version?: string | null;
  readonly threadId: string | null;
  readonly onNavigate: (path: string) => void;
  readonly inspect?: boolean;
  readonly initialAsk?: string | null;
  readonly initialSpace?: SpaceId | null;
  readonly initialProfile?: string | null;
  readonly sidebarTrigger?: ReactNode;
  readonly initialSite?: string | null;
}) {
  const [load, setLoad] = useState<LoadState>({ kind: 'loading', attempt: 0 });
  useEffect(() => {
    if (load.kind !== 'loading' && load.kind !== 'failed') return;
    return onCrewResume(() => {
      setLoad((current) =>
        current.kind === 'loading' || current.kind === 'failed'
          ? { kind: 'loading', attempt: 0 }
          : current,
      );
    });
  }, [load.kind]);
  useEffect(() => {
    if (load.kind !== 'loading') return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void api.me(AbortSignal.any([signal, AbortSignal.timeout(8000)])).then(
      (me) => {
        if (signal.aborted) return;
        publishMateMe(me);
        setLoad({ kind: 'ready', me });
      },
      (error) => {
        if (signal.aborted) return;
        const delay = reconnectDelay(error, load.attempt);
        if (delay !== null) {
          timer = setTimeout(
            () => setLoad({ kind: 'loading', attempt: load.attempt + 1 }),
            delay,
          );
        } else if (error instanceof ApiError && error.status === 403) {
          setLoad({ kind: 'refused' });
        } else {
          setLoad({ kind: 'failed' });
        }
      },
    );
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [load]);

  if (load.kind === 'loading') {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
        <span role="status">
          {load.attempt ? 'Reconnecting to Crew…' : 'Loading chat…'}
        </span>
      </div>
    );
  }

  if (load.kind === 'refused') {
    return (
      <div className="mx-auto w-full px-4 py-10 sm:px-6 sm:py-16">
        <ErrorState
          layout="screen"
          code="ACCESS REQUIRED"
          title="Chat is for household members"
          message={`You (${principal.displayName}) are not on the household list yet.`}
        />
      </div>
    );
  }

  if (load.kind === 'failed') {
    return (
      <div className="mx-auto w-full px-4 py-10 sm:px-6 sm:py-16">
        <ErrorState
          layout="screen"
          code="CREW"
          title="Connection interrupted"
          message="Crew isn’t responding. Give it a few seconds, then try again."
          onRetry={() => setLoad({ kind: 'loading', attempt: 0 })}
        />
      </div>
    );
  }

  return (
    <MateWorkspace
      sidebarTrigger={sidebarTrigger}
      version={version}
      me={load.me}
      threadId={threadId}
      onNavigate={onNavigate}
      inspect={inspect}
      initialAsk={initialAsk}
      initialSpace={initialSpace}
      initialProfile={initialProfile}
      initialSite={initialSite}
    />
  );
}

function MateWorkspace({
  version,
  me: loadedMe,
  threadId,
  onNavigate,
  inspect = false,
  initialAsk = null,
  initialSpace = null,
  initialProfile = null,
  sidebarTrigger,
  initialSite = null,
}: {
  readonly me: Me;
  readonly version?: string | null;
  readonly threadId: string | null;
  readonly onNavigate: (path: string) => void;
  readonly inspect?: boolean;
  readonly initialAsk?: string | null;
  readonly initialSpace?: SpaceId | null;
  readonly initialProfile?: string | null;
  readonly sidebarTrigger?: ReactNode;
  readonly initialSite?: string | null;
}) {
  const { threads, me: snapshot } = useSessionSnapshot();
  const me = snapshot?.person.id === loadedMe.person.id ? snapshot : loadedMe;
  const personalProfile = me.personalProfile?.id;
  const defaultProfile = defaultAgent(me);
  const requestedProfile =
    initialProfile && me.profiles.includes(initialProfile)
      ? initialProfile
      : defaultProfile;
  const [selection, setProfile] = useState(requestedProfile);
  const profile = me.profiles.includes(selection)
    ? selection
    : requestedProfile;
  const specialistProfiles = me.profiles.filter((id) => id !== personalProfile);
  const profileLabel = (id: string) => agentLabel(me, id);
  const [replyChoice, setReplyChoice] = useState({
    thread: '',
    model: '',
    effort: '',
  });
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const [defaultModel, setDefaultModel] = useState<string | null>(
    me.defaultModel ?? null,
  );
  const [savingDefault, setSavingDefault] = useState(false);
  const [voice, setVoice] = useState(() => me.defaultVoice ?? '');
  const [listening, setListening] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendCount, setSendCount] = useState(0);
  const [flash, setFlash] = useState<string | null>(null);
  const [call, setCall] = useState<CallView | null>(null);
  const [discordVoice, setDiscordVoice] = useState<DiscordVoice>({
    inCall: false,
    voice: null,
  });
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [snapshots, setSnapshots] = useState<ThreadSnapshot[]>([]);
  const [selectedSubagentId, setSelectedSubagentId] = useState<string | null>(
    null,
  );
  const [selectedSite, setSelectedSite] = useState<string | null>(initialSite);
  const [workbench, setWorkbench] = useState<WorkbenchTab | 'auto' | null>(
    null,
  );
  const [contextTarget, setContextTarget] = useState<ContextTarget>();
  const workbenchOpen = workbench !== null;
  const [mobilePane, setMobilePane] = useState<'chat' | 'workbench'>('chat');
  const [workbenchPct, setWorkbenchPct] = useState<number | null>(null);
  const spaces = me.spaces ?? defaultSpaces;
  const linkedSpace =
    initialSpace && spaces.includes(initialSpace) ? initialSpace : null;
  const [targetSpace, setTargetSpace] = useState<SpaceId | null>(linkedSpace);
  const [presence, setPresence] = useState<PresenceState>({
    participants: [],
    typing: [],
  });
  const [shareOpen, setShareOpen] = useState(false);
  const [mobile, setMobile] = useState(false);
  useEffect(() => {
    const query = window.matchMedia?.('(width < 64rem)');
    if (!query) return;
    const sync = () => setMobile(query.matches);
    sync();
    query.addEventListener('change', sync);
    return () => query.removeEventListener('change', sync);
  }, []);
  const typingTimerRef = useRef<number | null>(null);
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const callRef = useRef<Call | null>(null);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const pickerModels = useMemo(() => [...new Set(me.models)], [me.models]);

  const drafts = useMemo(() => new Drafts(me.person.id), [me.person.id]);

  usePoll(async (signal) => {
    const next = await api.discordVoice();
    if (!signal.aborted) setDiscordVoice(next);
  }, 15_000);

  useEffect(() => {
    setTargetSpace(linkedSpace);
  }, [linkedSpace]);

  useEffect(() => {
    if (!threadId) setProfile(requestedProfile);
  }, [initialProfile, requestedProfile, threadId]);

  useEffect(() => {
    if (initialSite) setSelectedSite(initialSite);
  }, [initialSite]);

  const listed = threads.find((t) => t.id === threadId);
  const current = listed ?? (threadId ? placeholderThread(threadId) : null);
  const webThread = Boolean(listed && !listed.source);
  const sprite = current
    ? (profileSprite(me, current.profile) ?? current.sprite)
    : undefined;
  const currentTeam = current && me.teamTargets?.[current.profile];
  const access = chatAccess(listed);
  const canReply = !current || access.canReply;
  const canDriveChat = access.canDrive && access.canReply;
  const readOnly = !canReply && !access.canStop;
  const replyThread = useRef<string | null | undefined>(undefined);
  useLayoutEffect(() => {
    if (!canReply) return;
    replyThread.current = threadId;
    return () => {
      replyThread.current = undefined;
    };
  }, [threadId, canReply]);
  const isSharedThread =
    (current?.visibility ?? 'private') !== 'private' ||
    (current?.memberCount ?? 0) > 0;
  const busy = current?.state === 'running' || current?.state === 'queued';

  const refreshThreads = useCallback(async () => {
    try {
      const list = await api.threads();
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
    }
  }, []);

  const handleSnapshotEvent = useCallback(
    (event: SnapshotEvent) => {
      setSnapshots((prev) => {
        if (event.action === 'deleted') {
          return prev.filter((item) => item.id !== event.snapshotId);
        }
        return [
          event.snapshot,
          ...prev.filter((item) => item.id !== event.snapshot.id),
        ];
      });
      void refreshThreads();
    },
    [refreshThreads],
  );

  useEffect(() => {
    setArtifacts([]);
    setSnapshots([]);
    setContextTarget(undefined);
    setWorkbench(null);
    setMobilePane('chat');
    if (!current) {
      setSelectedSite(null);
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
        } else {
          setSelectedSite(null);
        }
      })
      .catch(() => {
        if (!cancelled) setArtifacts([]);
      });
    if (webThread) {
      void api
        .snapshots(current.id)
        .then((list) => {
          if (!cancelled) setSnapshots(list);
        })
        .catch(() => {
          if (!cancelled) setSnapshots([]);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [current?.id, webThread]);

  useEffect(() => {
    setListening(false);
    setSelectedSubagentId(null);
    setPresence({ participants: [], typing: [] });
    setShareOpen(false);
  }, [threadId]);

  const {
    view,
    hasEarlier,
    loadEarlier,
    awaiting,
    add,
    subagents,
    refreshSubagents,
    reconnecting,
  } = useThreadView(
    current?.id ?? null,
    busy,
    () => void refreshThreads(),
    handleArtifactEvent,
    setPresence,
    handleSnapshotEvent,
  );
  const running = isRunning(view);
  const [reaction, setReaction] = useState<Pose>('idle');
  const activeThread = useRef<string | null>(null);
  const latest = view.messages.at(-1);
  useEffect(() => {
    if (running) {
      activeThread.current = threadId;
      setReaction('idle');
      return;
    }
    const finished = threadId && activeThread.current === threadId;
    activeThread.current = null;
    if (!finished || latest?.role !== 'assistant') {
      setReaction('idle');
      return;
    }
    setReaction(
      latest.outcome === 'failed'
        ? 'error'
        : latest.outcome === 'done'
          ? 'success'
          : 'idle',
    );
    const timer = setTimeout(() => setReaction('idle'), 1800);
    return () => clearTimeout(timer);
  }, [threadId, running, latest?.role, latest?.outcome]);
  const [asleep, setAsleep] = useState(false);
  const resting =
    !listening && !sending && !running && !busy && !call && reaction === 'idle';
  useEffect(() => {
    setAsleep(false);
    if (!resting) return;
    const timer = setTimeout(() => setAsleep(true), 90_000);
    return () => clearTimeout(timer);
  }, [resting, threadId]);
  const pose =
    current?.state === 'queued'
      ? 'wait'
      : resting && (current?.wait === 'reply' || current?.wait === 'timer')
        ? 'wait'
        : view.turn
          ? /^thinking/i.test(view.turn.status ?? '') &&
            !view.turn.tools.some((tool) => tool.state === 'in_progress')
            ? 'think'
            : 'work'
          : running || sending
            ? 'think'
            : listening || call
              ? 'listen'
              : resting && asleep
                ? 'sleep'
                : reaction;
  const turnModel = runningModel(view);
  const worker =
    view.sandbox === undefined
      ? {
          sandbox: current?.sandbox,
          workerMetricsUrl: current?.workerMetricsUrl,
        }
      : { sandbox: view.sandbox, workerMetricsUrl: view.workerMetricsUrl };
  const sandboxState: SandboxState =
    view.sandboxState ??
    current?.sandboxState ??
    (worker.sandbox ? 'active' : 'none');
  const activeSnapshotId =
    view.activeSnapshotId !== undefined
      ? view.activeSnapshotId
      : (current?.activeSnapshotId ?? null);
  const checkpoints =
    current && webThread ? (
      <SnapshotSection
        key={current.id}
        thread={{
          ...current,
          ...worker,
          sandboxState,
          activeSnapshotId,
          canDrive: access.canDrive,
        }}
        disabled={running || busy}
        snapshots={snapshots}
        onSuspend={async () => {
          await api.suspendSandbox(current.id);
          await refreshThreads();
        }}
        onCapture={async (label) => {
          const created = await api.createSnapshot(current.id, label);
          setSnapshots((prev) => [
            created,
            ...prev.filter((item) => item.id !== created.id),
          ]);
        }}
        onRestore={async (snapshotId) => {
          const result = await api.restoreSnapshot(current.id, snapshotId);
          upsertMateThread(result.thread);
          await refreshThreads();
        }}
        onDelete={async (snapshotId) => {
          await api.deleteSnapshot(current.id, snapshotId);
          setSnapshots((prev) => prev.filter((item) => item.id !== snapshotId));
          await refreshThreads();
        }}
      />
    ) : null;
  const navigatorRef = useRef<ReturnType<typeof useMessageScroller>>(null);
  function jumpToMessage(id: string) {
    setMobilePane('chat');
    const navigator = navigatorRef.current;
    requestAnimationFrame(() => {
      if (navigator === navigatorRef.current)
        navigator?.scrollToMessage(id, { align: 'start', scrollMargin: 20 });
    });
  }

  const selectedModel =
    model && me.models?.includes(model)
      ? model
      : (defaultModel ?? me.profileModels?.[profile] ?? me.models?.[0] ?? '');

  const replyModel =
    replyChoice.thread === current?.id ? replyChoice.model : undefined;
  const replyEfforts =
    me.modelEfforts?.[replyModel || current?.model || ''] ?? [];
  const replyEffort =
    replyChoice.thread === current?.id &&
    replyEfforts.includes(replyChoice.effort)
      ? replyChoice.effort
      : '';
  const efforts = me.modelEfforts?.[selectedModel] ?? [];
  const selectedEffort = efforts.includes(effort) ? effort : '';

  const localVoice = me.voices?.some(({ id }) => id === voice)
    ? voice
    : (me.defaultVoice ?? '');
  const callVoice =
    call?.transcript.voice &&
    me.voices?.some(({ id }) => id === call.transcript.voice)
      ? call.transcript.voice
      : null;
  const voices = me.voices?.map((v) =>
    v.label === 'PVC' ? { ...v, label: 'Johnny' } : v,
  );
  const discordVoiceOption =
    discordVoice.inCall && discordVoice.voice
      ? (voices?.find(({ id }) => id === discordVoice.voice) ?? null)
      : null;
  const selectedVoice = call
    ? (callVoice ?? localVoice)
    : (discordVoiceOption?.id ?? localVoice);
  const voiceLocked = !call && discordVoiceOption !== null;
  const voiceOptions = [
    ...(me.defaultVoice ? [] : [{ value: '', label: 'Default voice' }]),
    ...(voices?.map((v) => ({
      value: v.id,
      label: v.label,
      meta: v.id === selectedVoice ? 'active' : undefined,
    })) ?? []),
  ];

  const handleVoiceChange = useCallback((next: string) => {
    setVoice(next);
    if (next) callRef.current?.setVoice(next);
  }, []);

  const showFlash = useCallback((message: string) => {
    setFlash(message);
  }, []);

  const saveDefaultModel = async (next: string | null) => {
    setSavingDefault(true);
    setFlash(null);
    try {
      const saved = await api.setDefaultModel(next);
      setDefaultModel(saved.defaultModel);
      if (!current) {
        setModel('');
        setEffort('');
      }
    } catch (error) {
      showFlash(
        error instanceof Error
          ? error.message
          : 'The default model was not saved.',
      );
    } finally {
      setSavingDefault(false);
    }
  };

  const handleSend = useCallback(
    async ({
      text,
      attachments,
      images,
    }: {
      text: string;
      attachments: Attachment[];
      images?: UploadImage[];
    }): Promise<boolean> => {
      if (replyThread.current !== threadId || sending) return false;
      setSending(true);
      setFlash(null);
      try {
        if (/^\/remember(?:\s|$)/i.test(text.trim())) {
          const fact = text.trim().slice('/remember'.length).trim();
          if (
            !personalProfile ||
            memberView ||
            (current
              ? current.profile !== personalProfile ||
                current.source ||
                current.automationId ||
                current.role !== 'owner' ||
                (current.visibility ?? 'private') !== 'private' ||
                current.memberCount
              : targetSpace || profile !== personalProfile)
          ) {
            showFlash('Use /remember only in your own unshared personal chat.');
            return false;
          }
          if (!fact || attachments.length || images?.length) {
            showFlash(
              'Use /remember followed by a text fact, without attachments.',
            );
            return false;
          }
          await api.suggestMemory(fact);
          showFlash(
            'Sent for review. Approve it in Settings → Privacy & memory.',
          );
          return true;
        }
        const body = {
          text,
          ...(attachments.length ? { attachments } : {}),
          ...((images?.length ?? 0) > 1 ? { images } : { image: images?.[0] }),
        };
        if (!current) {
          const created = await api.createThread({
            ...body,
            ...(profile && profile !== personalProfile ? { profile } : {}),
            ...(model && model === selectedModel ? { model } : {}),
            ...(selectedEffort ? { effort: selectedEffort } : {}),
            ...(targetSpace
              ? { visibility: 'space' as const, spaceId: targetSpace }
              : {}),
          });
          setTargetSpace(null);
          setModel('');
          setEffort('');
          upsertMateThread(created);
          onNavigate(`/mate/${encodeURIComponent(created.id)}`);
          return true;
        }
        if (!running) awaiting(true);
        const sent = await api.send(current.id, {
          ...body,
          ...(!current.source && replyModel ? { model: replyModel } : {}),
          ...(!current.source && replyEffort ? { effort: replyEffort } : {}),
        });
        if (sent) add(sent);
        if (replyThread.current === threadId) setSendCount((n) => n + 1);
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
      threadId,
      sending,
      current,
      profile,
      personalProfile,
      selectedModel,
      model,
      replyModel,
      replyEffort,
      selectedEffort,
      targetSpace,
      onNavigate,
      running,
      awaiting,
      add,
      refreshThreads,
      showFlash,
    ],
  );

  const sendPrompt = canReply
    ? (text: string) => void handleSend({ text, attachments: [] })
    : undefined;
  const sendDecision = !busy && !running && !sending ? sendPrompt : undefined;

  const [starring, setStarring] = useState(false);
  const toggleFavourite = async (thread: Thread) => {
    setStarring(true);
    try {
      const result = await api.setThreadFavourite(thread.id, !thread.favourite);
      updateMateThreadPreferences(thread.id, result);
    } catch (error) {
      showFlash(
        error instanceof Error
          ? error.message
          : 'Could not update the favourite.',
      );
    } finally {
      setStarring(false);
    }
  };

  const [archiving, setArchiving] = useState(false);
  const visibleThread = useRef<string | null>(null);
  useLayoutEffect(() => {
    visibleThread.current = threadId;
    return () => {
      visibleThread.current = null;
    };
  }, [threadId]);
  const archiveSession = async (thread: Thread) => {
    setArchiving(true);
    try {
      const archived = await setSessionArchived(thread, !thread.archived);
      if (archived && visibleThread.current === thread.id) {
        onNavigate('/mate');
      }
    } catch (error) {
      showFlash(
        error instanceof Error
          ? error.message
          : 'Could not update the session archive.',
      );
    } finally {
      setArchiving(false);
    }
  };

  const handleFork = useCallback(async () => {
    if (!current || sending) return;
    setSending(true);
    setFlash(null);
    try {
      const forked = await api.forkThread(current.id);
      upsertMateThread(forked);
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
      setListening(typing);
      if (!current || !webThread || !canDriveChat || !isSharedThread) return;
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
    [current, webThread, isSharedThread, canDriveChat],
  );

  const startCall = useCallback(
    (mode: 'talk' | 'listen' = 'talk') => {
      if (callRef.current) return;
      setFlash(null);
      setCall({ mode, state: 'connecting', transcript: emptyTranscript });
      callRef.current = new Call(
        current?.id ?? null,
        selectedVoice,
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
            if (message.type === 'voice') {
              setVoice(message.voice);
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
    [current?.id, selectedVoice, onNavigate, refreshThreads, showFlash],
  );

  const draftKey = current
    ? `thread:${current.id}`
    : initialAsk
      ? `ask:${initialAsk}`
      : 'new';

  const dismissFlash = (
    <button
      type="button"
      aria-label="Dismiss error"
      onClick={() => setFlash(null)}
      className="text-destructive hover:opacity-80"
    >
      <X aria-hidden="true" className="size-3.5" />
    </button>
  );
  const serviceNotice =
    (flash === 'Crew is restarting' ||
      flash?.includes("Crew can't reach its memory")) &&
    !(current && mobile && mobilePane === 'workbench') ? (
      <Checkpoint role="alert" className="text-destructive">
        {flash === 'Crew is restarting' && (
          <RefreshCw aria-hidden="true" className="size-4" />
        )}
        <span className="text-sm font-medium">{flash}</span>
        {dismissFlash}
      </Checkpoint>
    ) : null;
  const selectorClass =
    'h-11 sm:h-7 min-w-0 px-1 max-sm:w-11 max-sm:[&>span]:hidden max-sm:[&>svg:last-child]:hidden';
  const pickerClass =
    'inline-flex min-w-0 items-center max-sm:w-11 [&>button]:min-w-0 max-sm:[&>button]:h-11 max-sm:[&>button]:w-11 max-sm:[&>button]:px-1';

  const openContext = (target: ContextTarget) => {
    setContextTarget(target);
    setWorkbench('context');
    setMobilePane('workbench');
  };
  const openArtifact = (site: string) => {
    setSelectedSite(site);
    setWorkbench('preview');
    setMobilePane('workbench');
  };
  const inspectSubagent = (id?: string) => {
    if (id) setSelectedSubagentId(id);
    setWorkbench('subagents');
    setMobilePane('workbench');
  };
  const audioPanel = useRef<{ open(): void }>(null);
  const audioEligible =
    !call &&
    !memberView &&
    canDriveChat &&
    current &&
    privateAudioThread(current, me.person.id);
  const controls = useChatControls({
    thread: current?.id ?? null,
    assignments: subagents,
    running,
    canDrive: canDriveChat,
    canStop: access.canStop,
    inspect: inspectSubagent,
    context: () => openContext({ section: 'turn' }),
    audio: audioEligible ? () => audioPanel.current?.open() : undefined,
    showChat: () => setMobilePane('chat'),
    refreshSubagents,
  });
  const [callPickerOpen, setCallPickerOpen] = useState(false);
  const callControls =
    me.person.voice && !call && (!current || canDriveChat) ? (
      <Popover.Root open={callPickerOpen} onOpenChange={setCallPickerOpen}>
        <Popover.Trigger asChild>
          <Button
            type="button"
            variant="ghost"
            className="size-11 p-0"
            aria-label="Voice call"
            title={
              voiceLocked
                ? `Voice call · ${voiceOptions.find(({ value }) => value === selectedVoice)?.label ?? selectedVoice}`
                : 'Voice call'
            }
          >
            <Phone aria-hidden="true" />
          </Button>
        </Popover.Trigger>
        {callPickerOpen && (
          <Popover.Portal
            forceMount
            container={
              typeof document === 'undefined' ? undefined : document.body
            }
          >
            <Popover.Content
              forceMount
              side="top"
              align="end"
              sideOffset={5}
              collisionPadding={10}
              aria-label="Voice call"
              className="z-50 w-60 space-y-2 rounded-xl border bg-popover p-3 text-popover-foreground shadow-xl"
            >
              {!!voices?.length && (
                <label className="flex items-center justify-between gap-2 text-sm">
                  Voice
                  <select
                    aria-label="Voice"
                    value={selectedVoice}
                    disabled={voiceLocked}
                    onChange={(event) => handleVoiceChange(event.target.value)}
                    className="min-w-0 max-w-36 rounded-md border bg-background px-2 py-2"
                  >
                    {voiceOptions.map(({ value, label }) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <Popover.Close asChild>
                <Button
                  type="button"
                  className="w-full"
                  onClick={() => startCall('talk')}
                >
                  <Phone aria-hidden="true" /> Call
                </Button>
              </Popover.Close>
            </Popover.Content>
          </Popover.Portal>
        )}
      </Popover.Root>
    ) : null;
  const firstName = me.person.name.trim().split(/\s+/)[0] || me.person.name;
  const usage = {
    turnsToday: me.turnsToday,
    fallback: me.fallback,
  };
  return (
    <div className="relative flex min-h-0 flex-1 overflow-hidden">
      <div className="flex min-w-0 flex-1 flex-col">
        {discordVoice.inCall && (
          <div
            role="status"
            aria-live="polite"
            className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-secondary/70 px-4 py-2 text-xs"
          >
            <Dot pulse className="text-status-live" />
            <Headphones
              aria-hidden="true"
              className="size-3.5 text-muted-foreground"
            />
            <span className="font-medium text-foreground">
              Crew is in a Discord voice call
            </span>
            {discordVoiceOption && (
              <span className="font-mono text-[11px] text-muted-foreground">
                · {discordVoiceOption.label}
              </span>
            )}
          </div>
        )}
        {current ? (
          <header
            data-chat-header=""
            className="sticky top-0 z-20 flex shrink-0 md:flex-wrap items-center justify-between gap-1 border-b border-border bg-card px-1 py-1 lg:gap-2 lg:px-4 lg:py-2"
          >
            {sidebarTrigger}
            <div className="flex min-w-0 items-center gap-2 max-lg:flex-1 max-md:gap-1 max-md:[&>[data-slot=badge]]:max-w-[35%] max-md:[&>[data-slot=badge]]:overflow-hidden">
              <div className="flex min-w-0 items-center gap-2">
                <button
                  type="button"
                  className="-mx-2 grid size-11 shrink-0 place-items-center rounded-md hover:bg-muted"
                  aria-label={`Session status: ${sessionStatusWord(current)}. Inspect turn`}
                  onClick={() => openContext({ section: 'turn' })}
                >
                  <SessionDot thread={current} />
                </button>
                <h1 className="truncate text-sm font-semibold">
                  {currentTeam && (
                    <span className="mr-2 text-muted-foreground">
                      Team · {profileLabel(current.profile)}
                    </span>
                  )}
                  {current.title || 'Untitled session'}
                </h1>
              </div>

              {current.source && (
                <Badge tone="idle">
                  {current.source === 'discord' ? 'Discord' : 'Slack'}
                </Badge>
              )}
              {!current.source &&
                current.visibility !== 'space' &&
                current.visibility !== 'household' &&
                (isSharedThread ? (
                  <Badge tone="accent">Shared</Badge>
                ) : (
                  <Lock
                    role="img"
                    aria-label="Private"
                    className="size-3.5 shrink-0 text-muted-foreground"
                  />
                ))}
              {current.visibility === 'space' && (
                <Badge tone="accent">
                  {current.spaceId ? `#${current.spaceId}` : 'Space'}
                </Badge>
              )}
              {current.visibility === 'household' && (
                <Badge tone="accent">
                  <Globe aria-hidden="true" className="size-3" />
                  Household
                </Badge>
              )}
              {!current.source && sandboxState === 'snapshotted' && (
                <Badge tone="accent">Snapshotted</Badge>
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

            <div className="flex shrink-0 lg:hidden">
              {mobilePane === 'chat' && (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label="New chat"
                  className="hidden sm:inline-flex size-11 md:hidden"
                  onClick={() => onNavigate('/mate')}
                >
                  <SquarePen aria-hidden="true" />
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-11 aria-pressed:bg-muted"
                aria-label={
                  mobilePane === 'chat' ? 'Workbench' : 'Back to chat'
                }
                aria-pressed={mobilePane === 'workbench'}
                onClick={() => {
                  if (mobilePane === 'chat') {
                    setWorkbench((tab) => tab ?? 'auto');
                    setMobilePane('workbench');
                  } else setMobilePane('chat');
                }}
              >
                {mobilePane === 'chat' ? (
                  <PanelRight aria-hidden="true" />
                ) : (
                  <ArrowLeft aria-hidden="true" />
                )}
              </Button>
              <SessionMenu header thread={current} onNavigate={onNavigate} />
            </div>
            <div className="hidden md:flex items-center lg:gap-2">
              {current.favourite !== undefined && (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="size-11"
                  aria-label="Favourite"
                  title="Favourite"
                  aria-pressed={current.favourite}
                  disabled={starring}
                  onClick={() => void toggleFavourite(current)}
                >
                  <Star
                    aria-hidden="true"
                    className={cn(
                      'size-3.5',
                      current.favourite && 'fill-current',
                    )}
                  />
                </Button>
              )}

              {current && (
                <Button
                  type="button"
                  size="sm"
                  variant={workbenchOpen ? 'default' : 'outline'}
                  className="hidden lg:inline-flex"
                  aria-expanded={workbenchOpen}
                  onClick={() => {
                    setWorkbench(workbenchOpen ? null : 'auto');
                    setMobilePane('chat');
                  }}
                >
                  <PanelRight aria-hidden="true" className="size-3.5" />
                  Workbench
                </Button>
              )}
            </div>
          </header>
        ) : null}

        {reconnecting && (
          <div
            role="status"
            className="shrink-0 border-b bg-muted/50 px-4 py-2 text-xs"
          >
            Reconnecting to chat…
          </div>
        )}

        {(current?.callPeers?.length ?? 0) > 0 && !call && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/50 px-4 py-2 text-xs">
            <div className="flex items-center gap-2">
              <Dot pulse className="text-status-live" />
              <span className="font-medium text-foreground">
                {current?.callPeers?.map((p) => p.name).join(', ')}{' '}
                {(current?.callPeers?.length ?? 0) === 1 ? 'is' : 'are'} on a
                call
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              {canDriveChat && me.person.voice && (
                <Button
                  type="button"
                  size="xs"
                  onClick={() => startCall('talk')}
                >
                  <Phone aria-hidden="true" />
                  Join call
                </Button>
              )}
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => startCall('listen')}
              >
                <Headphones aria-hidden="true" />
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
              voices={voices}
              voice={selectedVoice}
              canSwitchVoice={me.person.voice && call.mode === 'talk'}
              onVoiceChange={handleVoiceChange}
              onHangup={() => callRef.current?.hangup()}
            />
          </div>
        )}

        {flash && !serviceNotice && (
          <Alert
            variant="destructive"
            className="flex shrink-0 items-center justify-between gap-2 rounded-none border-x-0 border-t-0 px-4 py-2"
          >
            <AlertDescription className="col-start-1 text-destructive">
              {flash}
            </AlertDescription>
            {dismissFlash}
          </Alert>
        )}

        <div
          ref={splitContainerRef}
          className="flex min-h-0 flex-1 flex-col lg:flex-row"
        >
          {!current ? (
            <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overflow-x-hidden max-sm:[container:chat-start_/size]">
              <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col items-center px-3 pt-4 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:justify-center sm:px-6 sm:py-8">
                <div className="shrink-0 max-sm:mt-auto [@container_chat-start_(height<540px)]:hidden">
                  <AgentMenu me={me} id={defaultProfile}>
                    <GhostFleet />
                  </AgentMenu>
                </div>
                <h1 className="mt-2 text-center text-xl [@container_chat-start_(height<350px)]:sr-only sm:mt-3 font-semibold tracking-tight text-foreground sm:text-3xl">
                  Ready, {firstName}. What are we shipping?
                </h1>
                <div
                  className={cn(
                    'mt-2.5 flex flex-wrap items-center justify-center gap-2 font-mono text-xs text-muted-foreground',
                    me.turnsToday === undefined &&
                      !me.fallback &&
                      !targetSpace &&
                      'max-sm:hidden',
                  )}
                >
                  <span
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-0.5',
                      me.turnsToday === undefined && 'max-sm:hidden',
                    )}
                  >
                    <UsageDot usage={usage} />
                    <span>
                      {me.turnsToday === undefined
                        ? `${threads.length} sessions`
                        : `${me.turnsToday} turns today`}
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
                      className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary px-2 py-0.5 text-secondary-foreground hover:opacity-80 max-sm:min-h-11 max-sm:max-w-full max-sm:break-all"
                    >
                      #{targetSpace}
                      <X aria-hidden="true" className="size-3" />
                    </button>
                  )}
                </div>

                <div className="mt-auto w-full pt-4 sm:mt-6 sm:pt-0">
                  <div
                    id="new-chat-options"
                    className="mb-2 flex items-center gap-2"
                  >
                    {(personalProfile || specialistProfiles.length > 0) && (
                      <OptionSelector
                        label={
                          personalProfile ||
                          Object.keys(me.teamTargets ?? {}).length
                            ? 'Chat with'
                            : 'Agent'
                        }
                        side="top"
                        fullWidth
                        className="h-auto min-w-0 gap-3 rounded-lg border-input bg-card px-3 py-2 text-base font-semibold dark:bg-input/30"
                        value={profile}
                        options={(personalProfile
                          ? [personalProfile, ...specialistProfiles]
                          : specialistProfiles
                        ).map((p) => ({
                          value: p,
                          label: me.teamTargets?.[p]
                            ? `Team · ${profileLabel(p)}`
                            : profileLabel(p),
                          description: me.teamTargets?.[p]
                            ? [
                                `Coordinator: ${me.teamTargets[p].coordinator}`,
                                me.teamTargets[p].description,
                              ]
                                .filter(Boolean)
                                .join(' · ')
                            : p === personalProfile
                              ? 'Your personal assistant'
                              : (me.profileDescriptions?.[p] ??
                                'General assistance'),
                          meta:
                            (p === profile
                              ? selectedModel
                              : (defaultModel ??
                                me.profileModels?.[p] ??
                                me.models?.[0])) || 'Default model',
                          icon: me.teamTargets?.[p] ? (
                            <Users className="size-12 shrink-0 p-2" />
                          ) : (
                            <AgentMark
                              name={p}
                              sprite={profileSprite(me, p)}
                              className="size-12"
                            />
                          ),
                        }))}
                        onValueChange={setProfile}
                      />
                    )}
                  </div>
                  {serviceNotice}
                  <Composer
                    variant="hero"
                    onTyping={handleTyping}
                    audience={
                      <OptionSelector
                        label="Space"
                        variant="ghost"
                        className={selectorClass}
                        align="end"
                        value={targetSpace ?? ''}
                        icon={<Hash aria-hidden="true" className="size-4" />}
                        options={[
                          { value: '', label: 'Private' },
                          ...spaceOptions(spaces),
                        ]}
                        onValueChange={(val) =>
                          setTargetSpace(spaces.includes(val) ? val : null)
                        }
                      />
                    }
                    toolbarRight={callControls}
                    modelPicker={
                      me.models?.length ? (
                        <div className={pickerClass}>
                          <ModelPicker
                            value={selectedModel}
                            models={pickerModels}
                            modelEfforts={me.modelEfforts}
                            textOnlyModels={me.textOnlyModels}
                            effort={selectedEffort}
                            onPick={(value, level) => {
                              setModel(value);
                              setEffort(level);
                            }}
                            defaultModel={defaultModel}
                            savingDefault={savingDefault}
                            onSaveDefault={
                              memberView ? undefined : saveDefaultModel
                            }
                            inputRef={composerInput}
                          />
                        </div>
                      ) : null
                    }
                    drafts={drafts}
                    draftKey={draftKey}
                    inputRef={composerInput}
                    prefill={initialAsk}
                    running={running}
                    sending={sending}
                    disabled={false}
                    placeholder={
                      targetSpace
                        ? `Start a session in #${targetSpace}…`
                        : 'Ask anything…'
                    }
                    onSend={handleSend}
                    onError={showFlash}
                  />
                </div>
              </div>
            </div>
          ) : (
            <div
              className={cn(
                'flex min-h-0 min-w-0 flex-1 flex-col',
                mobilePane === 'workbench' && 'hidden lg:flex',
              )}
            >
              <Conversation key={current.id}>
                <ConversationNavigator ref={navigatorRef} />
                <ReadingPosition
                  sendCount={sendCount}
                  drafts={drafts}
                  thread={current.id}
                  oldest={view.messages[0]?.id}
                  count={view.messages.length}
                  hasEarlier={hasEarlier}
                  loadEarlier={loadEarlier}
                >
                  {hasEarlier && (
                    <ConversationItem messageId="load-earlier">
                      <div className="flex justify-center">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => void loadEarlier()}
                        >
                          Load earlier messages
                        </Button>
                      </div>
                    </ConversationItem>
                  )}
                  <MessageList
                    viewerId={me.person.id}
                    onDecision={sendDecision}
                    onRetry={
                      sendDecision
                        ? () =>
                            sendDecision(
                              'Retry the last failed turn. Check for partial work before repeating any actions.',
                            )
                        : undefined
                    }
                    queued={current.state === 'queued'}
                    inspect={inspect}
                    view={{ ...view, ...worker, sandboxState }}
                    onOpenContext={openContext}
                    threadId={threadId}
                    emptyLabel={current.title || 'Chat'}
                    artifacts={artifacts}
                    shared={isSharedThread}
                    onInspectSubagent={controls.inspect}
                  />
                  {serviceNotice && (
                    <ConversationItem messageId="crew-service-notice">
                      {serviceNotice}
                    </ConversationItem>
                  )}
                </ReadingPosition>
              </Conversation>

              {webThread && !current.archived && readOnly && (
                <div
                  role="note"
                  className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-secondary/60 px-4 py-2 text-xs text-muted-foreground sm:px-6"
                >
                  <span>
                    This session is read-only. Fork it to continue in your own
                    copy.
                  </span>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={sending}
                    onClick={() => void handleFork()}
                  >
                    <GitFork aria-hidden="true" />
                    Fork chat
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

              <div className="mx-auto w-full max-w-3xl shrink-0 bg-background px-2 max-sm:max-h-[60%] max-sm:overflow-y-auto max-sm:overscroll-contain pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-2 sm:px-6 sm:pb-5">
                <div className="mb-1 grid grid-cols-[minmax(0,1fr)_auto] items-center">
                  {audioEligible && (
                    <AudioPanel
                      ref={audioPanel}
                      key={current.id}
                      thread={current.id}
                      turn={
                        latest?.role === 'assistant' ? latest.id : undefined
                      }
                    />
                  )}
                  <div className="col-start-1 row-start-2 flex min-w-0 items-center gap-0.5">
                    <ComposerByline
                      checkpoints={checkpoints}
                      key={threadId}
                      agentLabel={
                        current.profile === personalProfile
                          ? (me.personalProfile?.name ?? 'Personal chat')
                          : currentTeam
                            ? `Team: ${profileLabel(current.profile)}, Coordinator: ${currentTeam.coordinator}`
                            : `Agent: ${profileLabel(current.profile) || 'Agent'}`
                      }
                      avatar={{
                        name: current.profile,
                        sprite,
                        pose,
                        className: 'size-10',
                      }}
                      closed={webThread && current.state === 'closed'}
                      view={{ ...view, ...worker, sandboxState }}
                      queued={current.state === 'queued'}
                      onOpenContext={openContext}
                      onInspectSubagent={controls.inspect}
                    >
                      <ArtifactGlyph
                        artifacts={artifacts}
                        onOpen={openArtifact}
                        writing={
                          !!view.turn?.tools.some(
                            (tool) =>
                              tool.state === 'in_progress' &&
                              /^site: (create|write files)\b/.test(tool.title),
                          )
                        }
                      />
                    </ComposerByline>
                  </div>
                </div>
                {current.archived && (
                  <div
                    role="status"
                    className="flex w-full flex-wrap items-center gap-3 rounded-xl border border-border bg-secondary/60 p-4 text-sm"
                  >
                    <Archive
                      className="size-5 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <div className="min-w-40 flex-1">
                      <strong>Archived session</strong>
                      <p className="text-xs text-muted-foreground">
                        {current.role === 'owner'
                          ? 'Restore to reply here, or fork the conversation into a new session.'
                          : 'Fork the conversation to reply in your own session.'}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={sending || archiving}
                      onClick={() => void handleFork()}
                    >
                      <GitFork aria-hidden="true" />
                      Fork
                    </Button>
                    {current.role === 'owner' && (
                      <Button
                        size="sm"
                        disabled={sending || archiving}
                        onClick={() => void archiveSession(current)}
                      >
                        <ArchiveRestore aria-hidden="true" />
                        {archiving ? 'Restoring…' : 'Restore'}
                      </Button>
                    )}
                  </div>
                )}
                {!canReply && access.canStop && (
                  <div
                    role="note"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-secondary/60 px-4 py-3 text-sm"
                  >
                    <span className="min-w-40 flex-1">
                      You can stop active work here, but you can’t reply or
                      steer assignments.
                    </span>
                    <TurnStop controls={controls} />
                  </div>
                )}
                {canReply && (
                  <Composer
                    key={draftKey}
                    toolbarRight={callControls}
                    drafts={drafts}
                    draftKey={draftKey}
                    inputRef={composerInput}
                    prefill={null}
                    running={running}
                    sending={sending}
                    disabled={false}
                    modelPicker={
                      !current.source && me.models?.length ? (
                        <div className={pickerClass}>
                          <ModelPicker
                            value={replyModel || current.model || ''}
                            models={pickerModels}
                            modelEfforts={me.modelEfforts}
                            textOnlyModels={me.textOnlyModels}
                            effort={replyEffort}
                            threadEffort={current.effort}
                            threadModel={current.model ?? ''}
                            onPick={(value, effort) =>
                              setReplyChoice({
                                thread: current.id,
                                model: value === current.model ? '' : value,
                                effort,
                              })
                            }
                            defaultModel={defaultModel}
                            savingDefault={savingDefault}
                            onSaveDefault={
                              memberView ? undefined : saveDefaultModel
                            }
                            activeModel={running ? turnModel : undefined}
                            inputRef={composerInput}
                          />
                        </div>
                      ) : null
                    }
                    onTyping={handleTyping}
                    placeholder={
                      current.source === 'discord'
                        ? 'Reply in Discord…'
                        : 'Reply…'
                    }
                    onSend={handleSend}
                    controls={controls}
                    onError={showFlash}
                  />
                )}
              </div>
            </div>
          )}

          {current && workbench && (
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
                style={
                  {
                    '--wb-width':
                      workbenchPct !== null
                        ? `${workbenchPct}%`
                        : artifacts.length
                          ? '48%'
                          : 'min(28rem, 48%)',
                  } as CSSProperties
                }
                className={cn(
                  'motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-right-2 motion-safe:duration-200 min-h-0 min-w-0 w-full flex-1 overflow-hidden lg:w-[var(--wb-width)] lg:flex-none',
                  mobilePane === 'chat' && 'hidden lg:block',
                )}
              >
                <ArtifactWorkbench
                  artifacts={artifacts}
                  selectedSite={selectedSite}
                  onSelectSite={setSelectedSite}
                  tab={
                    workbench === 'auto'
                      ? artifacts.length
                        ? 'preview'
                        : !mobile && subagents.length
                          ? 'subagents'
                          : 'context'
                      : workbench === 'subagents'
                        ? 'subagents'
                        : !artifacts.length && workbench !== 'timeline'
                          ? 'context'
                          : workbench
                  }
                  onSelectTab={(tab) => {
                    setContextTarget(undefined);
                    setWorkbench(tab);
                  }}
                  subagentCount={subagents.length}
                  runningSubagentCount={
                    subagents.filter((s) => s.status === 'running').length
                  }
                  subagentsNode={
                    <>
                      <WhatsActive
                        key={current.id}
                        thread={listed}
                        me={me}
                        view={view}
                      />
                      <SubagentPanel
                        key={JSON.stringify([me.person.id, current.id])}
                        threadId={current.id}
                        subagents={subagents}
                        selectedId={selectedSubagentId}
                        onSelect={setSelectedSubagentId}
                        actions={controls}
                        onRefresh={refreshSubagents}
                      />
                    </>
                  }
                  context={
                    <SessionContext
                      actions={
                        <div className="flex flex-wrap gap-2">
                          {webThread && (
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
                          {!current.source && current.role === 'owner' && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              title={
                                current.archived
                                  ? 'Show in active sessions without changing the worker.'
                                  : 'Move to Archived sessions without stopping the worker.'
                              }
                              disabled={archiving}
                              onClick={() => void archiveSession(current)}
                            >
                              {current.archived ? (
                                <ArchiveRestore aria-hidden="true" />
                              ) : (
                                <Archive aria-hidden="true" />
                              )}
                              {current.archived
                                ? 'Unarchive session'
                                : 'Archive session'}
                            </Button>
                          )}
                        </div>
                      }
                      target={
                        workbench === 'context' ? contextTarget : undefined
                      }
                      onLatest={() => setContextTarget({ section: 'turn' })}
                      profileName={profileLabel(current.profile)}
                      thread={{
                        ...current,
                        sprite,
                        ...worker,
                        sandboxState,
                        activeSnapshotId,
                      }}
                      view={view}
                      version={version}
                      artifacts={artifacts}
                      checkpoints={checkpoints}
                      availableMcpTools={me.availableMcpTools}
                      onMcpToolsChange={
                        webThread
                          ? async (mcpTools) => {
                              const { thread: updated } =
                                await api.setThreadMcpTools(
                                  current.id,
                                  mcpTools,
                                );
                              publishMateThreads(
                                threads.map((t) =>
                                  t.id === updated.id
                                    ? { ...t, mcpTools: updated.mcpTools }
                                    : t,
                                ),
                              );
                            }
                          : undefined
                      }
                      onPreview={(site) => {
                        setSelectedSite(site);
                        setWorkbench('preview');
                      }}
                      onJump={jumpToMessage}
                    />
                  }
                  timeline={
                    <SessionTimeline
                      agent={{ profile: current.profile, sprite }}
                      messages={view.messages}
                      threadId={current.id}
                      hasEarlier={hasEarlier}
                      loadEarlier={loadEarlier}
                      onJump={jumpToMessage}
                    />
                  }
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
                    setArtifacts((prev) =>
                      prev.filter((item) => item.site !== site),
                    );
                  }}
                  onSendPrompt={sendPrompt}
                  onClose={() => {
                    setWorkbench(null);
                    setMobilePane('chat');
                  }}
                />
              </div>
            </>
          )}
        </div>
      </div>

      {shareOpen && current && webThread && (
        <ShareModal
          spaces={spaces}
          thread={current}
          meId={me.person.id}
          isAdmin={me.person.admin === true}
          onUpdated={(updated) => {
            upsertMateThread(updated);
          }}
          onClose={() => setShareOpen(false)}
        />
      )}
    </div>
  );
}
