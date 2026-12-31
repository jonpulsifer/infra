import { describe, expect, test } from 'bun:test';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { AssistantMessage } from '@earendil-works/pi-ai';
import { createModels } from '@earendil-works/pi-ai';
import {
  fauxAssistantMessage,
  fauxProvider,
} from '@earendil-works/pi-ai/providers/faux';
import type {
  ConversationView,
  EntryRecord,
  LiveState,
} from '@earendil-works/pi-durable';
import {
  createRegistry,
  defineExtension,
  Harness,
  MemoryStorage,
  section,
} from '@earendil-works/pi-durable';
import { turnEvents, withSession } from '../src/brain.ts';

function view(
  entries: readonly EntryRecord[],
  live: LiveState = {},
): ConversationView {
  return {
    conversation: { id: 1 } as ConversationView['conversation'],
    entries,
    docs: { 'pi.live': live },
  };
}

const answer = {
  role: 'assistant',
  timestamp: 42,
  content: [{ type: 'text', text: 'hello' }],
  stopReason: 'stop',
  usage: { cost: { total: 0 } },
} as unknown as AssistantMessage;

const entry = (id: number, message: unknown) =>
  ({
    id,
    conversationId: 1,
    kind: 'test',
    model: [message],
  }) as unknown as EntryRecord;

describe('conversation view changes', () => {
  test('streams a partial and does not lose the committed answer when progress is folded', () => {
    const first = view([]);
    const partial = view([], {
      generation: {
        attempt: 1,
        message: answer,
      } as unknown as LiveState['generation'],
    });
    const final = view([entry(2, answer)]);
    expect(turnEvents(first, partial).map((event) => event.type)).toEqual([
      'message_start',
    ]);
    expect(turnEvents(partial, final).map((event) => event.type)).toEqual([
      'message_end',
    ]);
    expect(turnEvents(first, final).map((event) => event.type)).toEqual([
      'message_end',
    ]);
  });

  test('ends the previous answer before showing the next partial after a folded update', () => {
    const before = view([], {
      run: { taskId: 1, inputs: [], turns: 0 } as unknown as LiveState['run'],
      generation: {
        attempt: 1,
        message: answer,
      } as unknown as LiveState['generation'],
    });
    const after = view([entry(2, answer)], {
      run: { taskId: 2, inputs: [], turns: 1 } as unknown as LiveState['run'],
      generation: {
        attempt: 1,
        message: { ...answer, content: [{ type: 'text', text: 'next' }] },
      } as unknown as LiveState['generation'],
    });
    expect(turnEvents(before, after).map((event) => event.type)).toEqual([
      'message_end',
      'message_start',
    ]);
  });

  test('takes a running tool title from a committed or partial assistant call', () => {
    const call = {
      type: 'toolCall',
      id: 'c1',
      name: 'bash',
      arguments: { command: 'sleep 300' },
    };
    const partial = view([], {
      generation: {
        attempt: 1,
        message: { ...answer, content: [call] },
      } as LiveState['generation'],
    });
    const running = view([], {
      tools: [{ callId: 'c1', name: 'bash', status: 'running' }],
    });
    expect(turnEvents(partial, running)).toMatchObject([
      { type: 'tool_execution_start', args: { command: 'sleep 300' } },
    ]);
  });

  test('draws a tool when its slot changes from pending to running', () => {
    const calling = entry(2, {
      ...answer,
      content: [
        {
          type: 'toolCall',
          id: 'c1',
          name: 'bash',
          arguments: { command: 'sleep 300' },
        },
      ],
    });
    const pending = view([calling], {
      tools: [{ callId: 'c1', name: 'bash', status: 'pending' }],
    });
    const running = view([calling], {
      tools: [{ callId: 'c1', name: 'bash', status: 'running' }],
    });
    expect(turnEvents(pending, running)).toMatchObject([
      { type: 'tool_execution_start', args: { command: 'sleep 300' } },
    ]);
  });

  test('checks folded into one update all start before any failure can count as evidence of a retry', () => {
    const ids = ['first', 'second'];
    const calls = entry(1, {
      ...answer,
      content: ids.map((id) => ({
        type: 'toolCall',
        id,
        name: 'bash',
        arguments: { command: 'bun test' },
      })),
    });
    const after = view([
      calls,
      ...ids.map((toolCallId, i) =>
        entry(i + 2, { role: 'toolResult', toolCallId, isError: i === 0 }),
      ),
    ]);
    expect(turnEvents(view([calls]), after)).toMatchObject([
      { type: 'tool_execution_start', toolCallId: 'first' },
      { type: 'tool_execution_start', toolCallId: 'second' },
      { type: 'tool_execution_end', toolCallId: 'first' },
      { type: 'tool_execution_end', toolCallId: 'second' },
    ]);
  });

  test('reports nested tool status from its slot when it has no result entry', () => {
    const finished = view([], {
      nestedTools: [
        {
          callId: 'parent/child',
          name: 'read',
          status: 'done',
          arguments: { path: 'file' },
          summary: { isError: false },
        },
      ] as unknown as LiveState['nestedTools'],
    });
    expect(turnEvents(view([]), finished)).toMatchObject([
      { type: 'tool_execution_start', toolCallId: 'parent/child' },
      { type: 'tool_execution_end', result: { isError: false } },
    ]);
  });

  test('reports a tool result even if the running slot disappears in the same commit', () => {
    const calling = entry(2, {
      ...answer,
      content: [
        {
          type: 'toolCall',
          id: 'call-1',
          name: 'read',
          arguments: { path: 'file' },
        },
      ],
    });
    const running = view([calling], {
      tools: [{ callId: 'call-1', name: 'read', status: 'running' }],
    });
    const finished = view([
      calling,
      entry(3, { role: 'toolResult', toolCallId: 'call-1', isError: false }),
    ]);
    expect(turnEvents(running, finished).map((event) => event.type)).toEqual([
      'tool_execution_end',
    ]);
  });
});
test('only announces a newly committed compression once', () => {
  const before = view([], {
    compactions: [{ taskId: 1 }] as unknown as LiveState['compactions'],
  });
  const after = view([
    { ...entry(2, { role: 'user' }), kind: 'pi.compaction' },
  ]);
  expect(turnEvents(before, after).map((e) => e.type)).toEqual([
    'compressing',
    'compressed',
  ]);
  expect(turnEvents(after, after)).toEqual([]);
});

