import {
  AttachmentPrimitive,
  ComposerPrimitive,
  ThreadPrimitive,
  useAui,
  useAuiEvent,
  useAuiState,
} from '@assistant-ui/react';
import { useLayoutEffect, useRef, useState } from 'react';
import type { Drafts } from '../lib/drafts.ts';
import { classifyReference } from '../lib/references.ts';
import './reference-picker.css';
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

function ReferencePicker({ onDraft }: { onDraft: (text: string) => void }) {
  const aui = useAui();
  const dialog = useRef<HTMLDialogElement>(null);
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');

  function insert() {
    const reference = classifyReference(url.trim());
    if (!reference) {
      setError('Use an HTTPS link from kthx, ChatGPT, or Gemini.');
      return;
    }
    const composer = aui.composer();
    const draft = composer.getState().text;
    const next = draft ? `${draft}\n\n${reference.href}` : reference.href;
    composer.setText(next);
    onDraft(next);
    dialog.current?.close();
    dialog.current?.closest('.composer')?.querySelector('textarea')?.focus();
  }

  return (
    <>
      <button
        type="button"
        className="icon-button"
        aria-label="Add a reference"
        title="Add a reference"
        onClick={() => dialog.current?.showModal()}
      >
        <svg
          viewBox="0 0 24 24"
          width="20"
          height="20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="m10 13 4-4m-5 1 3-3 2-2a4 4 0 0 1 6 6l-3 3m-2 0-3 3-2 2a4 4 0 0 1-6-6l3-3" />
        </svg>
      </button>
      <dialog
        ref={dialog}
        className="reference-picker"
        aria-labelledby="reference-title"
        onClose={() => {
          setUrl('');
          setError('');
        }}
      >
        <h2 id="reference-title">Add a reference</h2>
        <label htmlFor="reference-url">
          Link to a kthx site, ChatGPT, or Gemini
        </label>
        <input
          id="reference-url"
          type="url"
          placeholder="https://"
          value={url}
          aria-describedby={error ? 'reference-error' : undefined}
          onChange={(event) => {
            setUrl(event.target.value);
            setError('');
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              insert();
            }
          }}
        />
        {error && (
          <p id="reference-error" role="alert">
            {error}
          </p>
        )}
        <div className="reference-actions">
          <button type="button" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button type="button" onClick={insert}>
            Add to message
          </button>
        </div>
      </dialog>
    </>
  );
}

export function Composer({
  onRefuse,
  drafts,
  draftKey,
}: {
  onRefuse: (reason: string) => void;
  drafts: Drafts;
  draftKey: string;
}) {
  const aui = useAui();
  const running = useAuiState((s) => s.thread.isRunning);
  const canSend = useAuiState((s) => s.composer.canSend);
  useLayoutEffect(() => {
    aui.composer().setText(drafts.read(draftKey) ?? '');
  }, [aui, drafts, draftKey]);
  const saveDraft = (text: string) => drafts.write(draftKey, text || null);
  const attached = useAuiState((s) => s.composer.attachments.length);
  useAuiEvent('composer.attachmentAddError', (event) =>
    onRefuse(
      event.reason === 'not-accepted'
        ? 'Attach text or a PNG, JPEG, or WebP image.'
        : event.message,
    ),
  );

  return (
    <ComposerPrimitive.Root
      className="composer"
      onSubmit={(event) => {
        if (!running) return;
        event.preventDefault();
        if (canSend) aui.composer().send();
      }}
    >
      <div className="chips">
        <ComposerPrimitive.Attachments
          components={{ Attachment: DraftAttachment }}
        />
      </div>
      <div className="composer-row">
        <ComposerPrimitive.Input
          className="composer-input"
          placeholder="Message mate"
          rows={1}
          addAttachmentOnPaste
          onChange={(event) => saveDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (
              !running ||
              event.key !== 'Enter' ||
              event.shiftKey ||
              event.nativeEvent.isComposing
            )
              return;
            event.preventDefault();
            if (canSend) aui.composer().send();
          }}
        />
        {attached < MAX_ATTACHMENTS && (
          <ComposerPrimitive.AddAttachment
            className="icon-button"
            aria-label="Attach files or a screenshot"
            title="Attach text files or one screenshot (up to 4 MiB)"
            multiple
          >
            <PaperclipIcon />
          </ComposerPrimitive.AddAttachment>
        )}
        <ReferencePicker onDraft={saveDraft} />
        <ThreadPrimitive.If running={false}>
          <ComposerPrimitive.Send className="send" aria-label="Send">
            <SendIcon />
          </ComposerPrimitive.Send>
        </ThreadPrimitive.If>
        <ThreadPrimitive.If running>
          <button
            type="submit"
            className="send"
            aria-label="Queue message"
            title="Send after the current turn"
            disabled={!canSend}
          >
            <SendIcon />
          </button>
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
