import { useAuiState } from '@assistant-ui/react';
import { useId, useMemo, useState } from 'react';
import { messageReferences, type Reference } from '../lib/references.ts';
import './references.css';

function ReferenceCard({ reference }: { reference: Reference }) {
  const [open, setOpen] = useState(false);
  const previewId = useId();
  const site = reference.provider === 'kthx';
  return (
    <article className="reference-card" data-provider={reference.provider}>
      <div className="reference-row">
        <span aria-hidden="true" className="reference-mark">
          {site ? '⌘' : reference.provider === 'Gemini' ? '✧' : '◎'}
        </span>
        <a
          href={reference.href}
          target="_blank"
          rel="noopener noreferrer"
          className="reference-link"
        >
          <strong>
            {reference.label} <span aria-hidden="true">↗</span>
          </strong>
          <small>{reference.href.slice('https://'.length)}</small>
        </a>
        {site && (
          <button
            type="button"
            aria-controls={previewId}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {open ? 'Close preview' : 'Preview'}
          </button>
        )}
      </div>
      {site && (
        <div id={previewId}>
          {open && (
            <iframe
              title={`Preview of ${reference.label}`}
              src={reference.href}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              allow="microphone 'none'; camera 'none'; geolocation 'none'"
            />
          )}
        </div>
      )}
    </article>
  );
}

export function References() {
  const content = useAuiState((s) => s.message.content);
  const refs = useMemo(
    () =>
      messageReferences(
        content
          .map((part) => (part.type === 'text' ? part.text : ''))
          .join('\n'),
      ),
    [content],
  );
  if (!refs.length) return null;
  return (
    <section className="references" aria-label="References">
      {refs.map((ref) => (
        <ReferenceCard key={ref.href} reference={ref} />
      ))}
    </section>
  );
}
