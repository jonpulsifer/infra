import {
  AttachmentPrimitive,
  MessagePrimitive,
  useAuiState,
} from '@assistant-ui/react';
import { MarkdownTextPrimitive } from '@assistant-ui/react-markdown';
import remarkGfm from 'remark-gfm';
import type { Custom } from '../lib/convert.ts';
import { Activity } from './Activity.tsx';
import { CodeHeader } from './CodeHeader.tsx';
import { References } from './References.tsx';

function Markdown() {
  return (
    <MarkdownTextPrimitive
      className="markdown"
      components={{ CodeHeader }}
      remarkPlugins={[remarkGfm]}
    />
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
  return tools?.length ? <Activity tools={tools} /> : null;
}

function Steps() {
  const all = useAuiState((s) => custom(s.message.metadata).steps);
  const steps = all?.filter((step) => !step.startsWith('Model: '));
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

function Models() {
  const steps = useAuiState((s) => custom(s.message.metadata).steps);
  const models = steps?.filter((step) => step.startsWith('Model: '));
  if (!models?.length) return null;
  return (
    <p className="steps steps-current">
      {models.join(' → ').replaceAll(' → Model: ', ' → ')}
    </p>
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
        <References />
      </div>
    </MessagePrimitive.Root>
  );
}

export function AssistantMessage() {
  return (
    <MessagePrimitive.Root className="msg assistant">
      <Tools />
      <MessagePrimitive.Parts components={{ Text: Markdown }} />
      <References />
      <LiveStatus />
      <Models />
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
