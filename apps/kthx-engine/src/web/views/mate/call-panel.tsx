import { Mic, PhoneOff } from 'lucide-react';
import { OptionSelector } from '../../ui/ai-elements/model-selector.tsx';
import { Dot } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import type { CallState } from './voice/call.ts';
import type { Transcript } from './voice/talk.ts';

export function CallPanel({
  state,
  transcript,
  voices,
  voice,
  canSwitchVoice,
  onVoiceChange,
  onHangup,
}: {
  readonly state: CallState;
  readonly transcript: Transcript;
  readonly voices?: readonly { id: string; label: string }[];
  readonly voice?: string;
  readonly canSwitchVoice?: boolean;
  readonly onVoiceChange?: (voice: string) => void;
  readonly onHangup: () => void;
}) {
  return (
    <section
      aria-label="Voice call"
      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-secondary/70 px-4 py-2.5"
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-center gap-2 text-xs font-medium text-foreground">
          <Dot
            pulse
            className={
              state === 'connecting'
                ? 'text-amber-600 dark:text-amber-400'
                : 'text-status-live'
            }
          />
          <span>
            {state === 'connecting' ? 'Connecting…' : 'On a call with mate'}
          </span>
          {!canSwitchVoice && transcript.voiceLabel && (
            <span className="font-mono text-[11px] font-normal text-muted-foreground">
              · {transcript.voiceLabel}
            </span>
          )}
          {(transcript.peers?.length ?? 0) > 0 && (
            <span className="font-mono text-[11px] font-normal text-muted-foreground">
              ·{' '}
              {transcript.peers?.map((p) => `${p.name} (${p.mode})`).join(', ')}
            </span>
          )}
        </div>
        <div
          className="space-y-0.5 text-xs text-muted-foreground"
          aria-live="polite"
        >
          {transcript.heard && (
            <p className={transcript.heardFinal ? 'text-foreground' : ''}>
              <span className="mr-1.5 font-mono text-xs uppercase text-muted-foreground">
                {transcript.speakerName ?? 'You'}
              </span>
              {transcript.heard}
            </p>
          )}
          {transcript.tool && (
            <p className="font-mono text-xs text-amber-600 dark:text-amber-400">
              Using {transcript.tool}…
            </p>
          )}
          {transcript.saying && (
            <p className="text-foreground">
              <span className="mr-1.5 font-mono text-xs uppercase text-primary">
                Mate
              </span>
              {transcript.saying}
            </p>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2">
        {canSwitchVoice && (voices?.length ?? 0) > 0 && onVoiceChange && (
          <OptionSelector
            label="Voice"
            value={voice ?? ''}
            className={
              state === 'live'
                ? 'border-status-live/50 text-foreground'
                : undefined
            }
            icon={
              <Mic
                aria-hidden="true"
                className={
                  state === 'live'
                    ? 'size-3.5 text-status-live'
                    : 'size-3.5 text-muted-foreground'
                }
              />
            }
            options={voices!.map((v) => ({
              value: v.id,
              label: v.label,
              meta: v.id === voice ? 'active' : undefined,
            }))}
            onValueChange={onVoiceChange}
            align="end"
          />
        )}
        <Button
          type="button"
          size="sm"
          variant="destructive"
          onClick={onHangup}
        >
          <PhoneOff aria-hidden="true" className="size-3.5" />
          Hang up
        </Button>
      </div>
    </section>
  );
}