test.each([true, false])(
  'retries an incomplete threshold summary once (retry succeeds: %s)',
  async (recovers) => {
    const ctx = BACKGROUND_CONTEXT;
    const provider = fauxProvider({
      provider: 'faux',
      models: [
        { id: 'small', contextWindow: 2000, maxTokens: 400, reasoning: true },
      ],
    });
    const models = createModels();
    models.setProvider(provider.provider);
    provider.setResponses([
      fauxAssistantMessage('First answer'),
      (context, options) => {
        expect(options?.sessionId).toStartWith('thread:compact:');
        expect(JSON.stringify(context.messages[0])).toContain(
          'quote the user’s still-applicable decisions',
        );
        expect(JSON.stringify(context.messages[0])).toContain(
          'automated wakes',
        );
        expect(JSON.stringify(context.messages)).toContain(
          'Merge and carry on',
        );
        return fauxAssistantMessage('Incomplete summary', {
          stopReason: 'length',
        });
      },
      (context, options) => {
        expect(options?.reasoning).toBeUndefined();
        expect(JSON.stringify(context.messages[0])).toContain(
          'Record corrections and revocations',
        );
        expect(JSON.stringify(context.messages)).toContain(
          'Prioritize unfinished work',
        );
        expect(JSON.stringify(context.messages)).not.toContain(
          'private preference',
        );
        return recovers
          ? fauxAssistantMessage('Checkpoint for the next turn')
          : fauxAssistantMessage('Still incomplete', { stopReason: 'length' });
      },
      (context, options) => {
        expect(options?.sessionId).toBe('thread');
        expect(JSON.stringify(context.messages)).toContain(
          'Checkpoint for the next turn',
        );
        expect(
          context.messages.some(
            (m) =>
              m.role === 'system' && m.sections?.mate === 'private preference',
          ),
        ).toBe(true);
        expect(
          JSON.stringify(context.messages.filter((m) => m.role === 'user')),
        ).not.toContain('private preference');
        expect(JSON.stringify(context.messages)).not.toContain(
          'Incomplete summary',
        );
        return fauxAssistantMessage('Continued');
      },
    ]);
    let providerId: string | null = null;
    const registry = createRegistry();
    registry.install(
      defineExtension({
        name: 'test',
        sections: [section('mate', () => 'public baseline', { tag: false })],
      }),
    );
    const harness = await Harness.open(
      new MemoryStorage(),
      {
        registry,
        models: withSession(
          models,
          'thread',
          () => 'private preference',
          () => providerId,
          (id) => {
            providerId = id;
          },
        ),
        settings: {
          compaction: {
            reserveTokens: 500,
            keepRecentTokens: 100,
            backgroundTokens: 0,
          },
        },
      },
      ctx,
    );
    try {
      const root = await harness.root(ctx, {
        agent: {
          model: { provider: 'faux', modelId: 'small' },
          thinkingLevel: 'high',
        },
      });
      const first = await root.submit(
        { type: 'input', content: 'Merge and carry on' },
        ctx,
      );
      expect((await first.wait(ctx)).status).toBe('done');
      const second = await root.submit(
        { type: 'input', content: 'Continue: '.repeat(700) },
        ctx,
      );
      const settled = await second.wait(ctx);
      expect(settled.status).toBe(recovers ? 'done' : 'unanswered');
      if (settled.status === 'unanswered')
        expect(settled.detail).toContain('summary is incomplete');
      expect(provider.state.callCount).toBe(recovers ? 4 : 3);
      const page = await root.entries({}, 20, undefined, ctx);
      expect(JSON.stringify(page.items)).not.toContain('private preference');
      expect(
        page.items.filter((entry) => entry.kind === 'pi.compaction'),
      ).toHaveLength(recovers ? 1 : 0);
      if (recovers) expect(JSON.stringify(page.items)).toContain('Continued');
    } finally {
      await harness.close(ctx);
    }
  },
);
