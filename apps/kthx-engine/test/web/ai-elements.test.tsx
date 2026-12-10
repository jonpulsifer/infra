import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { PipelineStrip } from '../../src/web/components/pipeline-strip.tsx';
import {
  Conversation,
  ConversationEmptyState,
} from '../../src/web/ui/ai-elements/conversation.tsx';
import {
  Message,
  MessageAction,
  MessageActions,
  MessageContent,
  MessageResponse,
} from '../../src/web/ui/ai-elements/message.tsx';
import {
  PromptInput,
  PromptInputBody,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTextarea,
} from '../../src/web/ui/ai-elements/prompt-input.tsx';
import {
  Reasoning,
  ReasoningContent,
  ReasoningTrigger,
} from '../../src/web/ui/ai-elements/reasoning.tsx';
import { Shimmer } from '../../src/web/ui/ai-elements/shimmer.tsx';
import {
  Source,
  Sources,
  SourcesContent,
  SourcesTrigger,
} from '../../src/web/ui/ai-elements/sources.tsx';
import {
  Suggestion,
  Suggestions,
} from '../../src/web/ui/ai-elements/suggestion.tsx';
import {
  Tool,
  ToolContent,
  ToolHeader,
  ToolInput,
  ToolOutput,
} from '../../src/web/ui/ai-elements/tool.tsx';

describe('shadcn AI Elements', () => {
  test('renders MessageResponse with code block header and leaves external markdown images as text', () => {
    const html = renderToStaticMarkup(
      <Message from="assistant">
        <MessageContent from="assistant">
          <MessageResponse>
            {
              'Hello\n\n![diagram](https://example.com/pic.png)\n\n```ts\nconst x = 1;\n```'
            }
          </MessageResponse>
        </MessageContent>
        <MessageActions>
          <MessageAction tooltip="Copy">Copy</MessageAction>
        </MessageActions>
      </Message>,
    );

    expect(html).toContain('data-slot="message"');
    expect(html).toContain('data-slot="code-block"');
    expect(html).toContain('Copy code');
    expect(html).toContain('diagram');
    expect(html).not.toContain('<img');
  });

  test('renders Tool, Reasoning, Sources, Shimmer, Suggestions, PromptInput, and PipelineStrip', () => {
    const html = renderToStaticMarkup(
      <Conversation>
        <ConversationEmptyState title="Empty" description="Ready" />
        <Shimmer>Streaming</Shimmer>
        <Tool defaultOpen>
          <ToolHeader title="kubectl get pods" state="output-available" />
          <ToolContent>
            <ToolInput input={{ namespace: 'default' }} />
            <ToolOutput output="all pods healthy" />
          </ToolContent>
        </Tool>
        <Reasoning defaultOpen>
          <ReasoningTrigger label="2 steps" />
          <ReasoningContent>{'1. Inspected ingress'}</ReasoningContent>
        </Reasoning>
        <Sources defaultOpen>
          <SourcesTrigger count={1} />
          <SourcesContent>
            <Source href="https://example.com/docs" title="Docs" />
          </SourcesContent>
        </Sources>
        <Suggestions>
          <Suggestion suggestion="Check health" />
        </Suggestions>
        <PromptInput>
          <PromptInputBody>
            <PromptInputTextarea aria-label="Prompt" value="" readOnly />
          </PromptInputBody>
          <PromptInputFooter>
            <PromptInputSubmit status="streaming" onStop={() => {}} />
          </PromptInputFooter>
        </PromptInput>
        <PipelineStrip
          stages={[
            { id: 'source', label: 'Source', state: 'done', detail: 'abc1234' },
            { id: 'build', label: 'Build', state: 'done', detail: 'BuildKit' },
            { id: 'verify', label: 'Verify', state: 'done', detail: 'SLSA L3' },
            {
              id: 'place',
              label: 'Place',
              state: 'active',
              detail: 'applying',
            },
          ]}
        />
      </Conversation>,
    );

    expect(html).toContain('kubectl get pods');
    expect(html).toContain('Completed');
    expect(html).toContain('all pods healthy');
    expect(html).toContain('2 steps');
    expect(html).toContain('Inspected ingress');
    expect(html).toContain('Used 1 source');
    expect(html).toContain('Check health');
    expect(html).toContain('aria-label="Stop"');
    expect(html).toContain('aria-label="Delivery pipeline"');
  });
});
