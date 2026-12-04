import { useState } from 'react';
import { partitionThreads } from '../lib/admin.ts';
import { ago } from '../lib/time.ts';
import type { Me, Thread } from '../lib/types.ts';

type Props = {
  me: Me;
  threads: Thread[];
  current: string | null;
  settingsOpen: boolean;
  open: boolean;
  onSelect: (thread: Thread) => void;
  onNew: () => void;
  onClose: () => void;
  onSettings: () => void;
};

export function Sidebar({
  me,
  threads,
  current,
  settingsOpen,
  open,
  onSelect,
  onNew,
  onClose,
  onSettings,
}: Props) {
  const [query, setQuery] = useState('');
  const matches = threads.filter((thread) =>
    [thread.title || 'Untitled', thread.profile, thread.source]
      .join(' ')
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const { automation, conversations } = partitionThreads(matches);
  const capped = me.dailyTurns !== undefined && me.turnsToday !== undefined;

  const renderThread = (thread: Thread) => (
    <button
      type="button"
      key={thread.id}
      className="thread-item"
      aria-current={!settingsOpen && thread.id === current ? 'page' : undefined}
      onClick={() => onSelect(thread)}
    >
      <span className="thread-title">
        {thread.source ? `${thread.source} · ` : ''}
        {thread.title || 'Untitled'}
      </span>
      <span className="thread-meta">
        {thread.state === 'running' || thread.state === 'queued' ? (
          <span className="pulse" role="img" aria-label="working" />
        ) : null}
        {thread.profile} · {ago(thread.updatedAt)}
      </span>
    </button>
  );

  return (
    <>
      <aside className="sidebar" data-open={open}>
        <div className="sidebar-head">
          <span className="brand">
            <span aria-hidden="true" className="mate-mark" />
            mate
          </span>
          <button type="button" className="new-chat" onClick={onNew}>
            <span aria-hidden="true">+</span> New chat
          </button>
        </div>
        <input
          className="chat-search"
          type="search"
          aria-label="Search chats"
          placeholder="Search chats…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <nav className="thread-list" aria-label="Chats">
          {threads.length === 0 && <p className="muted pad">No chats yet.</p>}
          {threads.length > 0 && matches.length === 0 && (
            <p className="muted pad">No matching chats.</p>
          )}
          {automation.length > 0 && (
            <>
              <h2 className="list-heading">Automation</h2>
              {automation.map(renderThread)}
            </>
          )}
          {conversations.length > 0 && (
            <>
              <h2 className="list-heading">Conversations</h2>
              {conversations.map(renderThread)}
            </>
          )}
        </nav>
        <button
          type="button"
          className="settings-link"
          aria-current={settingsOpen ? 'page' : undefined}
          onClick={onSettings}
        >
          <span className="settings-link-label">
            <GearIcon />
            Settings
          </span>
          {me.person.admin && me.fallback && (
            <span
              className="settings-dot"
              role="img"
              title="ChatGPT fallback active"
              aria-label="ChatGPT fallback active"
            />
          )}
        </button>
        <footer className="sidebar-foot">
          <span className="avatar" aria-hidden="true">
            {Array.from(me.person.name)[0]}
          </span>
          <span className="person">{me.person.name}</span>
          {capped && (
            <span
              className="turns"
              title="Turns used today (UTC) of your daily allowance"
            >
              {me.turnsToday} / {me.dailyTurns} today
            </span>
          )}
        </footer>
      </aside>
      {open && (
        <button
          type="button"
          className="scrim"
          aria-label="Close chats"
          onClick={onClose}
        />
      )}
    </>
  );
}

const GearIcon = () => (
  <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
    <path
      d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm7.4-2.5a7.7 7.7 0 0 0 .1-1 7.7 7.7 0 0 0-.1-1l2.1-1.6a.5.5 0 0 0 .1-.6l-2-3.5a.5.5 0 0 0-.6-.2l-2.5 1a7.4 7.4 0 0 0-1.7-1l-.4-2.6a.5.5 0 0 0-.5-.4h-4a.5.5 0 0 0-.5.4l-.4 2.6a7.4 7.4 0 0 0-1.7 1l-2.5-1a.5.5 0 0 0-.6.2l-2 3.5a.5.5 0 0 0 .1.6L4.6 11a7.7 7.7 0 0 0-.1 1 7.7 7.7 0 0 0 .1 1l-2.1 1.6a.5.5 0 0 0-.1.6l2 3.5a.5.5 0 0 0 .6.2l2.5-1a7.4 7.4 0 0 0 1.7 1l.4 2.6a.5.5 0 0 0 .5.4h4a.5.5 0 0 0 .5-.4l.4-2.6a7.4 7.4 0 0 0 1.7-1l2.5 1a.5.5 0 0 0 .6-.2l2-3.5a.5.5 0 0 0-.1-.6Z"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinejoin="round"
    />
  </svg>
);
