import {
  AttachmentPrimitive,
  MessagePrimitive,
  type ToolCallMessagePartComponent,
  useAuiState,
} from '@assistant-ui/react';
import { MarkdownTextPrimitive } from '@assistant-ui/react-markdown';
import remarkGfm from 'remark-gfm';
import type { Custom } from '../lib/convert.ts';
import type { ToolCall } from '../lib/types.ts';

function Markdown() {
  return (
    <MarkdownTextPrimitive className="markdown" remarkPlugins={[remarkGfm]} />
  );
}

const TOOL_STATE: Record<ToolCall['state'], string> = {
  in_progress: 'running',
  complete: 'done',
  error: 'failed',
};

export const ToolCard: ToolCallMessagePartComponent<{
  state?: ToolCall['state'];
}> = ({ toolName, args }) => {
  const state = args?.state ?? 'in_progress';
  return (
    <div className="tool" data-state={state}>
      <span className="tool-dot" aria-hidden="true" />
      <span className="tool-title">{toolName}</span>
      <span className="tool-state">{TOOL_STATE[state]}</span>
    </div>
  );
};

const custom = (metadata: { custom?: Record<string, unknown> }): Custom =>
  (metadata.custom ?? {}) as Custom;

function LiveStatus() {
  const status = useAuiState((s) =>
    s.message.status?.type === 'running'
      ? custom(s.message.metadata).status
      : null,
  );
  if (!status) return null;
  return (
    <p className="live-status" aria-live="polite">
      {status}
    </p>
  );
}

function Outcome() {
  const outcome = useAuiState((s) => custom(s.message.metadata).outcome);
  if (outcome === 'stopped') {
    return <p className="outcome stopped">Stopped.</p>;
  }
  if (outcome === 'failed') {
    return <p className="outcome failed">This turn failed.</p>;
  }
  return null;
}

function Steps() {
  const steps = useAuiState((s) => custom(s.message.metadata).steps);
  if (!steps?.length) return null;
  if (steps.length === 1) {
    return <p className="steps steps-current">{steps[0]}</p>;
  }
  return (
    <details className="steps">
      <summary>
        <span className="steps-current">{steps.at(-1)}</span>
        <span className="steps-count">
          {steps.length} step{steps.length === 1 ? '' : 's'}
        </span>
      </summary>
      <ol>
        {steps.slice(0, -1).map((step, i) => (
          <li key={i}>{step}</li>
        ))}
      </ol>
    </details>
  );
}

function SentAttachment() {
  return (
    <AttachmentPrimitive.Root className="chip">
      <AttachmentPrimitive.Name />
    </AttachmentPrimitive.Root>
  );
}

export function UserMessage() {
  return (
    <MessagePrimitive.Root className="msg user">
      <div className="bubble">
        <MessagePrimitive.Attachments
          components={{ Attachment: SentAttachment }}
        />
        <MessagePrimitive.Parts />
      </div>
    </MessagePrimitive.Root>
  );
}

export function AssistantMessage() {
  return (
    <MessagePrimitive.Root className="msg assistant">
      <MessagePrimitive.Parts
        components={{ Text: Markdown, tools: { Fallback: ToolCard } }}
      />
      <LiveStatus />
      <Steps />
      <Outcome />
    </MessagePrimitive.Root>
  );
}

export function SystemMessage() {
  return (
    <MessagePrimitive.Root className="msg notice" role="note">
      <MessagePrimitive.Parts />
    </MessagePrimitive.Root>
  );
}
