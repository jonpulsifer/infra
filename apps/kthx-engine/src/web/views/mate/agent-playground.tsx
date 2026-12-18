import { useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../ui/button.tsx';
import { api } from './lib/api.ts';
import type {
  AgentCatalogue,
  AgentDefinition,
  AgentPlaygroundMessage,
  AgentPlaygroundResult,
} from './lib/types.ts';

type Props = {
  id: string;
  draft: AgentDefinition;
  limits: NonNullable<AgentCatalogue['playground']>;
};

const inputClass =
  'w-full min-w-0 rounded-lg border border-input bg-background px-2.5 py-1.5 text-sm';

export function AgentPlayground({ id, draft, limits }: Props) {
  const [selected, setSelected] = useState('');
  const model = limits.models.includes(selected)
    ? selected
    : (limits.models[0] ?? '');
  return (
    <section aria-label="Agent Playground" className="mb-4 space-y-3">
      <p className="text-sm text-muted-foreground">
        Send makes a paid request to the selected model provider. It receives
        this conversation and only the draft persona, agent prompt and
        communication style with mandatory protections. No tools, memory,
        repository access or live thread. This chat is not saved. Do not enter
        secrets in the draft or chat.
      </p>
      <label className="grid gap-1 text-sm">
        Playground model
        <select
          className={inputClass}
          value={model}
          onChange={(event) => setSelected(event.target.value)}
        >
          {!model && <option value="">No models available</option>}
          {limits.models.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </label>
      <PlaygroundChat
        key={JSON.stringify([id, draft, model])}
        id={id}
        draft={draft}
        limits={limits}
        model={model}
      />
    </section>
  );
}

function PlaygroundChat({
  id,
  draft,
  limits,
  model,
}: Props & { model: string }) {
  const [messages, setMessages] = useState<AgentPlaygroundMessage[]>([]);
  const [input, setInput] = useState('');
  const [usage, setUsage] = useState<Omit<
    AgentPlaygroundResult,
    'text'
  > | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => pending.current?.abort(), []);

  const remaining = Math.max(
    0,
    limits.maxCharacters -
      messages.reduce((sum, msg) => sum + msg.text.length, 0),
  );
  const canContinue =
    messages.length + 1 <= limits.maxMessages && remaining > 0;
  const text = input.trim();
  const canSend =
    /^[a-z][a-z0-9-]{0,30}$/.test(id) &&
    !!model &&
    canContinue &&
    text.length > 0 &&
    text.length <= remaining &&
    !busy;

  async function send() {
    if (!canSend || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError(false);
    const next = [...messages, { role: 'user', text } as const];
    try {
      const { text: reply, ...result } = await api.agentPlayground(
        id,
        draft,
        model,
        next,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setMessages([...next, { role: 'assistant', text: reply }]);
      setUsage(result);
      setInput('');
    } catch {
      if (!controller.signal.aborted) setError(true);
    } finally {
      if (!controller.signal.aborted) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  function clear() {
    pending.current?.abort();
    pending.current = null;
    setMessages([]);
    setInput('');
    setUsage(null);
    setBusy(false);
    setError(false);
  }

  return (
    <>
      {messages.length > 0 && (
        <ol
          aria-label="Playground conversation"
          className="max-h-96 space-y-2 overflow-auto"
        >
          {messages.map(({ role, text }, index) => (
            <li
              key={`${role}-${index}`}
              className="rounded-lg border p-2 text-sm"
            >
              <strong>{role === 'user' ? 'You' : 'Assistant'}</strong>
              <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                {text}
              </p>
            </li>
          ))}
        </ol>
      )}
      {usage && (
        <p role="status" className="text-xs text-muted-foreground">
          Last reply · {usage.model} · {usage.inputTokens} input tokens ·{' '}
          {usage.outputTokens} output tokens ·{' '}
          {usage.costUsd === null
            ? 'Cost unavailable'
            : `$${usage.costUsd} USD`}
        </p>
      )}
      <label className="grid gap-1 text-sm">
        Playground message
        <textarea
          className={inputClass}
          rows={3}
          value={input}
          maxLength={remaining}
          disabled={busy || !canContinue || !model}
          onChange={(event) => setInput(event.target.value)}
        />
      </label>
      <p className="text-xs text-muted-foreground">
        {!/^[a-z][a-z0-9-]{0,30}$/.test(id)
          ? 'Enter a valid agent ID to send.'
          : canContinue
            ? `${remaining} characters available in the conversation.`
            : 'Conversation limit reached. Clear chat to start again.'}
      </p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          No reply received. The provider may still charge for this request.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={!canSend} onClick={() => void send()}>
          {busy ? 'Sending…' : 'Send (paid)'}
        </Button>
        <Button type="button" variant="outline" onClick={clear}>
          Clear chat
        </Button>
      </div>
    </>
  );
}
