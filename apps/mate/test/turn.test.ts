import { beforeEach, describe, expect, test } from 'bun:test';
import type { Api, Model } from '@earendil-works/pi-ai';
import type { ToolCall } from '../src/channel.ts';
import { SANDBOX_CARD_ID } from '../src/lease.ts';
import {
  CONNECTING,
  MINT_FAILED,
  MINT_STEPS,
  SANDBOX_LOST,
  SANDBOX_READY,
  WAITING,
} from '../src/notices.ts';
import type { PromptSink, Update } from '../src/sandbox.ts';
import type { TurnEvent } from '../src/turn.ts';
import {
  CARD_DELAY_MS,
  SandboxCard,
  THINKING,
  TurnTranslator,
  toolTitle,
} from '../src/turn.ts';
import { FakeClock, RecordingInstruments } from './support.ts';

class Recorder implements PromptSink {
  readonly updates: Update[] = [];
  update(update: Update): void {
    this.updates.push(update);
  }
  get text(): string {
    return this.updates.map((u) => (u.kind === 'text' ? u.delta : '')).join('');
  }
  get statuses(): (string | null)[] {
    return this.updates.flatMap((u) => (u.kind === 'status' ? [u.line] : []));
  }
  get cards() {
    return this.updates.flatMap((u) => (u.kind === 'tool' ? [u.call] : []));
  }
}

function event(fields: Record<string, unknown>): TurnEvent {
  return fields as unknown as TurnEvent;
}

const delta = (type: 'text_delta' | 'thinking_delta', text: string) =>
  event({
    type: 'message_update',
    usage: {},
    changes: [{ type, contentIndex: 0, delta: text }],
  });

const assistant = (text: string, extra: Record<string, unknown> = {}) => ({
  role: 'assistant',
  content: [
    { type: 'thinking', thinking: 'hmm' },
    { type: 'text', text },
  ],
  usage: { cost: { total: 0 } },
  stopReason: 'stop',
  ...extra,
});

const started = (text: string) =>
  event({ type: 'message_start', message: assistant(text) });

const ended = (message: Record<string, unknown>) =>
  event({
    type: 'message_end',
    entry: { id: 1, conversationId: 1, kind: 'pi.assistant', model: [message] },
  });

const toolStart = (id: string, toolName: string, args: unknown) =>
  event({ type: 'tool_execution_start', toolCallId: id, toolName, args });

const toolEnd = (
  id: string,
  toolName: string,
  isError: boolean | null = false,
  text?: string,
  code?: string,
) =>
  event({
    type: 'tool_execution_end',
    toolCallId: id,
    toolName,
    ...(isError === null
      ? {}
      : {
          entry: {
            id: 2,
            conversationId: 1,
            kind: 'pi.tool-result',
            ...(code && {
              data: {
                diagnostics: [
                  { severity: 'error', code, message: 'harness failure' },
                ],
              },
            }),
            model: [
              {
                role: 'toolResult',
                toolCallId: id,
                toolName,
                content: [
                  ...(text ? [{ type: 'text', text }] : []),
                  ...(code
                    ? [
                        {
                          type: 'text',
                          text: '<harness>\n[error] harness failure\n</harness>',
                        },
                      ]
                    : []),
                ],
                isError,
              },
            ],
          },
        }),
  });

let clock: FakeClock;
let sink: Recorder;
let metrics: RecordingInstruments;
let turn: TurnTranslator;

beforeEach(() => {
  clock = new FakeClock();
  sink = new Recorder();
  metrics = new RecordingInstruments();
  turn = new TurnTranslator(sink, clock, metrics, 3);
});

