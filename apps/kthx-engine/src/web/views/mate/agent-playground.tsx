import { useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../ui/button.tsx';
import { AgentProposal } from './agent-proposal.tsx';
import { ReplaySource, type ReplayTurn } from './agent-replay.tsx';
import { api } from './lib/api.ts';
import type {
  AgentCatalogue,
  AgentDefinition,
  AgentPlaygroundMessage,
  AgentPlaygroundResult,
} from './lib/types.ts';

type Props = {
  onApply?: ((prompt: string) => void) | undefined;
  id: string;
  draft: AgentDefinition;
  limits: NonNullable<AgentCatalogue['playground']>;
};

const inputClass =
  'w-full min-w-0 rounded-lg border border-input bg-background px-2.5 py-1.5 text-sm';

export function AgentPlayground({ id, draft, limits, onApply }: Props) {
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
        onApply={onApply}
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
  turn,
  onApply,
}: Props & { model: string; turn?: ReplayTurn }) {
  const [messages, setMessages] = useState<AgentPlaygroundMessage[]>(
    turn?.history ?? [],
  );
  const [input, setInput] = useState(turn?.question ?? '');
  const [replay, setReplay] = useState<ReplayTurn | null | false>(false);
  const [target, setTarget] = useState<number | null>(null);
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

  const selectedReply = target === null ? undefined : messages[target];
  if (onApply && target !== null && selectedReply?.role === 'assistant')
    return (
      <AgentProposal
        id={id}
        draft={draft}
        model={model}
        history={messages.slice(0, target)}
        original={selectedReply.text}
        maxCharacters={limits.maxCharacters}
        onApply={onApply}
        onDiscard={() => setTarget(null)}
      />
    );
  if (replay !== false)
    return (
      <>
        <Button
          type="button"
          variant="outline"
          onClick={() => setReplay(false)}
        >
          Exit replay
        </Button>
        <div hidden={!!replay}>
          <ReplaySource messages={messages} limits={limits} stage={setReplay} />
        </div>
        {replay && (
          <>
            <Button
              type="button"
              variant="outline"
              onClick={() => setReplay(null)}
            >
              Change turn
            </Button>
            <p className="text-sm">
              Replay · Check the history and edit the question before sending.
              This branch leaves the original chat unchanged.
            </p>
            <PlaygroundChat
              onApply={onApply}
              id={id}
              model={model}
              draft={draft}
              limits={limits}
              turn={replay}
            />
          </>
        )}
      </>
    );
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
              {role === 'assistant' && onApply && (
                <Button
                  variant="outline"
                  type="button"
                  disabled={busy}
                  onClick={() => setTarget(index)}
                >
                  Improve this reply
                </Button>
              )}
            </li>
          ))}
        </ol>
      )}
      {turn?.original && (
        <details className="text-sm">
          <summary>Original answer · not sent</summary>
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
            {turn.original}
          </p>
        </details>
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
          autoComplete="off"
          spellCheck={false}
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
            : turn
              ? 'Conversation limit reached. Change turn to start again.'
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
        {!turn && (
          <>
            <Button type="button" variant="outline" onClick={clear}>
              Clear chat
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => setReplay(null)}
            >
              Replay conversation
            </Button>
          </>
        )}
      </div>
    </>
  );
}
