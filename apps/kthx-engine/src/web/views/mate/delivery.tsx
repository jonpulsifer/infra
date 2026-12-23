import { useEffect, useRef, useState } from 'react';
import { Button } from '../../ui/button.tsx';
import { Input } from '../../ui/input.tsx';
import { ApiError, api } from './lib/api.ts';
import type { Me, Thread } from './lib/types.ts';

const states = {
  'checks-pending': 'Checks pending',
  'merge-pending': 'Awaiting merge',
  'verification-pending': 'Verification pending',
  'rolled-back': 'Rolled back',
  verified: 'Delivery verified',
};
type Follow = {
  reason: string;
  responsible: string;
  nextAt: string | null;
};
export type OutstandingDeliveries = {
  items: (Follow & { repository: string; issue: number })[];
  after?: number;
};
function FollowStatus({ follow }: { follow: Follow }) {
  return (
    <div className="space-y-0.5 pb-2">
      <div>
        {follow.reason} · {follow.responsible}
      </div>
      {follow.nextAt && (
        <div className="text-muted-foreground">
          Next check:{' '}
          <time dateTime={follow.nextAt}>
            {follow.nextAt.slice(0, 16).replace('T', ' ')} UTC
          </time>
        </div>
      )}
    </div>
  );
}
export type DeliveryView = {
  follow?: Follow | null;
  version: number;
  checkout: string;
  pull: number;
  revision: string;
  merged: string | null;
  state: keyof typeof states;
  pending: { target: string; check: string; reason: string; owner: string }[];
  history: { version: number; at: string; summary: string; kind: string }[];
  before?: number;
};

export function DeliveryInspector({ me, thread }: { me: Me; thread: Thread }) {
  if (
    !me.canManagePersonalGithub ||
    thread.source ||
    thread.automationId ||
    thread.ownerId !== me.person.id ||
    thread.profile !== me.personalProfile?.id ||
    thread.visibility !== 'private' ||
    thread.memberCount
  )
    return null;
  return <Lookup key={JSON.stringify([thread.id, me.person.id])} />;
}
function Lookup() {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState<OutstandingDeliveries>();
  const [record, setRecord] = useState<DeliveryView>();
  const [message, setMessage] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  function clear() {
    active.current?.abort();
    setRecord(undefined);
    setPage(undefined);
    setMessage('');
  }
  async function outstanding(after?: number) {
    clear();
    setQuery('');
    const controller = new AbortController();
    active.current = controller;
    setMessage('Checking outstanding deliveries…');
    try {
      const result = await api.outstandingDeliveries(controller.signal, after);
      if (!controller.signal.aborted) {
        setPage(result);
        setMessage(
          result.items.length
            ? 'Outstanding follow-ups'
            : 'No outstanding follow-ups.',
        );
      }
    } catch {
      if (!controller.signal.aborted)
        setMessage('Follow-ups unavailable. Check access and retry.');
    }
  }
  async function lookup(before?: number, reference = query) {
    clear();
    const parts = /^([a-z0-9-]+\/[a-z0-9_.-]+)#([1-9]\d*)$/.exec(
      reference.trim().toLowerCase(),
    );
    if (!parts || !Number.isSafeInteger(Number(parts[2]))) {
      setMessage('Enter owner/repository followed by # and the issue number.');
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    setMessage('Looking up delivery…');
    try {
      const view = await api.delivery(
        parts[1]!,
        Number(parts[2]),
        signal,
        before,
      );
      if (signal.aborted) return;
      setRecord(view);
      setMessage('');
    } catch (error) {
      if (!signal.aborted)
        setMessage(
          error instanceof ApiError && error.status === 404
            ? 'No delivery recorded for this issue.'
            : 'Delivery unavailable. Check repository access and retry.',
        );
    }
  }
  return (
    <details
      className="border-b bg-background/50 px-3 text-xs [overflow-wrap:anywhere]"
      onToggle={(e) => {
        if (!e.currentTarget.open) {
          clear();
          setQuery('');
        }
      }}
    >
      <summary className="cursor-pointer py-3 font-semibold">Delivery</summary>
      <form
        className="flex gap-2 pb-3"
        onSubmit={(e) => {
          e.preventDefault();
          void lookup();
        }}
      >
        <Input
          aria-label="Source repository and issue"
          autoComplete="off"
          spellCheck={false}
          placeholder="owner/repo#issue"
          value={query}
          onChange={(e) => {
            clear();
            setQuery(e.target.value);
          }}
        />
        <Button type="submit" size="sm" variant="outline">
          Look up
        </Button>
      </form>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="mb-2"
        onClick={() => void outstanding()}
      >
        Outstanding work
      </Button>
      <div role="status" className="pb-2 font-medium">
        {message || (record && states[record.state])}
      </div>
      {page && (
        <div className="space-y-2 pb-3">
          <ul className="divide-y">
            {page.items.map((item) => {
              const ref = `${item.repository}#${item.issue}`;
              return (
                <li key={ref} className="pt-2">
                  <button
                    type="button"
                    className="text-left font-medium underline underline-offset-2"
                    onClick={() => {
                      setQuery(ref);
                      void lookup(undefined, ref);
                    }}
                  >
                    {ref}
                  </button>
                  <FollowStatus follow={item} />
                </li>
              );
            })}
          </ul>
          {page.after && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void outstanding(page.after)}
            >
              Next page
            </Button>
          )}
        </div>
      )}
      {record && (
        <div className="space-y-2 pb-3">
          <p>
            {record.checkout} · PR {record.pull} ·{' '}
            <code title={record.revision}>{record.revision.slice(0, 12)}</code>
            {record.merged && (
              <>
                {' '}
                →{' '}
                <code title={record.merged}>{record.merged.slice(0, 12)}</code>
              </>
            )}
          </p>
          {record.follow && <FollowStatus follow={record.follow} />}
          <ul>
            {record.pending.map(({ target, check, reason, owner }) => (
              <li key={`${target}/${check}/${reason}`}>
                {target} · {check}: {reason} · {owner}
              </li>
            ))}
          </ul>
          <ol className="space-y-2 border-t pt-2">
            {record.history.map((row) => (
              <li key={row.version}>
                <div className="text-muted-foreground">
                  <time dateTime={row.at}>
                    {row.at.slice(0, 19).replace('T', ' ')} UTC
                  </time>{' '}
                  · {row.kind}
                </div>
                {row.summary}
              </li>
            ))}
          </ol>
          {record.before && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void lookup(record.before)}
            >
              Older events
            </Button>
          )}
        </div>
      )}
    </details>
  );
}