describe('a tool call has a title a human can read', () => {
  const cases: [string, unknown, string][] = [
    ['bash', { command: 'mise run lint' }, '$ mise run lint'],
    [
      'bash',
      { command: '\n  cd /workspace\nmise run lint' },
      '$ cd /workspace',
    ],
    ['bash', undefined, '$ …'],
    [
      'read',
      { path: '/workspace/docs/apps/mate.md' },
      'read docs/apps/mate.md',
    ],
    ['read', { path: '/workspace' }, 'read .'],
    ['write', { path: '/etc/hosts', content: 'x' }, 'write /etc/hosts'],
    ['edit', { path: 'AGENTS.md', edits: [] }, 'edit AGENTS.md'],
    ['edit', undefined, 'edit'],
    ['kthx_list_apps', { name: 'x' }, 'kthx: list_apps'],
    [
      'subagent_run',
      { role: 'implementer', title: 'fix auth' },
      'subagent (implementer): fix auth',
    ],
    [
      'subagent_spawn',
      { role: 'researcher', title: 'scan logs' },
      'subagent (researcher): scan logs',
    ],
    [
      'subagent_message',
      { id: '1-scan', steer: true },
      'subagent message 1-scan',
    ],
    ['subagent_wait', { ids: ['1-scan', '2-test'] }, 'subagent wait (all)'],
    [
      'subagent_manage',
      { action: 'stop', id: '1-scan' },
      'subagent stop 1-scan',
    ],
    [
      'worktree',
      { action: 'integrate', id: '1-fix', strategy: 'merge' },
      'worktree integrate 1-fix',
    ],
    ['handoff', { goal: 'continue cleanly' }, 'handoff: continue cleanly'],
    ['report_handoff', { summary: 'Done' }, 'report handoff'],
    ['frobnicate', { a: 1 }, 'frobnicate'],
  ];
  for (const [name, args, title] of cases) {
    test(`${name} ${JSON.stringify(args) ?? ''} → ${title}`, () => {
      expect(toolTitle(name, args)).toBe(title);
    });
  }

  test('quick-site labels retain long slugs but omit non-slug arguments', () => {
    const site = 'community-radio-programming-dashboard';
    expect(toolTitle('site_read_files', { site })).toBe(
      `site: read files ${site}`,
    );
    expect(
      toolTitle('site_read_files', {
        site: 'https://example.test/?token=secret',
      }),
    ).toBe('site: read files');
    expect(toolTitle('site_read_files', { site: 'sk-exampletoken' })).toBe(
      'site: read files [redacted]',
    );
  });

  test('Unix timestamps stay visible while UUID-shaped bearer tokens are masked', () => {
    expect(
      toolTitle('bash', { command: 'echo 1797292800 1797292800000' }),
    ).toBe('$ echo 1797292800 1797292800000');
    const command = 'echo "Bearer 550e8400-e29b-41d4-a716-446655440000"';
    expect(toolTitle('bash', { command })).toBe('$ echo "[redacted]"');
  });

  test('a long command is cut to 80 characters', () => {
    const title = toolTitle('bash', { command: `echo ${'word '.repeat(40)}` });
    expect(title).toStartWith('$ echo word word');
    expect(title.endsWith('…')).toBe(true);
    expect(title.length).toBe(2 + 80);
  });

  test('a secret in the arguments never reaches the card', () => {
    const key = `sk-${'a1b2c3d4'.repeat(4)}`;
    expect(
      toolTitle('bash', { command: `curl -H "Authorization: Bearer ${key}"` }),
    ).not.toContain(key);
    expect(toolTitle('bash', { command: `export OPENAI=${key}` })).toContain(
      '[redacted]',
    );
    expect(
      toolTitle('read', { path: `/workspace/${'x'.repeat(40)}.txt` }),
    ).toBe('read [redacted].txt');
  });

  test('a secret the 80-character cut would split is still redacted', () => {
    const key = '9f86d081884c7d659a2feaa0c55ad015';
    const command = `curl -s https://api.example.com/v1/items?api_key=${key}&limit=10`;
    expect(command.indexOf(key)).toBeLessThan(80);
    expect(command.indexOf(key) + key.length).toBeGreaterThan(80);
    const title = toolTitle('bash', { command });
    expect(title).not.toContain(key.slice(0, 16));
    expect(title).toContain('api_key=[redacted]');
  });
});

