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
export type DeliveryView = {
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
  const [record, setRecord] = useState<DeliveryView>();
  const [message, setMessage] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  function clear() {
    active.current?.abort();
    setRecord(undefined);
    setMessage('');
  }
  async function lookup(before?: number) {
    clear();
    const parts = /^([a-z0-9-]+\/[a-z0-9_.-]+)#([1-9]\d*)$/.exec(
      query.trim().toLowerCase(),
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
      <div role="status" className="pb-2 font-medium">
        {message || (record && states[record.state])}
      </div>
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
