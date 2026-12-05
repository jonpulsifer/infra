import type { CallState } from '../voice/call.ts';
import type { Transcript } from '../voice/talk.ts';

type Props = {
  state: CallState;
  transcript: Transcript;
  onHangup: () => void;
};

export function CallPanel({ state, transcript, onHangup }: Props) {
  return (
    <section className="call" aria-label="Voice call">
      <div className="call-status">
        <span className="call-dot" data-state={state} aria-hidden="true" />
        {state === 'connecting' ? 'Connecting…' : 'On a call with mate'}
      </div>
      <div className="call-lines" aria-live="polite">
        {transcript.heard && (
          <p className="heard" data-final={transcript.heardFinal}>
            <span className="who">You</span> {transcript.heard}
          </p>
        )}
        {transcript.tool && (
          <p className="call-tool">{`Using ${transcript.tool}…`}</p>
        )}
        {transcript.saying && (
          <p className="saying">
            <span className="who">mate</span> {transcript.saying}
          </p>
        )}
      </div>
      <button type="button" className="hangup" onClick={onHangup}>
        Hang up
      </button>
    </section>
  );
}