describe('the translator', () => {
  test('reports bounded categories and model text counts in start order, not completion order', () => {
    const samples: unknown[] = [];
    const translator = new TurnTranslator({ update: () => {} }, clock, {
      toolEnded: (_tool, error, sample) => samples.push({ error, ...sample }),
    });
    translator.seed('a', 'bash', {
      command: 'cd private && mise run repo:context private',
    });
    translator.event(toolStart('a', 'bash', undefined));
    translator.event(toolStart('b', 'bash', { command: 'rg private' }));
    translator.event(toolStart('c', 'bash', { command: 'cat private' }));
    translator.event(toolEnd('c', 'bash', true, 'private'));
    translator.event(toolEnd('b', 'bash', false, 'abc'));
    translator.event(toolEnd('a', 'bash', false, 'abcd'));
    expect(samples).toEqual([
      {
        error: true,
        category: 'bash cat',
        candidate: 'repo:context',
        textChars: 7,
      },
      { error: false, category: 'bash rg', textChars: 3 },
      { error: false, category: 'repo:context', textChars: 4 },
    ]);
    expect(JSON.stringify(samples)).not.toContain('private');
    const { tools } = translator.activity.snapshot();
    expect(JSON.stringify(tools)).not.toContain('private');
    expect(tools[0]).toEqual({
      name: 'bash',
      calls: 1,
      errors: 1,
      category: 'bash cat',
      candidate: 'repo:context',
      textChars: 7,
    });
  });
  test('publishes parent routes before text without duplicating assistant events', () => {
    const shown: string[] = [];
    const translator = new TurnTranslator(
      {
        update(update) {
          if (update.kind === 'model') shown.push(update.model);
        },
      },
      clock,
      metrics,
      0,
      'operator',
    );
    const model = { provider: 'test', id: 'second' } as Model<Api>;
    const primary = { provider: 'test', id: 'first' } as Model<Api>;
    translator.routed({ route: 'primary', reason: null, model: primary });
    translator.routed({ route: 'fallback', reason: 'paused', model });
    expect(shown).toEqual([
      'test/first',
      'test/second · Fallback: ChatGPT is paused',
    ]);
    translator.routed(
      { route: 'primary', reason: null, model: primary },
      false,
    );
    translator.event(
      ended(assistant('', { provider: model.provider, model: model.id })),
    );
    translator.routed({ route: 'fallback', reason: 'paused', model });
    expect(translator.model).toBe('test/second');
    expect(shown).toHaveLength(2);
  });

  test('labels model changes and counts usage under the actual model', () => {
    const shown: string[] = [];
    const samples: unknown[][] = [];
    const translator = new TurnTranslator(
      {
        update: (update) => {
          if (update.kind === 'model') shown.push(update.model);
        },
      },
      clock,
      { toolEnded: () => {}, modelUsage: (...sample) => samples.push(sample) },
      0,
      'operator',
    );
    const message = assistant('', {
      provider: 'openai-codex',
      model: 'gpt-6-sol',
      usage: {
        input: 10,
        cacheRead: 2,
        cacheWrite: 3,
        output: 5,
        cost: { total: 0.25 },
      },
    });
    translator.event(event({ type: 'message_start', message }));
    translator.event(ended(message));
    translator.event(
      ended({
        ...message,
        provider: 'aperture',
        model: 'gpt-6-luna',
        usage: { ...message.usage, cost: { ...message.usage.cost, total: 0 } },
      }),
    );
    expect(shown).toEqual(['openai-codex/gpt-6-sol', 'aperture/gpt-6-luna']);
    const tokens = { input: 10, cacheRead: 2, cacheWrite: 3, output: 5 };
    expect(samples).toEqual(shown.map((model) => [model, 'operator', tokens]));
    expect(translator.activity.snapshot().models).toEqual(
      shown.map((model, index) => ({
        model,
        ...tokens,
        messages: 1,
        costUsd: index === 0 ? 0 : null,
        serving: {
          fallbackMessages: 0,
          errors: 0,
          billedUsd: null,
          estimatedUsd: null,
          unknownCosts: index,
        },
        ...(index === 0 ? { apiEquivalentUsd: 0.0000779 } : {}),
      })),
    );
    expect(translator.costUsd).toBe(0);
    expect(translator.tokens).toEqual({
      input: 20,
      cacheRead: 4,
      cacheWrite: 6,
      output: 10,
    });
  });
  test('streams text and times the first token from the turn start', async () => {
    await clock.advance(1_200);
    turn.event(delta('text_delta', 'hello '));
    await clock.advance(300);
    turn.event(delta('text_delta', 'there'));
    expect(sink.text).toBe('hello there');
    expect(turn.firstTokenMs).toBe(1_200);
  });

  test('shows thinking from a persisted partial view before text arrives', () => {
    turn.event(
      event({
        type: 'message_start',
        message: {
          ...assistant(''),
          content: [{ type: 'thinking', thinking: 'plan' }],
        },
      }),
    );
    expect(sink.statuses).toEqual([THINKING]);
    turn.event(
      event({
        type: 'message_update',
        changes: [{ type: 'message', message: assistant('answer') }],
      }),
    );
    expect(sink.text).toBe('answer');
    expect(sink.statuses).toEqual([THINKING, null]);
  });

  test('shows the model thinking only before it speaks', () => {
    turn.event(delta('thinking_delta', 'let me see'));
    expect(sink.statuses).toEqual([THINKING]);
    turn.event(delta('text_delta', 'answer'));
    turn.event(delta('thinking_delta', 'more'));
    expect(sink.statuses).toEqual([THINKING, null]);
  });

  test('a tool call is a card and the status line until it ends', () => {
    turn.event(delta('thinking_delta', 'plan'));
    turn.event(toolStart('c1', 'bash', { command: 'ls' }));
    expect(sink.cards).toEqual([
      { id: 'c1', title: '$ ls', state: 'in_progress' },
    ]);
    expect(sink.statuses.at(-1)).toBe('$ ls…');
    turn.event(toolEnd('c1', 'bash'));
    expect(sink.cards.at(-1)).toEqual({
      id: 'c1',
      title: '$ ls',
      state: 'complete',
    });
    expect(sink.statuses.at(-1)).toBe(THINKING);
    turn.event(toolStart('c2', 'read', { path: '/workspace/x' }));
    turn.event(toolEnd('c2', 'read', true));
    expect(sink.cards.at(-1)?.state).toBe('error');
    expect(metrics.tools).toEqual([
      { tool: 'bash', isError: false },
      { tool: 'read', isError: true },
    ]);
  });

  test('an abandoned turn draws nothing more, not even a pending sandbox card', async () => {
    turn.event(toolStart('c1', 'bash', { command: 'ls' }));
    turn.lease({ kind: 'connecting' });
    const drawn = sink.updates.length;
    turn.stop();
    turn.event(toolEnd('c1', 'bash', true));
    turn.event(delta('text_delta', 'late'));
    await clock.advance(CARD_DELAY_MS);
    expect(sink.updates.slice(drawn)).toEqual([]);
  });

  test('observed verification retries report only prior confirmed failures and numeric totals', async () => {
    const args = { command: 'bun test test/turn.test.ts' };
    turn.event(toolStart('a', 'bash', args));
    turn.event(toolStart('parallel', 'bash', args));
    turn.event(toolEnd('a', 'bash', true, 'Process exited with code 1.'));
    turn.event(toolEnd('parallel', 'bash'));
    expect(sink.cards.at(-1)?.retryOf).toBeUndefined();
    turn.event(toolStart('b', 'bash', args));
    turn.event(toolEnd('b', 'bash', true));
    turn.event(toolStart('c', 'bash', args));
    await clock.advance(1250);
    turn.event(
      toolEnd(
        'c',
        'bash',
        false,
        'private output\n 7 pass\n 0 fail\n 11 expect() calls\nRan 7 tests across 1 file. [12.00ms]',
      ),
    );
    expect(sink.cards.at(-1)).toEqual({
      id: 'c',
      title: '$ bun test test/turn.test.ts',
      state: 'complete',
      retryOf: ['a', 'b'],
      durationMs: 1250,
      tests: { passed: 7, failed: 0, skipped: 0 },
    });
    turn.event(toolStart('d', 'bash', args));
    turn.event(toolEnd('d', 'bash'));
    expect(sink.cards.at(-1)?.retryOf).toBeUndefined();
  });

  test('only sends consistent Bun totals, never arbitrary stdout or totals from a pipeline', () => {
    const summary =
      'private output\n 1 pass\n 1 skip\n 0 fail\n 1 expect() calls\nRan 2 tests across 1 file. [11.00ms]';
    for (const [id, command, output] of [
      ['test', 'bun test', summary],
      ['wrong', 'bun test', summary.replace('2 tests', '3 tests')],
      ['pipe', 'bun test | cat', summary],
      ['stale', 'bun test', `${summary}\nStill running`],
    ] as const) {
      turn.event(toolStart(id, 'bash', { command }));
      turn.event(toolEnd(id, 'bash', false, output));
    }
    expect(
      sink.cards.flatMap((call) => (call.tests ? [call.tests] : [])),
    ).toEqual([{ passed: 1, skipped: 1, failed: 0 }]);
    turn.event(toolStart('failed', 'bash', { command: 'bun test' }));
    turn.event(
      toolEnd(
        'failed',
        'bash',
        true,
        summary.replace('1 pass', '0 pass').replace('0 fail', '1 fail'),
        'exit_code',
      ),
    );
    expect(sink.cards.at(-1)?.tests).toEqual({
      passed: 0,
      skipped: 1,
      failed: 1,
    });
    expect(JSON.stringify(sink.cards)).not.toContain('private output');
  });

  test('matching displayed titles, writes, missing starts and interruption are not proof of recovery', () => {
    const prefix = `bun test ${'tests/'.repeat(15)}`;
    for (const [i, command] of [
      `${prefix}one`,
      `${prefix}two`,
      'git push',
      'git push',
      'bun test && git push',
      'bun test && git push',
    ].entries()) {
      turn.event(toolStart(String(i), 'bash', { command }));
      turn.event(toolEnd(String(i), 'bash', i % 2 === 0));
    }
    turn.event(toolStart('first', 'bash', { command: 'mise run lint' }));
    turn.event(toolEnd('first', 'bash', true, '', 'interrupted'));
    turn.event(toolStart('next', 'bash', { command: 'mise run lint' }));
    turn.event(toolEnd('next', 'bash'));
    turn.event(toolStart('failed', 'bash', { command: 'mise run lint' }));
    turn.event(toolEnd('failed', 'bash', true));
    turn.seed('resume', 'bash', { command: 'mise run lint' });
    turn.event(toolEnd('resume', 'bash'));
    expect(sink.cards[1]?.title).toBe(sink.cards[3]?.title);
    expect(sink.cards.flatMap((call) => call.retryOf ?? [])).toEqual([]);
  });

  test('a committed tool call supplies the title when a running slot has no arguments', () => {
    turn.event(
      ended(
        assistant('', {
          content: [
            {
              type: 'toolCall',
              id: 'c1',
              name: 'bash',
              arguments: { command: 'cat notes.txt' },
            },
          ],
        }),
      ),
    );
    turn.event(toolStart('c1', 'bash', undefined));
    turn.event(toolEnd('c1', 'bash'));
    expect(sink.cards.at(-1)).toEqual({
      id: 'c1',
      title: '$ cat notes.txt',
      state: 'complete',
    });
  });

  test('a late partial tool call fills in an already running card', () => {
    turn.event(toolStart('c1', 'bash', undefined));
    expect(sink.cards.at(-1)?.title).toBe('$ …');
    turn.event(
      event({
        type: 'message_update',
        changes: [
          {
            type: 'message',
            message: assistant('', {
              content: [
                {
                  type: 'toolCall',
                  id: 'c1',
                  name: 'bash',
                  arguments: { command: 'sleep 300' },
                },
              ],
            }),
          },
        ],
      }),
    );
    expect(sink.cards.at(-1)).toEqual({
      id: 'c1',
      title: '$ sleep 300',
      state: 'in_progress',
    });
  });

  test('a recovered tool end it never saw start opens and closes its card in one step', () => {
    turn.event(toolEnd('c9', 'bash', null));
    turn.event(toolEnd('c10', 'read', false));
    expect(sink.cards).toEqual([
      { id: 'c9', title: '$ …', state: 'error', failure: 'unknown' },
      { id: 'c10', title: 'read', state: 'complete' },
    ]);
    expect(metrics.tools).toHaveLength(2);
    expect(sink.statuses.every((line) => line === null)).toBe(true);
  });

  test('a confirmed failure can update a call whose outcome was unknown', () => {
    turn.event(toolEnd('c9', 'bash', null));
    turn.event(
      event({
        type: 'tool_execution_end',
        toolCallId: 'c9',
        toolName: 'bash',
        result: { isError: true },
      }),
    );
    expect(sink.cards.map((call) => call.failure)).toEqual([
      'unknown',
      'failed',
    ]);
  });

  test('interrupted status comes from the harness, not output text', () => {
    turn.event(
      toolEnd('c1', 'bash', true, 'was interrupted and may have partially run'),
    );
    turn.event(toolEnd('c2', 'bash', true, 'Partial output', 'interrupted'));
    expect(sink.cards.map((call) => call.failure)).toEqual([
      'failed',
      'interrupted',
    ]);
    expect(sink.cards[1]?.diagnostic).toBe(
      'The tool was interrupted and may have partially run. Check its effects before retrying.',
    );
  });

  test('a recovered tool end takes the title of the call seeded before the resume', () => {
    const key = `sk-${'a1b2c3d4'.repeat(4)}`;
    turn.seed('c9', 'bash', { command: `curl -H "x: ${key}" && sleep 30` });
    turn.seed('c10', 'read', { path: '/workspace/notes.txt' });
    expect(sink.updates).toEqual([]);
    turn.event(
      toolEnd(
        'c9',
        'bash',
        true,
        'Process exited with code 2. password=sample',
      ),
    );
    turn.event(toolStart('c10', 'read', { path: '/workspace/other.txt' }));
    expect(sink.cards).toEqual([
      {
        id: 'c9',
        title: '$ curl -H "x: [redacted]" && sleep 30',
        diagnostic: 'Process exited with code 2.',
        state: 'error',
        failure: 'failed',
      },
      { id: 'c10', title: 'read other.txt', state: 'in_progress' },
    ]);
  });

  test('an answer that arrives whole is drawn once, and a streamed one is not drawn again', () => {
    turn.event(started('all at once'));
    turn.event(ended(assistant('all at once')));
    turn.event(started(''));
    turn.event(delta('text_delta', ' and'));
    turn.event(ended(assistant(' and more')));
    turn.event(ended({ role: 'user', content: 'ignored', timestamp: 0 }));
    expect(sink.text).toBe('all at once and more');
  });

  test('a partial a restart cut off is not drawn again; one this turn streamed keeps its text', () => {
    turn.event(
      ended(assistant('said before the restart', { stopReason: 'aborted' })),
    );
    expect(sink.text).toBe('');
    turn.event(started('half'));
    turn.event(ended(assistant('half an answer', { stopReason: 'aborted' })));
    expect(sink.text).toBe('half an answer');
  });

  test('a retry says so until the model answers', () => {
    turn.event(
      event({
        type: 'auto_retry_start',
        attempt: 1,
        at: 0,
        errorMessage: '529',
      }),
    );
    expect(sink.statuses.at(-1)).toBe('⏳ the model stumbled — retrying (1/3)');
    expect(turn.activity.snapshot().retries).toBe(1);
    turn.event(event({ type: 'auto_retry_start', attempt: 3 }));
    expect(turn.activity.snapshot().retries).toBe(2);
    turn.event(delta('text_delta', 'ok'));
    expect(sink.statuses.at(-1)).toBeNull();
  });

  test('a request the fallback answers says why until it speaks or calls a tool', () => {
    const luna = { provider: 'aperture', id: 'gpt-6-luna' } as Model<Api>;
    const sol = { provider: 'openai-codex', id: 'gpt-6-sol' } as Model<Api>;
    expect(turn.route).toBeNull();
    turn.routed({ route: 'primary', reason: null, model: sol });
    expect(turn.fellBack).toBe(false);
    turn.routed({ route: 'fallback', reason: 'limit', model: luna });
    expect(sink.statuses.at(-1)).toBe(
      "↪️ gpt-6-luna is answering — ChatGPT's usage limit is reached",
    );
    turn.event(delta('thinking_delta', 'hmm'));
    expect(sink.statuses.at(-1)).toStartWith('↪️');
    turn.event(delta('text_delta', 'ok'));
    expect(sink.statuses.at(-1)).toBeNull();
    turn.routed({ route: 'fallback', reason: 'paused', model: luna });
    expect(sink.statuses.at(-1)).toBe(
      '↪️ gpt-6-luna is answering — ChatGPT is paused',
    );
    turn.event(toolStart('t1', 'bash', { command: 'ls' }));
    expect(sink.statuses.at(-1)).toBe('$ ls…');
    turn.event(toolEnd('t1', 'bash', false));
    expect(sink.statuses.at(-1)).toBeNull();
    expect(turn.fellBack).toBe(true);
    expect(turn.route).toBe('mixed');
  });

  test('a resumed fallback model does not claim a ChatGPT refusal', () => {
    turn.routed({
      route: 'fallback',
      reason: null,
      model: { provider: 'aperture', id: 'gpt-6-luna' } as Model<Api>,
    });
    expect(turn.route).toBe('fallback');
    expect(turn.fellBack).toBe(false);
  });

  test('separates reported zero, estimates and missing prices on fallback', () => {
    const model = { provider: 'aperture', id: 'gpt-6-luna' } as Model<Api>;
    turn.routed({ route: 'fallback', reason: 'limit', model });
    for (const [total, totalFromProvider] of [
      [0, true],
      [0.5, false],
      [0, false],
    ] as const) {
      turn.event(
        ended(
          assistant('', {
            provider: model.provider,
            model: model.id,
            stopReason: !total && !totalFromProvider ? 'error' : 'stop',
            usage: {
              input: 1,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              cost: { total, totalFromProvider },
            },
          }),
        ),
      );
    }
    expect(turn.activity.snapshot().models).toMatchObject([
      {
        model: 'aperture/gpt-6-luna',
        costUsd: null,
        serving: {
          fallbackMessages: 1,
          errors: 1,
          billedUsd: 0,
          estimatedUsd: 0.5,
          unknownCosts: 1,
        },
      },
    ]);
  });

  test('sums the cost of every request in the run', () => {
    const cost = (total: number) =>
      ended(assistant('', { usage: { cost: { total } } }));
    turn.event(cost(0.25));
    turn.event(cost(0.5));
    turn.event(cost(0));
    expect(turn.costUsd).toBe(0.75);
  });

  test('the run ending clears the status line', () => {
    turn.event(toolStart('c1', 'bash', { command: 'sleep 1' }));
    turn.event(event({ type: 'run_end', inputs: [1] }));
    expect(sink.statuses.at(-1)).toBeNull();
  });

  test('the sandbox card is not counted as a tool', async () => {
    turn.event(toolStart('c1', 'bash', { command: 'ls' }));
    turn.lease({ kind: 'step', step: 'creating' });
    expect(turn.toolCount).toBe(1);
  });

  test('subagentTool emits updates only when status or summary changes', () => {
    const baseSummary = {
      id: '1-research',
      role: 'researcher' as const,
      model: 'aperture/gpt-6-luna',
      isolation: 'shared' as const,
      status: 'running' as const,
      currentTool: 'read a.ts',
      toolCount: 1,
      turns: 1,
      costUsd: 0.001,
      summary: null,
    };
    turn.subagentTool({
      id: 'subagent:1-research',
      title: 'subagent (researcher): Audit',
      state: 'in_progress',
      subagentId: '1-research',
      subagent: baseSummary,
    });
    turn.subagentTool({
      id: 'subagent:1-research',
      title: 'subagent (researcher): Audit',
      state: 'in_progress',
      subagentId: '1-research',
      subagent: { ...baseSummary },
    });
    turn.subagentTool({
      id: 'subagent:1-research',
      title: 'subagent (researcher): Audit',
      state: 'complete',
      subagentId: '1-research',
      subagent: {
        ...baseSummary,
        status: 'done',
        currentTool: null,
        summary: 'All checks passed.',
      },
    });
    expect(sink.cards).toHaveLength(2);
    expect(sink.cards[0]?.state).toBe('in_progress');
    expect(sink.cards[1]?.subagent?.summary).toBe('All checks passed.');
  });
});

