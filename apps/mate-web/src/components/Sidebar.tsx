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
  const capped = me.dailyTurns !== undefined && me.turnsToday !== undefined;
  return (
    <>
      <aside className="sidebar" data-open={open}>
        <div className="sidebar-head">
          <span className="brand">mate</span>
          <button type="button" className="new-chat" onClick={onNew}>
            New chat
          </button>
        </div>
        <nav className="thread-list" aria-label="Chats">
          {threads.length === 0 && <p className="muted pad">No chats yet.</p>}
          {threads.map((thread) => (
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
        <footer className="sidebar-foot">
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
