import {
  ArrowLeftRight,
  AudioLines,
  Bookmark,
  BookmarkCheck,
  Download,
  Trash2,
} from 'lucide-react';
import {
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Button } from '../../ui/button.tsx';
import { api } from './lib/api.ts';
import { type AudioListing, type Take, waveform } from './lib/audio.ts';
import { formatBytes } from './lib/format-bytes.ts';

type Cue = { time: number; playing: boolean; volume: number; muted: boolean };

function Preview({
  audio,
  url,
  cue,
  cache,
}: {
  audio: RefObject<HTMLAudioElement | null>;
  url: string;
  cue?: Cue;
  cache: Map<string, number[]>;
}) {
  const [error, setError] = useState('');
  const [requested, setRequested] = useState(false);
  const [bars, setBars] = useState(() => cache.get(url));
  const [unavailable, setUnavailable] = useState(false);
  const [duration, setDuration] = useState(0);
  const [time, setTime] = useState(0);

  useLayoutEffect(() => {
    const player = audio.current!;
    if (cue) {
      player.muted = cue.muted;
      player.volume = cue.volume;
    }
    if (cue?.playing) {
      void player.play().catch(() => {
        if (audio.current === player)
          setError('Press play to resume this take.');
      });
    }
    return () => player.pause();
  }, []);

  useEffect(() => {
    if (!requested || bars) return;
    const controller = new AbortController();
    const { signal } = controller;
    void waveform(url, signal).then(
      (samples) => {
        if (signal.aborted) return;
        cache.set(url, samples);
        setBars(samples);
      },
      () => {
        if (!signal.aborted) setUnavailable(true);
      },
    );
    return () => controller.abort();
  }, [requested, bars, url]);

  return (
    <>
      <div className="flex items-center gap-2">
        {/* biome-ignore lint/a11y/useMediaCaption: Private MP3 uploads have no associated caption track. */}
        <audio
          ref={audio}
          aria-label="Preview take"
          className="h-8 min-w-0 flex-1 dark:scheme-dark"
          controls
          preload={cue || requested || bars ? 'metadata' : 'none'}
          src={url}
          onLoadedMetadata={({ currentTarget }) => {
            if (cue)
              currentTarget.currentTime = Math.min(
                cue.time,
                currentTarget.duration,
              );
          }}
          onDurationChange={({ currentTarget }) =>
            setDuration(
              Number.isFinite(currentTarget.duration)
                ? currentTarget.duration
                : 0,
            )
          }
          onTimeUpdate={({ currentTarget }) =>
            setTime(currentTarget.currentTime)
          }
          onPlay={() => {
            setRequested(true);
            setError('');
          }}
          onError={() =>
            setError('Could not play this MP3. Try downloading it.')
          }
        />
        {!bars && !unavailable && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={requested}
            onClick={() => setRequested(true)}
          >
            <AudioLines />
            {requested ? 'Decoding…' : 'Waveform'}
          </Button>
        )}
      </div>
      {bars && (
        <div className="relative h-9 overflow-hidden rounded-md bg-background text-primary focus-within:ring-2 focus-within:ring-ring">
          <svg
            aria-hidden="true"
            className="size-full"
            viewBox={`0 0 ${bars.length * 3} 36`}
            preserveAspectRatio="none"
          >
            {bars.map((peak, index) => (
              <rect
                key={index}
                x={index * 3}
                width="2"
                y={17.5 - peak * 17}
                height={1 + peak * 34}
                rx="1"
                fill="currentColor"
                opacity={
                  duration && index / bars.length < time / duration ? 1 : 0.4
                }
              />
            ))}
          </svg>
          <span
            className="absolute inset-y-0 w-px bg-foreground"
            style={{ left: `${duration ? (time / duration) * 100 : 0}%` }}
          />
          <input
            type="range"
            aria-label="Seek in waveform"
            aria-valuetext={`${time.toFixed(1)} seconds`}
            min={0}
            max={duration}
            step="0.01"
            value={time}
            disabled={!duration}
            className="absolute inset-0 size-full cursor-pointer opacity-0"
            onChange={({ currentTarget }) => {
              const next = currentTarget.valueAsNumber;
              if (audio.current) audio.current.currentTime = next;
              setTime(next);
            }}
          />
        </div>
      )}
      {unavailable && (
        <p className="text-muted-foreground">
          Waveform unavailable. Use the player to seek.
        </p>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </>
  );
}

export function AudioPlayer({
  thread,
  listing,
  uploaded,
  disabled,
  change,
}: {
  thread: string;
  listing: AudioListing;
  uploaded?: string;
  disabled: boolean;
  change: (action: () => Promise<unknown>) => void;
}) {
  const { takes, library } = listing;
  const local = new Set(takes.map((t) => t.id));
  const saved = library.filter((t) => !local.has(t.id));
  const options = [...takes, ...saved];
  const [choice, setChoice] = useState<{
    id?: string;
    other?: string;
    cue?: Cue;
  }>(() => ({ id: uploaded ?? options[0]?.id }));
  const take = options.find((t) => t.id === choice.id) ?? options[0];
  const other =
    options.find((t) => t.id === choice.other && t !== take) ??
    options.find((t) => t !== take);
  const audio = useRef<HTMLAudioElement>(null);
  const cache = useRef(new Map<string, number[]>());
  useEffect(() => {
    if (take?.id !== choice.id) setChoice({ id: take?.id });
  }, [take?.id, choice.id]);
  useLayoutEffect(() => {
    if (!uploaded || uploaded === take?.id) return;
    const player = audio.current;
    if (player && !player.ended && (!player.paused || player.currentTime > 0)) {
      setChoice((previous) => ({ ...previous, other: uploaded }));
    } else {
      setChoice({ id: uploaded, other: take?.id });
    }
  }, [uploaded]);
  if (!take) return null;
  const url = api.audioUrl(thread, take.id);
  function switchTo(id: string) {
    const player = audio.current!;
    setChoice({
      id,
      other: take?.id,
      cue: {
        time: player.currentTime,
        volume: player.volume,
        muted: player.muted,
        playing: !player.paused && !player.ended,
      },
    });
  }
  const option = (item: Take, index: number) => (
    <option key={item.id} value={item.id}>
      {index + 1} · {item.name} · {formatBytes(item.bytes)}
      {item.saved ? ' · Saved' : ''}
    </option>
  );
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex items-center gap-1">
        <select
          aria-label="Audio take"
          className="h-8 min-w-0 flex-1 truncate rounded-lg border border-border bg-background px-2 font-medium"
          value={take.id}
          onChange={(event) => switchTo(event.currentTarget.value)}
        >
          {takes.length > 0 && (
            <optgroup label="This chat">{takes.map(option)}</optgroup>
          )}
          {saved.length > 0 && (
            <optgroup label="Private library">{saved.map(option)}</optgroup>
          )}
        </select>
        {other && (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            title={`Switch to ${other.name} at the same time`}
            aria-label={`A/B switch to ${other.name}`}
            onClick={() => switchTo(other.id)}
          >
            <ArrowLeftRight /> A/B
          </Button>
        )}
      </div>
      <Preview
        key={take.id}
        audio={audio}
        url={url}
        cue={choice.id === take.id ? choice.cue : undefined}
        cache={cache.current}
      />
      <div className="flex flex-wrap items-center gap-1">
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={disabled}
          title="Saving keeps a private copy. It does not publish to radio."
          onClick={() =>
            change(() => api.saveAudio(thread, take.id, !take.saved))
          }
        >
          {take.saved ? <BookmarkCheck /> : <Bookmark />}
          {take.saved ? 'Unsave' : 'Save privately'}
        </Button>
        <Button asChild size="xs" variant="ghost">
          <a href={url} download={take.name}>
            <Download />
            Download
          </a>
        </Button>
        {!take.saved && local.has(take.id) && (
          <Button
            className="ml-auto"
            size="icon-sm"
            variant="ghost"
            type="button"
            disabled={disabled}
            aria-label="Delete unsaved take"
            title="Delete unsaved take"
            onClick={() => {
              if (
                window.confirm(
                  `Permanently delete “${take.name}” from this chat?`,
                )
              )
                change(() => api.deleteAudio(thread, take.id));
            }}
          >
            <Trash2 />
          </Button>
        )}
      </div>
    </div>
  );
}
