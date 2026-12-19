import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { EvidenceResults } from '../../src/web/components/evidence-results.tsx';
import {
  Checkpoint,
  CheckpointIcon,
  CheckpointTrigger,
} from '../../src/web/ui/ai-elements/checkpoint.tsx';
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockCopyButton,
  CodeBlockFilename,
  CodeBlockHeader,
  CodeBlockTitle,
} from '../../src/web/ui/ai-elements/code-block.tsx';
import {
  Conversation,
  ConversationContent,
  ConversationEmptyState,
  ConversationItem,
  ConversationScrollButton,
} from '../../src/web/ui/ai-elements/conversation.tsx';
import {
  Message,
  MessageAction,
  MessageActions,
  MessageContent,
  MessageResponse,
} from '../../src/web/ui/ai-elements/message.tsx';
import { OptionSelector } from '../../src/web/ui/ai-elements/model-selector.tsx';
import {
  Plan,
  PlanContent,
  PlanFooter,
  PlanHeader,
  PlanStep,
  PlanTitle,
} from '../../src/web/ui/ai-elements/plan.tsx';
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
  Terminal,
  TerminalActions,
  TerminalContent,
  TerminalCopyButton,
  TerminalHeader,
  TerminalStatus,
  TerminalTitle,
} from '../../src/web/ui/ai-elements/terminal.tsx';
import {
  Test,
  TestDuration,
  TestError,
  TestResults,
  TestResultsContent,
  TestResultsHeader,
  TestResultsProgress,
  TestResultsSummary,
  TestSuite,
  TestSuiteContent,
  TestSuiteName,
  TestSuiteStats,
} from '../../src/web/ui/ai-elements/test-results.tsx';
import {
  Tool,
  ToolContent,
  ToolHeader,
  ToolInput,
  ToolOutput,
} from '../../src/web/ui/ai-elements/tool.tsx';

describe('shadcn AI Elements', () => {
  test('Conversation anchors user turns as scroller items', () => {
    const html = renderToStaticMarkup(
      <Conversation>
        <ConversationContent>
          <ConversationItem messageId="u1" scrollAnchor>
            hi
          </ConversationItem>
          <ConversationItem messageId="a1">hello</ConversationItem>
        </ConversationContent>
        <ConversationScrollButton />
      </Conversation>,
    );
    expect(html).toContain('data-slot="conversation"');
    expect(html).toMatch(
      /data-slot="message-scroller-content"[^>]*justify-end/,
    );
    expect(html).toContain('data-scroll-anchor="true"');
    expect(html).toContain('data-scroll-anchor="false"');
    expect(html).toContain('data-slot="message-scroller-button"');
  });

  test('renders GitHub tables, tasks, strikethrough, footnotes and autolinks', () => {
    const html = renderToStaticMarkup(
      <MessageResponse>
        {
          '| Status |\n| --- |\n| ~~old~~ |\n\n- [x] https://example.test/now\n\nNote[^1]\n\n[^1]: Details'
        }
      </MessageResponse>,
    );
    expect(html).toContain('<table>');
    expect(html).toContain('<del>old</del>');
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('href="https://example.test/now"');
    expect(html).toContain('data-footnotes');
  });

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

  test('renders Tool, Reasoning, Sources, Shimmer, Suggestions, PromptInput, and EvidenceResults', () => {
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
        <EvidenceResults
          title="Build checkpoints"
          suites={[
            {
              name: 'BuildKit',
              items: [
                { name: 'Publish', status: 'done', detail: 'Artifact pushed' },
              ],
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
    expect(html).toContain('Build checkpoints');
    expect(html).toContain('Artifact pushed');
  });

  test('renders Checkpoint, OptionSelector, Plan, Terminal, and TestResults', () => {
    const html = renderToStaticMarkup(
      <div>
        <Checkpoint>
          <CheckpointIcon />
          <span>Sandbox checkpoint</span>
          <CheckpointTrigger>Restore</CheckpointTrigger>
        </Checkpoint>
        <OptionSelector
          label="Model"
          value="claude-4"
          options={[
            { value: 'claude-4', label: 'claude-4', meta: 'fast' },
            { value: 'gpt-5', label: 'gpt-5', meta: 'reasoning' },
          ]}
          onValueChange={() => undefined}
        />
        <Plan defaultOpen isStreaming>
          <PlanHeader>
            <PlanTitle>Rollout plan</PlanTitle>
          </PlanHeader>
          <PlanContent>
            <ol>
              <PlanStep index={1} title="Build container" status="done" />
              <PlanStep index={2} title="Apply manifest" status="active" />
            </ol>
          </PlanContent>
          <PlanFooter>1 of 2 finished</PlanFooter>
        </Plan>
        <Terminal output="deploy succeeded" isStreaming>
          <TerminalHeader>
            <TerminalTitle>Deploy log</TerminalTitle>
            <TerminalActions>
              <TerminalStatus label="Streaming" />
              <TerminalCopyButton />
            </TerminalActions>
          </TerminalHeader>
          <TerminalContent />
        </Terminal>
        <TestResults
          summary={{ passed: 1, failed: 1, total: 2, duration: '1.4s' }}
        >
          <TestResultsHeader>
            <span>Verification</span>
            <TestResultsSummary />
          </TestResultsHeader>
          <TestResultsProgress />
          <TestResultsContent>
            <TestSuite defaultOpen>
              <TestSuiteName
                name="Placement"
                stats={<TestSuiteStats passed={1} failed={1} total={2} />}
              />
              <TestSuiteContent>
                <Test name="healthz" status="passed">
                  <TestDuration>12ms</TestDuration>
                </Test>
                <Test name="readyz" status="failed">
                  <TestError message="HTTP 503" />
                </Test>
              </TestSuiteContent>
            </TestSuite>
          </TestResultsContent>
        </TestResults>
        <OptionSelector
          id="snippet-picker"
          name="snippet"
          label="Snippet"
          placeholder="Insert snippet…"
          fullWidth
          value=""
          options={[
            { value: 'hello', label: 'Hello handler', meta: 'GET' },
            {
              value: 'locked',
              label: 'Locked zone',
              meta: 'disabled',
              disabled: true,
            },
          ]}
          onValueChange={() => undefined}
        />
        <CodeBlock code="echo hello">
          <CodeBlockHeader>
            <CodeBlockTitle>
              <CodeBlockFilename>deploy.sh</CodeBlockFilename>
            </CodeBlockTitle>
            <CodeBlockActions>
              <CodeBlockCopyButton />
            </CodeBlockActions>
          </CodeBlockHeader>
        </CodeBlock>
      </div>,
    );

    expect(html).toContain('data-slot="checkpoint"');
    expect(html).toContain('data-slot="marker-content"');
    expect(html).toContain('Sandbox checkpoint');
    expect(html).toContain('aria-label="Model"');
    expect(html).toContain('claude-4');
    expect(html).toContain('id="snippet-picker"');
    expect(html).toContain('name="snippet"');
    expect(html).toContain('Insert snippet…');
    expect(html).toContain('deploy.sh');
    expect(html).toContain('echo hello');
    expect(html).toContain('data-slot="plan"');
    expect(html).toContain('Build container');
    expect(html).toContain('data-slot="terminal"');
    expect(html).toContain('deploy succeeded');
    expect(html).toContain('data-slot="test-results"');
    expect(html).toContain('1 passed');
    expect(html).toContain('1 failed');
    expect(html).toContain('HTTP 503');
  });
});
