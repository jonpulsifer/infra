import type { CodeHeaderProps } from '@assistant-ui/react-markdown';
import { useState } from 'react';
import './code-header.css';

export function CodeHeader({ code, language }: CodeHeaderProps) {
  const [feedback, setFeedback] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setFeedback('Copied');
    } catch {
      setFeedback('Copy unavailable');
    }
  }

  return (
    <div className="code-header">
      <span>{language || 'Plain text'}</span>
      <button
        type="button"
        onClick={copy}
        onBlur={() => setFeedback('')}
        aria-live="polite"
      >
        {feedback || 'Copy code'}
      </button>
    </div>
  );
}
