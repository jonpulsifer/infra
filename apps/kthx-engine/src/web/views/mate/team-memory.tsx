import { RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '../../ui/button.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import { ApiError, api } from './lib/api.ts';
import type { TeamMemory } from './lib/types.ts';

function MemoryDiff({
  current,
  proposed,
}: {
  current: string;
  proposed: string;
}) {
  const before = current.split(/(?<=\n)/);
  const after = proposed.split(/(?<=\n)/);
  const limit = Math.min(before.length, after.length);
  let start = 0;
  let end = 0;
  while (start < limit && before[start] === after[start]) start++;
  while (end < limit - start && before.at(-1 - end) === after.at(-1 - end))
    end++;
  const prefix = before.slice(0, start).join('');
  const suffix = before.slice(before.length - end).join('');
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <div className="min-w-0 rounded-lg bg-muted p-3">
        <h5 className="mb-1 text-xs font-medium text-muted-foreground">
          Current memory
        </h5>
        {current ? (
          <p className="whitespace-pre-wrap">
            {prefix}
            <del className="bg-red-500/15">
              {before.slice(start, before.length - end).join('')}
            </del>
            {suffix}
          </p>
        ) : (
          <p>No memory yet.</p>
        )}
      </div>
      <div className="min-w-0 rounded-lg bg-muted p-3">
        <h5 className="mb-1 text-xs font-medium text-muted-foreground">
          Proposed memory
        </h5>
        {proposed ? (
          <p className="whitespace-pre-wrap">
            {prefix}
            <ins className="bg-status-live/15">
              {after.slice(start, after.length - end).join('')}
            </ins>
            {suffix}
          </p>
        ) : (
          <p>Remove all Team memory.</p>
        )}
      </div>
    </div>
  );
}

export function TeamMemoryReview({ teamId }: { teamId: string }) {
  const [memory, setMemory] = useState<TeamMemory>();
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  useEffect(() => {
    let active = true;
    setError('');
    setStatus('');
    setMemory(undefined);
    void api.teamMemory(teamId).then(
      (next) => {
        if (active) setMemory(next);
      },
      (cause: Error) => {
        if (active) setError(cause.message);
      },
    );
    return () => {
      active = false;
    };
  }, [teamId, refresh]);

  async function decide(id: string, decision: 'approve' | 'reject') {
    if (busy || !memory || error) return;
    setStatus('');
    setBusy(true);
    try {
      setMemory(
        await api.reviewTeamMemory(teamId, id, decision, memory.revision),
      );
      setStatus(
        decision === 'approve'
          ? 'Proposal approved. Team memory updated.'
          : 'Proposal rejected.',
      );
    } catch (cause) {
      if (
        cause instanceof ApiError &&
        (cause.status === 401 || cause.status === 403)
      )
        setMemory(undefined);
      setError(
        cause instanceof ApiError && cause.status === 409
          ? 'Memory changed. Refresh and review the latest proposal before deciding.'
          : cause instanceof Error
            ? cause.message
            : String(cause),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Team memory" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">
          Team memory {memory && `· Revision ${memory.revision}`}
        </h3>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || (!memory && !error)}
          onClick={() => setRefresh(refresh + 1)}
        >
          <RefreshCw aria-hidden="true" />
          Refresh memory
        </Button>
      </div>
      <p className="text-muted-foreground">
        Only this Team’s coordinator receives the full note. It stays separate
        from personal and agent memory. Changes require human approval.
      </p>
      <p role="status">
        {busy
          ? 'Recording decision…'
          : !memory && !error
            ? 'Loading memory…'
            : status}
      </p>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {memory && (
        <>
          {memory.proposals.length === 0 ? (
            <>
              <p className="whitespace-pre-wrap rounded-lg bg-muted p-3">
                {memory.text || 'No memory yet.'}
              </p>
              <p className="text-muted-foreground">
                No proposals awaiting review.
              </p>
            </>
          ) : (
            memory.proposals.map((proposal) => (
              <article
                key={proposal.id}
                className="space-y-3 rounded-xl border p-3"
              >
                <h4 className="font-medium">
                  Proposal by {proposal.actor} · Revision {proposal.revision} ·{' '}
                  <Timestamp
                    localTitle
                    at={new Date(proposal.at).toISOString()}
                  />
                </h4>
                <MemoryDiff current={memory.text} proposed={proposal.text} />
                <div className="flex flex-wrap gap-2">
                  <Button
                    aria-label={`Approve memory proposal by ${proposal.actor} for ${teamId}`}
                    disabled={busy || !!error}
                    onClick={() => void decide(proposal.id, 'approve')}
                  >
                    Approve
                  </Button>
                  <Button
                    aria-label={`Reject memory proposal by ${proposal.actor} for ${teamId}`}
                    variant="outline"
                    disabled={busy || !!error}
                    onClick={() => void decide(proposal.id, 'reject')}
                  >
                    Reject
                  </Button>
                </div>
              </article>
            ))
          )}
          <details>
            <summary className="cursor-pointer rounded py-2 font-medium">
              Memory history ({memory.history.length})
            </summary>
            <ol className="divide-y">
              {memory.history.map((entry) => (
                <li key={entry.revision} className="space-y-1 py-3">
                  <p className="text-xs text-muted-foreground">
                    Revision {entry.revision} · {entry.actor} ·{' '}
                    <Timestamp
                      localTitle
                      at={new Date(entry.at).toISOString()}
                    />
                  </p>
                  <p className="whitespace-pre-wrap">
                    {entry.text || 'Empty note'}
                  </p>
                </li>
              ))}
            </ol>
          </details>
        </>
      )}
    </section>
  );
}
