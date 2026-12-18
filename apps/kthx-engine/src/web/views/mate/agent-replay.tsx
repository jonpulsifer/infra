import { useState } from 'react';
import { Button } from '../../ui/button.tsx';
import type {
  AgentCatalogue,
  AgentPlaygroundMessage as Message,
} from './lib/types.ts';

type Limits = NonNullable<AgentCatalogue['playground']>;
export type ReplayTurn = {
  history: Message[];
  question: string;
  original?: string | undefined;
};

export function replayTranscript(
  source: string,
  limits: Limits,
): Message[] | null {
  if (source.length > limits.maxCharacters * 6 + 4096) return null;
  try {
    const rows: unknown = JSON.parse(source);
    if (
      !Array.isArray(rows) ||
      rows.length < 1 ||
      rows.length > limits.maxMessages + 1
    )
      return null;
    const result: Message[] = [];
    for (const row of rows) {
      const role = result.length % 2 === 0 ? 'user' : 'assistant';
      if (
        !row ||
        typeof row !== 'object' ||
        Array.isArray(row) ||
        Object.keys(row).length !== 2 ||
        !Object.hasOwn(row, 'role') ||
        !Object.hasOwn(row, 'text') ||
        row.role !== role ||
        typeof row.text !== 'string' ||
        !row.text.trim()
      )
        return null;
      result.push({ role, text: row.text });
    }
    return result;
  } catch {
    return null;
  }
}

export function ReplaySource({
  messages,
  limits,
  stage,
}: {
  messages: Message[];
  limits: Limits;
  stage: (turn: ReplayTurn) => void;
}) {
  const [source, setSource] = useState(() =>
    messages.length ? JSON.stringify(messages, null, 2) : '',
  );
  const rows = replayTranscript(source, limits);
  return (
    <section className="space-y-3" aria-label="Replay source">
      <label className="grid gap-1 text-sm">
        Review and redact a transcript
        <textarea
          autoComplete="off"
          maxLength={limits.maxCharacters * 6 + 4096}
          spellCheck={false}
          className="rounded-lg border bg-background p-2 font-mono text-xs"
          rows={8}
          value={source}
          onChange={(e) => setSource(e.target.value)}
          placeholder={
            '[{"role":"user","text":"Hello"},{"role":"assistant","text":"Hi"}]'
          }
        />
      </label>
      <p className="text-sm text-muted-foreground">
        Use only text you can share. Alternate user and assistant entries with
        just role and text. Choose a question to review it and all earlier
        messages before sending. The original reply and later turns stay local.
      </p>
      {source && !rows && (
        <p role="alert">
          Use a JSON array of up to {limits.maxMessages + 1} text messages
          starting with user. Remove extra fields and empty messages.
        </p>
      )}
      {rows?.map(({ role, text }, i) => {
        if (role !== 'user') return null;
        const history = rows.slice(0, i);
        const tooLong =
          history.reduce((n, m) => n + m.text.length, text.length) >
          limits.maxCharacters;
        return (
          <div key={i} className="flex items-center gap-2 text-sm">
            <Button
              variant="outline"
              type="button"
              disabled={tooLong}
              onClick={() =>
                stage({ history, question: text, original: rows[i + 1]?.text })
              }
            >
              Review turn {i / 2 + 1}
            </Button>
            <span className="truncate">
              {tooLong ? 'Over the conversation limit' : text}
            </span>
          </div>
        );
      })}
    </section>
  );
}