describe('the sandbox card', () => {
  let drawn: ToolCall[];
  let card: SandboxCard;

  beforeEach(() => {
    drawn = [];
    card = new SandboxCard((call) => drawn.push(call), clock);
  });

  test('a lease that is ready within a second draws nothing', async () => {
    card.event({ kind: 'step', step: 'reusing' });
    card.event({ kind: 'connecting' });
    await clock.advance(CARD_DELAY_MS - 1);
    card.event({ kind: 'ready', sandbox: 'mate-1', source: 'reused' });
    await clock.advance(5_000);
    expect(drawn).toEqual([]);
  });

  test('a slow connect is drawn after a second and closed as ready', async () => {
    card.event({ kind: 'connecting' });
    await clock.advance(CARD_DELAY_MS);
    expect(drawn).toEqual([
      { id: SANDBOX_CARD_ID, title: CONNECTING, state: 'in_progress' },
    ]);
    card.event({ kind: 'ready', sandbox: 'mate-1', source: 'reused' });
    expect(drawn.at(-1)).toEqual({
      id: SANDBOX_CARD_ID,
      title: SANDBOX_READY,
      state: 'complete',
    });
  });

  test('a mint is drawn at once, step by step', async () => {
    card.event({ kind: 'step', step: 'creating' });
    card.event({ kind: 'step', step: 'booting' });
    card.event({ kind: 'connecting' });
    card.event({ kind: 'ready', sandbox: 'mate-1', source: 'fresh' });
    expect(drawn.map((call) => call.title)).toEqual([
      MINT_STEPS.creating,
      MINT_STEPS.booting,
      CONNECTING,
      SANDBOX_READY,
    ]);
  });

  test('a wait for a slot says how many are ahead', () => {
    card.event({ kind: 'waiting', ahead: 2 });
    card.event({ kind: 'waiting', ahead: 0 });
    expect(drawn.map((call) => call.title)).toEqual([
      `${WAITING} · 2 ahead`,
      `${WAITING} · next up`,
    ]);
  });

  test('a failed mint and a lost sandbox are red', () => {
    card.event({ kind: 'failed', error: 'ImagePullBackOff' });
    card.event({ kind: 'lost', sandbox: 'mate-1', error: 'pod gone' });
    expect(drawn).toEqual([
      {
        id: SANDBOX_CARD_ID,
        title: `${MINT_FAILED}: ImagePullBackOff`,
        state: 'error',
        failure: 'failed',
      },
      {
        id: SANDBOX_CARD_ID,
        title: SANDBOX_LOST,
        state: 'error',
        failure: 'interrupted',
      },
    ]);
  });

  test('a card still waiting to be drawn when the turn ends never is', async () => {
    card.event({ kind: 'connecting' });
    card.end();
    await clock.advance(5_000);
    expect(drawn).toEqual([]);
  });
});
test('context uses the latest call, including cached tokens, and expires on compression', () => {
  const translator = new TurnTranslator(
    sink,
    clock,
    metrics,
    0,
    'operator',
    () => 100,
  );
  const message = assistant('', {
    provider: 'test',
    model: 'test',
    usage: {
      input: 10,
      cacheRead: 3,
      cacheWrite: 2,
      output: 5,
      cost: { total: 0 },
    },
  });
  translator.event(ended(message));
  translator.event(ended(message));
  expect(sink.cards.at(-1)?.context).toEqual({ used: 20, limit: 100 });
  translator.event(
    event({
      type: 'compressed',
      entry: { id: 7, data: { reason: 'threshold' } },
    }),
  );
  expect(sink.cards.at(-2)?.title).toBe(
    'Context compressed · Window threshold',
  );
  expect(sink.cards.at(-1)?.context).toBeUndefined();
});
