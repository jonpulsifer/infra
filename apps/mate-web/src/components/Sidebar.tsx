import { useEffect, useState } from 'react';
import { ago } from '../lib/time.ts';
import type { Me, Thread } from '../lib/types.ts';

type Props = {
  me: Me;
  threads: Thread[];
  current: string | null;
  open: boolean;
  onSelect: (thread: Thread) => void;
  onNew: () => void;
  onClose: () => void;
  onInstructions: () => void;
};

export function Sidebar({
  me,
  threads,
  current,
  open,
  onSelect,
  onNew,
  onClose,
  onInstructions,
}: Props) {
  const [query, setQuery] = useState('');
  const [appearance, setAppearance] = useState(() => {
    try {
      const saved = localStorage.getItem('mate.appearance');
      if (saved === 'light' || saved === 'dark') return saved;
    } catch {}
    return 'system';
  });
  useEffect(() => {
    document.documentElement.dataset.appearance = appearance;
    try {
      localStorage.setItem('mate.appearance', appearance);
    } catch {}
  }, [appearance]);
  const matches = threads.filter((thread) =>
    [thread.title || 'Untitled', thread.profile, thread.source]
      .join(' ')
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const capped = me.dailyTurns !== undefined && me.turnsToday !== undefined;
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
        <h2 className="list-heading">Conversations</h2>
        <nav className="thread-list" aria-label="Chats">
          {threads.length === 0 && <p className="muted pad">No chats yet.</p>}
          {threads.length > 0 && matches.length === 0 && (
            <p className="muted pad">No matching chats.</p>
          )}
          {matches.map((thread) => (
            <button
              type="button"
              key={thread.id}
              className="thread-item"
              aria-current={thread.id === current ? 'page' : undefined}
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
          ))}
        </nav>
        <button
          type="button"
          className="instructions-link"
          onClick={onInstructions}
        >
          Instructions
        </button>
        <label className="appearance">
          Appearance
          <select
            value={appearance}
            onChange={(event) => setAppearance(event.target.value)}
          >
            <option value="system">System</option>
            <option value="light">Daylight</option>
            <option value="dark">Nightfall</option>
          </select>
        </label>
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
