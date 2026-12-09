import { PhoneOff } from 'lucide-react';
import { Dot } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import type { CallState } from './voice/call.ts';
import type { Transcript } from './voice/talk.ts';

export function CallPanel({
  state,
  transcript,
  onHangup,
}: {
  readonly state: CallState;
  readonly transcript: Transcript;
  readonly onHangup: () => void;
}) {
  return (
    <section
      aria-label="Voice call"
      className="flex flex-wrap items-center justify-between gap-3 rounded-sm border border-accent-line bg-accent-soft px-4 py-2.5"
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-center gap-2 font-mono text-caption font-semibold uppercase tracking-eyebrow text-foreground">
          <Dot
            pulse
            className={
              state === 'connecting' ? 'text-warning' : 'text-status-live'
            }
          />
          <span>
            {state === 'connecting' ? 'Connecting…' : 'On a call with mate'}
          </span>
          {(transcript.peers?.length ?? 0) > 0 && (
            <span className="font-mono text-[11px] font-normal text-muted-foreground">
              ·{' '}
              {transcript.peers?.map((p) => `${p.name} (${p.mode})`).join(', ')}
            </span>
          )}
        </div>
        <div className="space-y-0.5 text-xs text-subtle" aria-live="polite">
          {transcript.heard && (
            <p className={transcript.heardFinal ? 'text-foreground' : ''}>
              <span className="mr-1.5 font-mono text-caption uppercase text-muted-foreground">
                {transcript.speakerName ?? 'You'}
              </span>
              {transcript.heard}
            </p>
          )}
          {transcript.tool && (
            <p className="font-mono text-caption text-warning">
              Using {transcript.tool}…
            </p>
          )}
          {transcript.saying && (
            <p className="text-foreground">
              <span className="mr-1.5 font-mono text-caption uppercase text-primary">
                Mate
              </span>
              {transcript.saying}
            </p>
          )}
        </div>
      </div>

      <Button type="button" size="sm" variant="destructive" onClick={onHangup}>
        <PhoneOff aria-hidden="true" className="size-3.5" />
        Hang up
      </Button>
    </section>
  );
}
