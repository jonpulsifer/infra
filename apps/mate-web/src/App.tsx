import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CallPanel } from './components/CallPanel.tsx';
import { Chat } from './components/Chat.tsx';
import { Settings } from './components/Settings.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { ApiError, api } from './lib/api.ts';
import { Drafts } from './lib/drafts.ts';
import {
  type Route,
  readRoute,
  routeHash,
  type SettingsTab,
} from './lib/navigation.ts';
import type { Me, Thread } from './lib/types.ts';
import { Call, type CallState } from './voice/call.ts';
import { emptyTranscript, type Transcript, transcribe } from './voice/talk.ts';

type Load =
  | { kind: 'loading' }
  | { kind: 'ready'; me: Me }
  | { kind: 'refused' }
  | { kind: 'failed'; message: string };

type CallView = { state: CallState; transcript: Transcript };

const FLASH_MS = 6000;

function readInitialAppearance(): string {
  try {
    const saved = localStorage.getItem('mate.appearance');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {}
  return 'system';
}

export function App() {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [appearance, setAppearance] = useState(readInitialAppearance);

  useEffect(() => {
    document.documentElement.dataset.appearance = appearance;
    try {
      localStorage.setItem('mate.appearance', appearance);
    } catch {}
  }, [appearance]);

  const fetchMe = useCallback(async () => {
    try {
      setLoad({ kind: 'ready', me: await api.me() });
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

  const refreshMe = useCallback(async () => {
    try {
      setLoad({ kind: 'ready', me: await api.me() });
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) {
        setLoad({ kind: 'refused' });
      }
    }
  }, []);

  useEffect(() => {
    void fetchMe();
  }, [fetchMe]);

  switch (load.kind) {
    case 'loading':
      return <div className="splash">mate</div>;
    case 'refused':
      return <NotListed />;
    case 'failed':
      return (
        <div className="splash">
          <p>{load.message}</p>
          <button type="button" className="new-chat" onClick={fetchMe}>
            Try again
          </button>
        </div>
      );
    case 'ready':
      return (
        <Home
          me={load.me}
          appearance={appearance}
          onAppearance={setAppearance}
          refreshMe={refreshMe}
        />
      );
  }
}

function NotListed() {
  return (
    <div className="splash">
      <h1>Hi there</h1>
      <p>
        You are not on mate&apos;s household list, so mate cannot chat with you
        here.
      </p>
      <p className="muted">
        Ask whoever runs mate to add your tailnet login, then reload.
      </p>
    </div>
  );
}

function settingsDepth(): number {
  const value: unknown = history.state?.mateSettingsDepth;
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? value
    : 0;
}

function placeholder(id: string): Thread {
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

function Home({
  me,
  appearance,
  onAppearance,
  refreshMe,
}: {
  me: Me;
  appearance: string;
  onAppearance: (next: string) => void;
  refreshMe: () => Promise<void>;
}) {
  const [threads, setThreads] = useState<Thread[]>([]);
  const [route, setRoute] = useState(() => readRoute(location.hash));
  const routeRef = useRef(route);
  const drafts = useMemo(() => new Drafts(me.person.id), [me.person.id]);
  const currentId = route.thread;
  const current = currentId
    ? (threads.find((thread) => thread.id === currentId) ??
      placeholder(currentId))
    : null;
  const settingsTab = route.tab;
  const [profile, setProfile] = useState(me.person.profile);
  const [model, setModel] = useState('');
  const [voiceProfile, setVoiceProfile] = useState('');
  const selectedVoiceProfile = me.voiceProfiles?.some(
    ({ id }) => id === voiceProfile,
  )
    ? voiceProfile
    : '';
  const [sidebar, setSidebar] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const [call, setCall] = useState<CallView | null>(null);
  const callRef = useRef<Call | null>(null);

  const refreshThreads = useCallback(async () => {
    try {
      const list = await api.threads();
      setThreads(list);
    } catch {}
  }, []);

  useEffect(() => {
    void refreshThreads();
    const onFocus = () => {
      void refreshThreads();
      void refreshMe();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refreshThreads, refreshMe]);

  useEffect(() => {
    if (!threads.some((thread) => thread.topicPending)) return;
    const timer = setTimeout(() => {
      if (!document.hidden) void refreshThreads();
    }, 10_000);
    return () => clearTimeout(timer);
  }, [threads, refreshThreads]);

  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => setFlash(null), FLASH_MS);
    return () => clearTimeout(timer);
  }, [flash]);

  useEffect(() => {
    const restore = () => {
      const next = readRoute(location.hash);
      if (routeHash(next) === routeHash(routeRef.current)) return;
      routeRef.current = next;
      setRoute(next);
      setSidebar(false);
    };
    window.addEventListener('popstate', restore);
    window.addEventListener('hashchange', restore);
    return () => {
      window.removeEventListener('popstate', restore);
      window.removeEventListener('hashchange', restore);
    };
  }, []);

  const navigate = useCallback((next: Route, replace = false) => {
    setSidebar(false);
    const hash = routeHash(next);
    if (hash === routeHash(routeRef.current)) return;
    const from = routeRef.current;
    const previousDepth = settingsDepth();
    const depth = next.tab
      ? from.tab
        ? previousDepth
          ? previousDepth + 1
          : 0
        : 1
      : 0;
    history[replace ? 'replaceState' : 'pushState'](
      { mateSettingsDepth: depth },
      '',
      `${location.pathname}${location.search}${hash}`,
    );
    routeRef.current = next;
    setRoute(next);
  }, []);

  const select = (thread: Thread | null) =>
    navigate({ thread: thread?.id ?? null, tab: null });
  const openSettings = (tab: SettingsTab) => navigate({ thread: null, tab });
  const openThreadById = (threadId: string) => {
    navigate({ thread: threadId, tab: null });
    void refreshThreads();
  };

  const onCreated = useCallback(
    (thread: Thread) => {
      setThreads((list) => [thread, ...list.filter((t) => t.id !== thread.id)]);
      if (routeRef.current === route) {
        const nextDraft = drafts.read('new');
        if (nextDraft !== null) {
          drafts.write(`thread:${thread.id}`, nextDraft);
          drafts.write('new', null);
        }
        navigate({ thread: thread.id, tab: null }, true);
      }
      void refreshMe();
    },
    [route, navigate, refreshMe, drafts],
  );

  const onTurnEnd = useCallback(() => {
    void refreshThreads();
    void refreshMe();
  }, [refreshThreads, refreshMe]);

  const startCall = () => {
    callRef.current = new Call(currentId, selectedVoiceProfile, {
      onState: (state, reason) => {
        if (state !== 'ended') {
          setCall((c) => c && { ...c, state });
          return;
        }
        callRef.current = null;
        setCall(null);
        if (reason && reason !== 'you hung up')
          setFlash(`Call ended: ${reason}`);
      },
      onMessage: (message) => {
        if (
          message.type === 'ready' &&
          message.thread !== currentId &&
          routeRef.current === route
        ) {
          navigate({ thread: message.thread, tab: null }, true);
          void refreshThreads();
        }
        setCall(
          (c) => c && { ...c, transcript: transcribe(c.transcript, message) },
        );
      },
    });
    setCall({ state: 'connecting', transcript: emptyTranscript });
  };

  useEffect(() => () => callRef.current?.hangup(), []);

  const newChat = current === null;
  const profiles = me.profiles.length ? me.profiles : [me.person.profile];
  const title = settingsTab
    ? 'Settings'
    : `${current?.source ? `${current.source} · ` : ''}${current?.title || 'New chat'}`;
  const threadProfile = newChat ? me.person.profile : current.profile;
  const profileLabel = threadProfile === 'default' ? 'Default' : threadProfile;
  const defaultModel = me.profileModels?.[newChat ? profile : threadProfile];
  const modelLabel = current?.model || defaultModel || 'Profile default';

  return (
    <div className="app">
      <Sidebar
        me={me}
        threads={threads}
        current={currentId}
        settingsOpen={settingsTab !== null}
        open={sidebar}
        onSelect={select}
        onNew={() => select(null)}
        onClose={() => setSidebar(false)}
        onSettings={() =>
          openSettings(me.person.admin ? 'connections' : 'general')
        }
      />
      <main className="main">
        <header className="topbar">
          <button
            type="button"
            className="icon-button menu"
            aria-label="Chats"
            onClick={() => setSidebar(true)}
          >
            <MenuIcon />
          </button>
          <h1 className="title" title={title}>
            {title}
          </h1>
          {me.fallback &&
            (newChat && model ? model : modelLabel).startsWith(
              'openai-codex/',
            ) &&
            (me.person.admin ? (
              <button
                type="button"
                className="badge warn badge-button"
                title="Open Codex connection and routing settings"
                onClick={() => openSettings('connections')}
              >
                ChatGPT fallback active
              </button>
            ) : (
              <span
                className="badge warn"
                title="Requests for the main ChatGPT model use its fallback. Other model choices are unaffected."
              >
                ChatGPT fallback active
              </span>
            ))}
        </header>
        {flash && (
          <div className="flash" role="alert">
            <span>{flash}</span>
            <button
              type="button"
              className="flash-close"
              aria-label="Dismiss"
              onClick={() => setFlash(null)}
            >
              ×
            </button>
          </div>
        )}
        {settingsTab ? (
          <Settings
            me={me}
            tab={settingsTab}
            onTab={openSettings}
            drafts={drafts}
            appearance={appearance}
            onAppearance={onAppearance}
            onRefreshMe={refreshMe}
            onOpenThread={openThreadById}
            onClose={() => {
              const depth = settingsDepth();
              if (depth) history.go(-depth);
              else navigate({ thread: null, tab: null }, true);
            }}
          />
        ) : (
          <Chat
            key={currentId ?? 'new'}
            personName={me.person.name}
            drafts={drafts}
            thread={current}
            profile={
              newChat && profile !== me.person.profile ? profile : undefined
            }
            model={newChat && model ? model : undefined}
            onCreated={onCreated}
            onTurnEnd={onTurnEnd}
            onError={setFlash}
            controls={
              !call && (
                <div className="composer-controls">
                  {newChat && profiles.length > 1 ? (
                    <select
                      className="ghost-select"
                      aria-label="Profile"
                      value={profile}
                      onChange={(event) => setProfile(event.target.value)}
                    >
                      {profiles.map((p) => (
                        <option key={p} value={p}>
                          {p === 'default' ? 'Default' : p}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className="ghost-text" title={profileLabel}>
                      {profileLabel}
                    </span>
                  )}
                  <span className="ghost-dot" aria-hidden="true" />
                  {newChat && (me.models?.length ?? 0) > 0 ? (
                    <select
                      className="ghost-select"
                      aria-label="Chat model"
                      title="Applies when you send the first message"
                      value={model}
                      onChange={(event) => setModel(event.target.value)}
                    >
                      <option value="">{modelLabel}</option>
                      {me.models?.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span
                      className="ghost-text"
                      title={
                        newChat
                          ? modelLabel
                          : `${modelLabel} · Set when this chat starts`
                      }
                    >
                      {modelLabel}
                    </span>
                  )}
                  {me.person.voice &&
                    !current?.source &&
                    !!me.voiceProfiles?.length && (
                      <>
                        <span className="ghost-dot" aria-hidden="true" />
                        <select
                          className="ghost-select"
                          aria-label="Voice profile"
                          value={selectedVoiceProfile}
                          onChange={(event) =>
                            setVoiceProfile(event.target.value)
                          }
                        >
                          <option value="">Default voice</option>
                          {me.voiceProfiles.map(({ id, label }) => (
                            <option key={id} value={id}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </>
                    )}
                  {me.person.voice && !current?.source && (
                    <button
                      type="button"
                      className="ghost-button"
                      aria-label="Call mate"
                      title="Call mate (uses a separate voice model)"
                      onClick={startCall}
                    >
                      <PhoneIcon />
                      Call
                    </button>
                  )}
                </div>
              )
            }
          />
        )}
        {call && (
          <CallPanel
            state={call.state}
            transcript={call.transcript}
            onHangup={() => callRef.current?.hangup()}
          />
        )}
      </main>
    </div>
  );
}

const MenuIcon = () => (
  <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
    <path
      d="M4 7h16M4 12h16M4 17h16"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
    />
  </svg>
);

const PhoneIcon = () => (
  <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
    <path
      d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1z"
      fill="currentColor"
    />
  </svg>
);
