import {
  AudioLines,
  ChevronDown,
  Lock,
  Radio,
  RefreshCw,
  Upload,
} from 'lucide-react';
import { memo, useEffect, useRef, useState } from 'react';
import { Button } from '../../ui/button.tsx';
import { AudioPlayer } from './audio-player.tsx';
import { ApiError, api } from './lib/api.ts';
import type { AudioListing, RadioProposal } from './lib/audio.ts';

function RadioReview({
  proposal,
  disabled,
  approve,
}: {
  proposal: RadioProposal;
  disabled: boolean;
  approve: () => void;
}) {
  const { action, program, expected } = proposal;
  const verb = action === 'publish' ? 'Publish' : 'Roll back';
  const links = Object.entries(program.links).map(
    ([track, dj]) => `${track} → ${dj}`,
  );
  return (
    <details className="rounded-lg border border-primary/30 bg-primary/5 p-2">
      <summary className="cursor-pointer font-medium text-primary">
        <Radio className="mx-1 inline size-4" />
        Review radio {action} · {program.assets.length} assets
      </summary>
      <div className="mt-2 space-y-2 [overflow-wrap:anywhere]">
        <p>
          Changes live radio from revision <strong>{expected}</strong>. Saving a
          take privately does not publish it.
        </p>
        <ul className="space-y-1">
          {program.assets.map((asset) => (
            <li key={asset.id}>
              {asset.title}{' '}
              <span className="font-mono text-muted-foreground">
                {asset.kind} · {asset.id}
              </span>
            </li>
          ))}
        </ul>
        {program.stations.map((station, i) => (
          <p key={i}>
            <strong>Station {i + 1}:</strong> {station.join(' → ') || 'Empty'}
          </p>
        ))}
        <p>
          <strong>Ads:</strong> {program.ads.join(', ') || 'None'} ·{' '}
          {program.songsPerBreak} songs per break
        </p>
        <p>
          <strong>DJ links:</strong> {links.join(', ') || 'None'}
        </p>
        <p>
          <strong>Day only:</strong> {program.dayOnly.join(', ') || 'None'}
        </p>
        <Button
          type="button"
          size="sm"
          disabled={disabled}
          onClick={() => {
            if (
              window.confirm(
                `${verb} live radio from revision ${expected} using the programming you reviewed?`,
              )
            )
              approve();
          }}
        >
          {verb} live radio…
        </Button>
      </div>
    </details>
  );
}

export const AudioPanel = memo(function AudioPanel({
  thread,
  turn,
}: {
  thread: string;
  turn?: string;
}) {
  const [listing, setListing] = useState<AudioListing>();
  const pendingUpload = useRef<string | null>(null);
  const [uploaded, setUploaded] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [applied, setApplied] = useState('');
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const proposal = listing?.proposal;
  const count = listing?.takes.length ?? 0;
  const busy = loading || saving;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    void api
      .audio(thread, AbortSignal.any([signal, AbortSignal.timeout(15000)]))
      .then(
        (next) => {
          if (signal.aborted) return;
          const ids = new Set(listing?.takes.map((t) => t.id));
          const added = next.takes.filter((t) => !ids.has(t.id));
          const name = pendingUpload.current;
          pendingUpload.current = null;
          const match =
            added.length === 1 ? added[0] : added.find((t) => t.name === name);
          setUploaded(name ? match?.id : undefined);
          if (
            added.length ||
            name ||
            (next.proposal && next.proposal.id !== listing?.proposal?.id)
          )
            setExpanded(true);
          setListing(next);
          setLoadError('');
        },
        (reason) => {
          if (signal.aborted) return;
          if (
            reason instanceof ApiError &&
            [401, 403, 404].includes(reason.status)
          ) {
            setListing(undefined);
          }
          setLoadError(`Could not refresh audio: ${reason.message}`);
        },
      )
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [thread, turn, refresh]);

  async function change(action: () => Promise<unknown>) {
    setSaving(true);
    setApplied('');
    setError('');
    try {
      await action();
      setLoading(true);
      setRefresh((n) => n + 1);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      aria-label="Private audio"
      aria-busy={busy}
      className="mb-1 rounded-xl border border-border bg-secondary/30 px-2 py-1 text-xs"
    >
      <div className="flex items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="min-w-0 gap-1.5 px-1"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <AudioLines className="text-primary" /> Audio{' '}
          {count > 0 && (
            <span className="font-mono text-muted-foreground">{count}</span>
          )}
          <ChevronDown className={expanded ? 'rotate-180' : ''} />
        </Button>
        {!proposal && !expanded && !!listing?.library.length && (
          <span className="truncate text-muted-foreground">
            {listing.library.length} saved
          </span>
        )}
        {proposal && !expanded && (
          <span className="truncate text-primary">Radio review</span>
        )}
        <input
          ref={input}
          type="file"
          hidden
          accept=".mp3,audio/mpeg"
          aria-label="Choose MP3"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file)
              void change(async () => {
                await api.uploadAudio(thread, file);
                pendingUpload.current = file.name;
              });
          }}
        />
        <Button
          type="button"
          size="xs"
          variant="ghost"
          className="ml-auto"
          disabled={busy}
          title="Private MP3 · up to 4 MiB"
          onClick={() => input.current?.click()}
        >
          <Upload />
          Upload MP3
        </Button>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          disabled={busy}
          aria-label="Refresh audio"
          onClick={() => {
            setRefresh((n) => n + 1);
            setError('');
          }}
        >
          <RefreshCw className={busy ? 'motion-safe:animate-spin' : ''} />
        </Button>
      </div>
      {applied && !proposal && (
        <p role="status" className="p-1 text-primary">
          {applied}
        </p>
      )}
      {(loadError || error) && (
        <p role="alert" className="p-1 text-destructive">
          {loadError || error}
        </p>
      )}
      {expanded && listing && (
        <div className="max-h-[min(36dvh,20rem)] space-y-2 overflow-y-auto overscroll-contain px-1 py-2">
          <AudioPlayer
            thread={thread}
            listing={listing}
            uploaded={uploaded}
            disabled={busy || !!loadError}
            change={change}
          />
          {!count && !listing.library.length && (
            <p>Upload an MP3 (up to 4 MiB) to preview it here.</p>
          )}
          <p className="flex items-center gap-1 text-muted-foreground">
            <Lock className="size-3" />
            Private library · {listing.library.length} saved
          </p>
          {proposal && (
            <RadioReview
              key={proposal.id}
              proposal={proposal}
              disabled={busy || !!loadError}
              approve={() =>
                void change(async () => {
                  await api.approveAudio(thread, proposal.id);
                  setApplied(
                    proposal.action === 'publish'
                      ? 'Radio programming published.'
                      : 'Radio programming rolled back.',
                  );
                })
              }
            />
          )}
        </div>
      )}
    </section>
  );
});
