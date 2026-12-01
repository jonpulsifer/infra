import {
  AttachmentPrimitive,
  ComposerPrimitive,
  ThreadPrimitive,
  useAuiEvent,
  useAuiState,
} from '@assistant-ui/react';
import { MAX_ATTACHMENTS } from '../lib/attachments.ts';

function DraftAttachment() {
  return (
    <AttachmentPrimitive.Root className="chip">
      <AttachmentPrimitive.Name />
      <AttachmentPrimitive.Remove className="chip-remove" aria-label="Remove">
        ×
      </AttachmentPrimitive.Remove>
    </AttachmentPrimitive.Root>
  );
}

export function Composer({ onRefuse }: { onRefuse: (reason: string) => void }) {
  const attached = useAuiState((s) => s.composer.attachments.length);
  useAuiEvent('composer.attachmentAddError', (event) =>
    onRefuse(
      event.reason === 'not-accepted'
        ? 'Only text files can be attached.'
        : event.message,
    ),
  );

  return (
    <ComposerPrimitive.Root className="composer">
      <div className="chips">
        <ComposerPrimitive.Attachments
          components={{ Attachment: DraftAttachment }}
        />
      </div>
      <div className="composer-row">
        {attached < MAX_ATTACHMENTS && (
          <ComposerPrimitive.AddAttachment
            className="icon-button"
            aria-label="Attach text files"
            title="Attach text files (up to 4, 256 KiB each)"
            multiple
          >
            <PaperclipIcon />
          </ComposerPrimitive.AddAttachment>
        )}
        <ComposerPrimitive.Input
          className="composer-input"
          placeholder="Message mate"
          rows={1}
        />
        <ThreadPrimitive.If running={false}>
          <ComposerPrimitive.Send className="send" aria-label="Send">
            <SendIcon />
          </ComposerPrimitive.Send>
        </ThreadPrimitive.If>
        <ThreadPrimitive.If running>
          <ComposerPrimitive.Cancel className="send stop" aria-label="Stop">
            <StopIcon />
          </ComposerPrimitive.Cancel>
        </ThreadPrimitive.If>
      </div>
    </ComposerPrimitive.Root>
  );
}

const PaperclipIcon = () => (
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
    <path
      d="M21 11.5 12.5 20a5.5 5.5 0 0 1-7.8-7.8l8.5-8.5a3.7 3.7 0 0 1 5.2 5.2l-8.5 8.5a1.8 1.8 0 0 1-2.6-2.6l7.8-7.8"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
    />
  </svg>
);

const SendIcon = () => (
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
    <path
      d="M12 19V5m0 0-6 6m6-6 6 6"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const StopIcon = () => (
  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
    <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" />
  </svg>
);
