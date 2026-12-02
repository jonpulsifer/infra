import {
  AttachmentPrimitive,
  MessagePrimitive,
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

function ToolCard({ tool }: { tool: ToolCall }) {
  const state = tool.state;
  return (
    <div className="tool" data-state={state}>
      <span className="tool-dot" aria-hidden="true" />
      <span className="tool-title">{tool.title}</span>
      <span className="tool-state">{TOOL_STATE[state]}</span>
    </div>
  );
}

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

function Tools() {
  const tools = useAuiState((s) => custom(s.message.metadata).tools);
  if (!tools?.length) return null;
  const running = tools.filter((tool) => tool.state === 'in_progress').length;
  const failed = tools.filter((tool) => tool.state === 'error').length;
  return (
    <details className="tools-summary">
      <summary>
        {tools.length} tool {tools.length === 1 ? 'call' : 'calls'}
        {running > 0 ? ` · ${running} running` : ''}
        {failed > 0 ? ` · ${failed} failed` : ''}
      </summary>
      <div className="tools-list">
        {tools.map((tool) => (
          <ToolCard key={tool.id} tool={tool} />
        ))}
      </div>
    </details>
  );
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
      <Tools />
      <MessagePrimitive.Parts components={{ Text: Markdown }} />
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
