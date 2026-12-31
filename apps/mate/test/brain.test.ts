import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Context } from '@earendil-works/chord/context';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { createModels, type Message } from '@earendil-works/pi-ai';
import {
  type FauxResponseStep,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxThinking,
  fauxToolCall,
} from '@earendil-works/pi-ai/providers/faux';
import type { Storage, StorageWrite } from '@earendil-works/pi-durable';
import { openStorage, storageExists } from '@repo/pi-store-postgres';
import { SQL } from 'bun';
import { Type } from 'typebox';
import {
  AgentRegistry,
  initialRoster,
  scopedCapabilities,
} from '../src/agents.ts';
import {
  NO_TEXT,
  PiBrain,
  type PiBrainDeps,
  postgresSessions,
  providerErrorKind,
  RECOVERING,
  resetNote,
  type SessionSource,
} from '../src/brain.ts';
import type {
  BrainProfile,
  BridgedTool,
  McpBridge,
  ModelSetup,
  SystemPrompts,
} from '../src/brain-inputs.ts';
import {
  type BrainSession,
  BrainUnavailable,
  TurnAbandoned,
} from '../src/brain-port.ts';
import { type ThreadRef, threadKey } from '../src/channel.ts';
import { systemClock } from '../src/clock.ts';
import type { CrewAccess } from '../src/crew-mcp.ts';
import { silentLog } from '../src/log.ts';
import { mcpAudio } from '../src/mcp.ts';
import { LIMIT_FALLBACK } from '../src/notices.ts';
import { loadPromptSource } from '../src/profile.ts';
import {
  HANDOFF_TOOL,
  type Profile,
  SUBAGENT_TOOLS,
  WORKTREE_TOOL,
} from '../src/profiles.ts';
import type { RecallSource } from '../src/recall.ts';
import { CHATGPT_PROVIDER, routeModels } from '../src/route.ts';
import type { PromptSink, Update } from '../src/sandbox.ts';
import {
  MemoryMemberStore,
  POOL_OPTIONS,
  PostgresThreadStore,
} from '../src/store.ts';
import { ChatTargets } from '../src/team-chat.ts';
import type { ThreadRow } from '../src/thread-store.ts';
import { type Wake, Wakes } from '../src/wakes.ts';
import { withDatabase } from './db.ts';
import { FIXTURE_PROFILES as PROFILES } from './fixtures-profiles.ts';
import { LocalExecutor, type LocalExecutorOptions } from './local-executor.ts';
import { stallingProxy } from './stall-proxy.ts';
import { storedAgent, toolText, transcript } from './stored.ts';
import { FakeClock, RecordingInstruments, RecordingLog } from './support.ts';

const database = withDatabase();
const ctx = BACKGROUND_CONTEXT;
const ASKER = { asker: 'u1', message: { chat: 'c1', id: 'm1' } };

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'mate-brain-'));
  writeFileSync(join(root, 'notes.txt'), 'the notes\n');
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

class Recorder implements PromptSink {
  readonly updates: Update[] = [];
  update(update: Update): void {
    this.updates.push(update);
  }
  get text(): string {
    return this.updates.map((u) => (u.kind === 'text' ? u.delta : '')).join('');
  }
  get cards() {
    return this.updates.flatMap((u) => (u.kind === 'tool' ? [u.call] : []));
  }
}

interface Faux {
  readonly setup: ModelSetup;
  readonly options: { sessionId?: string; model: string }[];
  script(...steps: FauxResponseStep[]): void;
}

function faux(
  modelId = 'faux-new',
  thinking: ModelSetup['thinking'] = 'off',
  tokensPerSecond?: number,
  providerId = 'faux',
): Faux {
  const provider = fauxProvider({
    api: 'faux',
    provider: providerId,
    tokensPerSecond,
    tokenSize: { min: 3, max: 3 },
    models: [
      { id: 'faux-old', reasoning: true, cost: price },
      { id: 'faux-new', reasoning: true, cost: price },
    ],
  });
  const models = createModels();
  models.setProvider(provider.provider);
  const model = provider.getModel(modelId);
  if (!model) throw new Error(`no faux model ${modelId}`);
  const options: Faux['options'] = [];
  const record =
    (step: FauxResponseStep): FauxResponseStep =>
    (context, streamOptions, state, requested) => {
      options.push({
        sessionId: streamOptions?.sessionId,
        model: requested.id,
      });
      return typeof step === 'function'
        ? step(context, streamOptions, state, requested)
        : step;
    };
  return {
    setup: { models, direct: models, model, thinking, router: null },
    options,
    script: (...steps) => provider.setResponses(steps.map(record)),
  };
}

const price = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 };

const tool = (
  name: string,
  args: Parameters<typeof fauxToolCall>[1],
  id = `call-${name}`,
) =>
  fauxAssistantMessage(fauxToolCall(name, args, { id }), {
    stopReason: 'toolUse',
  });

let serial = 0;
function thread(): ThreadRef {
  serial += 1;
  return {
    channel: 'discord',
    chat: 'c1',
    thread: `brain-${Date.now()}-${serial}`,
  };
}

function withWeather(id: string): Profile {
  const profile = PROFILES.get(id)!;
  return {
    ...profile,
    tools: { ...profile.tools, mcp: [...profile.tools.mcp, 'weather_*'] },
  };
}
const OPERATOR = withWeather('operator');
const INVESTIGATOR = withWeather('investigator');
const DREAMER = PROFILES.get('dreamer') as Profile;
const SHORT: Profile = { ...OPERATOR, id: 'short' };
const PROMPTS: Record<string, SystemPrompts> = {
  operator: {
    discord: 'You help on Discord.',
    slack: 'You help on Slack.',
    web: 'You help on the web.',
  },
  investigator: {
    discord: 'You look on Discord.',
    slack: 'You look on Slack.',
    web: 'You look on the web.',
  },
  dreamer: {
    discord: 'You dream on Discord.',
    slack: 'You dream on Slack.',
    web: 'You dream on the web.',
  },
  short: {
    discord: 'You hurry on Discord.',
    slack: 'You hurry on Slack.',
    web: 'You hurry on the web.',
  },
};

function brainProfile(
  setup: ModelSetup,
  profile: Profile,
  turnTimeoutMs: number,
  own: Partial<BrainProfile> = {},
): [string, BrainProfile] {
  return [
    profile.id,
    {
      profile,
      prompts: PROMPTS[profile.id] as SystemPrompts,
      model: setup.model,
      thinking: setup.thinking,
      turnTimeoutMs,
      ...own,
    },
  ];
}

function profilesFor(
  setup: ModelSetup,
  shortTurnMs = 60_000,
): ReadonlyMap<string, BrainProfile> {
  return new Map([
    brainProfile(setup, OPERATOR, 60_000),
    brainProfile(setup, INVESTIGATOR, 1_200_000),
    brainProfile(setup, DREAMER, 1_800_000),
    brainProfile(setup, SHORT, shortTurnMs),
  ]);
}

interface Built {
  brain: PiBrain;
  executor: LocalExecutor;
  store: PostgresThreadStore;
  log: RecordingLog;
  metrics: RecordingInstruments;
}

function build(
  model: Faux,
  opts: Omit<Partial<PiBrainDeps>, 'executor'> & {
    executor?: LocalExecutorOptions | LocalExecutor;
  } = {},
): Built {
  const { sql } = database();
  const executor =
    opts.executor instanceof LocalExecutor
      ? opts.executor
      : new LocalExecutor({ root, ...opts.executor });
  const store = new PostgresThreadStore(sql);
  const log = new RecordingLog();
  const metrics = new RecordingInstruments();
  const brain = new PiBrain({
    db: { up: () => true },
    store,
    sessions: postgresSessions(sql),
    setup: model.setup,
    defaultProfile: () => 'operator',
    profiles: profilesFor(opts.setup ?? model.setup),
    mcp: null,
    log,
    metrics,
    retry: { enabled: true, maxRetries: 1, baseDelayMs: 1 },
    ...opts,
    executor,
  });
  return { brain, executor, store, log, metrics };
}

async function opened(built: Built, ref = thread(), profile = 'operator') {
  const row = await built.store.open(ref, profile);
  const session = await built.brain.open(row);
  return { ref, row, session };
}

async function promptOnceDrained(
  built: Built,
  session: Awaited<ReturnType<typeof opened>>['session'],
  input: string,
  sink: Recorder,
) {
  for (let attempt = 0; ; attempt++) {
    const result = await built.brain.prompt(session, input, sink, ASKER);
    if (result.error !== RECOVERING || attempt >= 300) return result;
    await Bun.sleep(10);
  }
}

const agent = (sessionId: string) => storedAgent(database().sql, sessionId);

describe('a turn', () => {
  test('a chat-only turn streams its answer and never leases a sandbox', async () => {
    const model = faux();
    model.script(
      fauxAssistantMessage([fauxThinking('hmm'), fauxText('hello there')]),
    );
    const built = build(model);
    const { session } = await opened(built);
    const sink = new Recorder();
    const result = await built.brain.prompt(session, 'hi', sink, ASKER);
    expect(result.stopReason).toBe('end_turn');
    expect(sink.text).toBe('hello there');
    expect(built.executor.acquisitions).toBe(0);
    expect(built.executor.calls).toEqual([]);
    expect(result.firstTokenMs).toBeGreaterThanOrEqual(0);
  });

  test('steers the same run after tools before the next generation', async () => {
    const model = faux();
    model.script(
      tool('bash', { command: 'true' }),
      fauxAssistantMessage('updated'),
    );
    const built = build(model, { executor: { root } });
    const { session, row } = await opened(built);
    const sink = new Recorder();
    let accepted = false;
    const result = await built.brain.prompt(session, 'start', sink, {
      ...ASKER,
      steer: async (admit) => {
        accepted = await admit('second', 'change direction');
      },
    });
    expect(result.stopReason).toBe('end_turn');
    expect(accepted).toBe(true);
    expect(sink.text).toBe('updated');
    const history = JSON.stringify(
      await transcript(database().sql, row.sessionId),
    );
    expect(history.match(/change direction/g)).toHaveLength(1);
    const reopened = await built.brain.open({
      ...row,
      queued: [
        {
          sessionId: row.sessionId,
          authorId: ASKER.asker,
          message: { chat: 'c1', id: 'second' },
          text: 'change direction',
          raw: 'change direction',
          asked: null,
        },
      ],
    });
    expect(reopened.steered).toEqual(['second']);
    expect(history.indexOf('change direction')).toBeLessThan(
      history.indexOf('updated'),
    );
  });

  test('a tool turn shows its card and the sandbox card, and gives the answer', async () => {
    const model = faux();
    model.script(
      tool('bash', { command: 'cat notes.txt' }),
      fauxAssistantMessage('the notes say hi'),
    );
    const clock = new FakeClock();
    const built = build(model, {
      clock,
      executor: {
        root,
        hold: (method) => (method === 'exec' ? clock.advance(125) : null),
        events: [
          { kind: 'step', step: 'creating' },
          { kind: 'connecting' },
          { kind: 'ready', sandbox: 'mate-x', source: 'fresh' },
        ],
      },
    });
    const { session, row } = await opened(built);
    const sink = new Recorder();
    const result = await built.brain.prompt(session, 'read it', sink, ASKER);
    expect(result.stopReason).toBe('end_turn');
    expect(sink.text).toBe('the notes say hi');
    expect(sink.cards).toContainEqual({
      id: 'call-bash',
      title: '$ cat notes.txt',
      state: 'complete',
      durationMs: 125,
    });
    expect(sink.cards.filter((card) => card.id === 'sandbox').at(-1)).toEqual({
      id: 'sandbox',
      title: '🖥️ worker ready',
      state: 'complete',
    });
    expect(built.executor.acquisitions).toBe(1);
    expect(built.metrics.tools).toEqual([{ tool: 'bash', isError: false }]);
    await built.brain.release(row.ref, 'quiet');
    expect((await built.store.get(row.key))?.sandbox).toBeNull();
  });

  test("the provider gets the thread's session id as its session header", async () => {
    const model = faux();
    model.script(fauxAssistantMessage('ok'));
    const built = build(model);
    const { session, row } = await opened(built);
    await built.brain.prompt(session, 'hi', new Recorder(), ASKER);
    expect(model.options[0]?.sessionId).toBe(row.sessionId);
  });

  test("the cost is the sum of the run's assistant messages' costs", async () => {
    const model = faux();
    model.script(
      tool('bash', { command: 'true' }),
      fauxAssistantMessage('done'),
    );
    const built = build(model);
    const { session, row } = await opened(built);
    const result = await built.brain.prompt(
      session,
      'go',
      new Recorder(),
      ASKER,
    );
    const costs = (await transcript(database().sql, row.sessionId)).flatMap(
      (message) =>
        message.role === 'assistant' ? [message.usage.cost.total] : [],
    );
    expect(costs).toHaveLength(2);
    expect(result.costUsd).toBeCloseTo(
      costs.reduce((sum, cost) => sum + cost, 0),
      12,
    );
  });

  test("a provider error is the turn's error, with anything shaped like a key taken out", async () => {
    const key = `sk-${'a1b2c3d4'.repeat(4)}`;
    const model = faux();
    model.script(
      fauxAssistantMessage('', {
        stopReason: 'error',
        errorMessage: `401 Unauthorized: bad key ${key}`,
      }),
    );
    const built = build(model);
    const { session } = await opened(built);
    const result = await built.brain.prompt(
      session,
      'hi',
      new Recorder(),
      ASKER,
    );
    expect(result.stopReason).toBe('error');
    expect(result.error).toContain('401');
    expect(result.error).not.toContain(key);
    expect(built.metrics.providerErrors).toEqual(['auth']);
    const ended = built.log.of('turn ended')[0];
    expect(ended?.level).toBe('warn');
    expect(ended?.fields).toMatchObject({
      stopReason: 'error',
      error: result.error,
    });
    expect(JSON.stringify(ended)).not.toContain(key);
  });

  test('every turn ends with one log line that says how it ended', async () => {
    const model = faux();
    model.script(fauxAssistantMessage('hello'));
    const built = build(model);
    const { session, row } = await opened(built);
    await built.brain.prompt(session, 'hi', new Recorder(), ASKER);
    const ended = built.log.of('turn ended');
    expect(ended).toHaveLength(1);
    expect(ended[0]?.level).toBe('info');
    expect(ended[0]?.fields).toMatchObject({
      key: row.key,
      stopReason: 'end_turn',
      error: null,
      source: 'none',
    });
    expect(ended[0]?.fields?.firstTokenMs).toBeGreaterThanOrEqual(0);
  });

  test.each([1, 2])(
    'the durable turn hands %i attached images to the model',
    async (count) => {
      const image = {
        type: 'image' as const,
        mimeType: 'image/png',
        data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/9uoAAAAASUVORK5CYII=',
      };
      const images =
        count === 1 ? [image] : [image, { ...image, data: 'c2Vjb25k' }];
      let seen: unknown;
      const model = faux();
      model.script((context) => {
        const user = [...context.messages]
          .reverse()
          .find((message) => message.role === 'user');
        seen = user?.content;
        return fauxAssistantMessage('I see the image');
      });
      const built = build(model);
      const { session } = await opened(built);
      const result = await built.brain.prompt(session, '', new Recorder(), {
        ...ASKER,
        ...(count === 1 ? { image } : { images }),
      });
      expect(result.stopReason).toBe('end_turn');
      expect(seen).toEqual([
        {
          type: 'text',
          text:
            count === 1
              ? 'Please look at the attached image.'
              : 'Please look at the attached images.',
        },
        ...images,
      ]);
    },
  );

  test('a message with no text reaches the model as a note saying so', async () => {
    const inputs: string[] = [];
    const model = faux();
    model.script((context) => {
      const user = [...context.messages]
        .reverse()
        .find((message) => message.role === 'user');
      const content = user?.content;
      inputs.push(
        typeof content === 'string'
          ? content
          : (content ?? []).map((b) => ('text' in b ? b.text : '')).join(''),
      );
      return fauxAssistantMessage('what do you need?');
    });
    const built = build(model);
    const { session } = await opened(built);
    const sink = new Recorder();
    const result = await built.brain.prompt(session, '  ', sink, ASKER);
    expect(result.stopReason).toBe('end_turn');
    expect(sink.text).toBe('what do you need?');
    expect(inputs).toEqual([NO_TEXT]);
  });
});

describe('opening a thread', () => {
  test('the web model override reaches the provider instead of the profile default', async () => {
    const model = faux('faux-new');
    model.script(fauxAssistantMessage('hello'));
    const built = build(model, { webModels: ['faux/faux-old'] });
    const ref: ThreadRef = { ...thread(), channel: 'web' };
    await built.store.create(ref, 'operator', 'u1', 'faux/faux-old');
    const { session } = await opened(built, ref);
    const result = await built.brain.prompt(
      session,
      'hi',
      new Recorder(),
      ASKER,
    );
    expect(result.stopReason).toBe('end_turn');
    expect(model.options.map((option) => option.model)).toEqual(['faux-old']);
  });

  test('an automation uses its pinned model instead of the profile default', async () => {
    const model = faux('faux-new');
    model.script(fauxAssistantMessage('done'));
    const built = build(model, { webModels: ['faux/faux-old'] });
    const ref: ThreadRef = { ...thread(), channel: 'web' };
    await built.store.open(ref, 'operator', 'u1', {
      id: 'schedule',
      title: 'Notes',
      model: 'faux/faux-old',
    });
    const { session } = await opened(built, ref);
    const result = await built.brain.prompt(
      session,
      'summarize',
      new Recorder(),
      ASKER,
    );
    expect(result.stopReason).toBe('end_turn');
    expect(model.options.map((option) => option.model)).toEqual(['faux-old']);
  });

  test('a web reply changes only its own turn model', async () => {
    const model = faux('faux-new');
    model.script(fauxAssistantMessage('one'), fauxAssistantMessage('two'));
    const built = build(model, { webModels: ['faux/faux-old'] });
    const { session } = await opened(built, { ...thread(), channel: 'web' });
    await built.brain.prompt(session, 'first', new Recorder(), {
      ...ASKER,
      model: 'faux/faux-old',
    });
    await built.brain.prompt(session, 'second', new Recorder(), ASKER);
    expect(model.options.map((option) => option.model)).toEqual([
      'faux-old',
      'faux-new',
    ]);
  });

  test('a fresh session is not resumed; after a release and a reopen it is', async () => {
    const model = faux();
    model.script(fauxAssistantMessage('one'));
    const built = build(model);
    const { session, row } = await opened(built);
    expect(session).toMatchObject({ resumed: false, interrupted: null });
    await built.brain.prompt(session, 'hi', new Recorder(), ASKER);
    await built.brain.release(row.ref, 'quiet');
    const again = await built.brain.open(row);
    expect(again).toMatchObject({ resumed: true, interrupted: null });
  });

  test('refuses while the store is not up', async () => {
    const built = build(faux(), { db: { up: () => false } });
    const row = await built.store.open(thread(), 'operator');
    await expect(built.brain.open(row)).rejects.toBeInstanceOf(
      BrainUnavailable,
    );
  });

  test('a store that does not answer is BrainUnavailable within the bound', async () => {
    const { SQL } = await import('bun');
    const dead = new SQL('postgres://postgres@127.0.0.1:1/postgres', {
      max: 1,
      connectionTimeout: 3,
    });
    const built = build(faux(), {
      sessions: postgresSessions(dead),
      timeouts: { open: 1_000 },
    });
    const row = await built.store.open(thread(), 'operator');
    const started = performance.now();
    await expect(built.brain.open(row)).rejects.toBeInstanceOf(
      BrainUnavailable,
    );
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(built.metrics.storeFailures).toContain('open');
    void dead.close();
  });

  test("a session saved by an older Crew is brought to today's model and thinking level", async () => {
    const old = faux('faux-old', 'off');
    old.script(fauxAssistantMessage('old'));
    const first = build(old);
    const { session, row } = await opened(first);
    await first.brain.prompt(session, 'hi', new Recorder(), ASKER);
    await first.brain.release(row.ref, 'quiet');
    expect(await agent(row.sessionId)).toMatchObject({
      model: { provider: 'faux', modelId: 'faux-old' },
      thinkingLevel: 'off',
    });

    const next = faux('faux-new', 'low');
    const second = build(next);
    await second.brain.open(row);
    expect(await agent(row.sessionId)).toMatchObject({
      model: { provider: 'faux', modelId: 'faux-new' },
      thinkingLevel: 'low',
    });
  });
});

describe('Stop', () => {
  test('mid-stream is cancelled', async () => {
    const model = faux();
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    model.script(async () => {
      await held;
      return fauxAssistantMessage('too late');
    });
    const built = build(model);
    const { session } = await opened(built);
    const running = built.brain.prompt(session, 'hi', new Recorder(), ASKER);
    await Bun.sleep(50);
    await built.brain.cancel(session);
    release();
    expect((await running).stopReason).toBe('cancelled');
  });

  test('before the prompt is admitted is cancelled right after it is', async () => {
    const model = faux();
    model.script(fauxAssistantMessage('should not stream'));
    const built = build(model);
    const { session } = await opened(built);
    const running = built.brain.prompt(session, 'hi', new Recorder(), ASKER);
    await built.brain.cancel(session);
    expect((await running).stopReason).toBe('cancelled');
  });

  test('a run that will not settle is closed under the turn after the grace, and the thread recovers once the close drains', async () => {
    const faults = plan();
    const sessions = sessionsWith((_, storage) => faulty(storage, faults));
    const answer = gate();
    const called = gate();
    const model = faux();
    model.script(
      async () => {
        called.open();
        await answer.wait;
        return fauxAssistantMessage('streamed into a stalled store');
      },
      ...Array.from({ length: 4 }, () => fauxAssistantMessage('answered')),
    );
    const built = build(model, {
      sessions,
      timeouts: { stopGrace: 100, harnessClose: 50, discard: 500 },
    });
    const { session } = await opened(built);
    const running = built.brain.prompt(session, 'hi', new Recorder(), ASKER);
    await called.wait;
    const stalled = gate();
    faults.holdCommit = stalled.wait;
    answer.open();
    await Bun.sleep(20);
    await built.brain.cancel(session);
    const stopped = await running;
    expect(stopped.stopReason).toBe('cancelled');
    expect(
      built.log.of('the run would not settle; closing its harness')[0]?.fields,
    ).toMatchObject({ after: 'stopped' });

    const refused = await built.brain.prompt(
      session,
      'two',
      new Recorder(),
      ASKER,
    );
    expect(refused).toMatchObject({ stopReason: 'error', error: RECOVERING });

    faults.holdCommit = null;
    stalled.open();
    const sink = new Recorder();
    const third = await promptOnceDrained(built, session, 'three', sink);
    expect(third.stopReason).toBe('end_turn');
    expect(sink.text).toBe('answered');
    expect(sessions.opened).toHaveLength(2);
  });

  test('a SIGTERM while the run will not settle leaves it abandoned, not stopped', async () => {
    const faults = plan();
    const sessions = sessionsWith((_, storage) => faulty(storage, faults));
    const answer = gate();
    const called = gate();
    const model = faux();
    model.script(async () => {
      called.open();
      await answer.wait;
      return fauxAssistantMessage('streamed into a stalled store');
    });
    const built = build(model, {
      sessions,
      timeouts: { stopGrace: 100, harnessClose: 50, abandonClose: 50 },
    });
    const { session } = await opened(built);
    const outcome = built.brain
      .prompt(session, 'hi', new Recorder(), ASKER)
      .then(
        () => null,
        (error: unknown) => error,
      );
    await called.wait;
    const stalled = gate();
    faults.holdCommit = stalled.wait;
    answer.open();
    await Bun.sleep(20);
    await built.brain.cancel(session);
    await built.brain.abandon();
    expect(await outcome).toBeInstanceOf(TurnAbandoned);
    stalled.open();
  });
});

describe('the turn timeout', () => {
  test('aborts the run and says how long it ran', async () => {
    const model = faux();
    model.script(
      tool('bash', { command: 'sleep 30' }),
      fauxAssistantMessage('never'),
    );
    const built = build(model, {
      profiles: profilesFor(model.setup, 300),
      timeouts: { timeoutGrace: 2_000 },
    });
    const { session } = await opened(built, thread(), SHORT.id);
    const result = await built.brain.prompt(
      session,
      'wait',
      new Recorder(),
      ASKER,
    );
    expect(result.stopReason).toBe('error');
    expect(result.error).toBe('turn ran past 0.005 min');
    expect(built.executor.log).toContain('exec-aborted');
  });

  test('a run that ignores the abort is closed after the grace, and the thread recovers once the close drains', async () => {
    const faults = plan();
    const sessions = sessionsWith((_, storage) => faulty(storage, faults));
    const exec = gate();
    const model = faux();
    model.script(
      tool('bash', { command: 'sleep 30' }),
      ...Array.from({ length: 4 }, () => fauxAssistantMessage('answered')),
    );
    const built = build(model, {
      profiles: profilesFor(model.setup, 300),
      sessions,
      executor: {
        root,
        hold: (method) => (method === 'exec' ? exec.wait : null),
        holdPastAbort: true,
      },
      timeouts: { timeoutGrace: 100, harnessClose: 50, discard: 500 },
    });
    const { session } = await opened(built, thread(), SHORT.id);
    let drain = () => {};
    faults.holdClose = new Promise<void>((resolve) => {
      drain = resolve;
    });
    const first = await built.brain.prompt(
      session,
      'wait',
      new Recorder(),
      ASKER,
    );
    expect(first).toMatchObject({
      stopReason: 'error',
      error: 'turn ran past 0.005 min',
    });

    const refused = await built.brain.prompt(
      session,
      'two',
      new Recorder(),
      ASKER,
    );
    expect(refused).toMatchObject({ stopReason: 'error', error: RECOVERING });
    expect(sessions.opened).toHaveLength(1);

    faults.holdClose = null;
    drain();
    exec.open();
    const sink = new Recorder();
    const third = await promptOnceDrained(built, session, 'three', sink);
    expect(third.stopReason).toBe('end_turn');
    expect(sink.text).toBe('answered');
    expect(sessions.opened).toHaveLength(2);
  });
});

function decorated(storage: Storage, over: Partial<Storage>): Storage {
  return new Proxy(storage, {
    get(target, key) {
      if (key in over) return over[key as keyof Storage];
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

function corrupt(storage: Storage): Storage {
  return new Proxy(storage, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (
        typeof value !== 'function' ||
        ['commit', 'close'].includes(String(key))
      ) {
        return typeof value === 'function' ? value.bind(target) : value;
      }
      return async () => {
        throw new Error('corrupt conversation state');
      };
    },
  });
}

function sessionsWith(
  wrap: (id: string, storage: Storage) => Storage,
): SessionSource & { opened: string[] } {
  const { sql } = database();
  const opened: string[] = [];
  return {
    opened,
    open: async (id) => {
      opened.push(id);
      return wrap(id, await openStorage(sql, id));
    },
    delete: postgresSessions(sql).delete,
  };
}

describe('a session that will not open', () => {
  test('one pi cannot read is BrainUnavailable, and stays where it is', async () => {
    const sessions = sessionsWith((_, storage) => corrupt(storage));
    const built = build(faux(), { sessions });
    const row = await built.store.open(thread(), 'operator');
    await expect(built.brain.open(row)).rejects.toBeInstanceOf(
      BrainUnavailable,
    );
    expect(sessions.opened).toEqual([row.key]);
    const stored = await built.store.get(row.key);
    expect(stored?.sessionId).toBe(row.key);
    expect(stored?.quarantined).toEqual([]);
    expect(built.metrics.storeFailures).not.toContain('quarantine');
    const [said] = built.log.of('the session could not be opened');
    expect(said?.level).toBe('error');
    expect(said?.fields?.cause).toBe('corrupt conversation state');
  });

  test('anything else is BrainUnavailable, and every session stays', async () => {
    const failures: [string, () => never, 'warn' | 'error'][] = [
      [
        "the store's version refusal",
        () => {
          throw new Error('pi-store: session x has storage version 2, not 1');
        },
        'error',
      ],
      [
        'an unclassified SQL error',
        () => {
          throw Object.assign(new Error('relation does not exist'), {
            errno: '42P01',
          });
        },
        'error',
      ],
      [
        'a store that is down',
        () => {
          throw Object.assign(new Error('Connection refused'), {
            code: 'ERR_POSTGRES_CONNECTION_REFUSED',
          });
        },
        'warn',
      ],
    ];
    for (const [, fail, level] of failures) {
      const built = build(faux(), {
        sessions: { open: async () => fail(), delete: async () => {} },
      });
      const row = await built.store.open(thread(), 'operator');
      await expect(built.brain.open(row)).rejects.toBeInstanceOf(
        BrainUnavailable,
      );
      expect((await built.store.get(row.key))?.quarantined).toEqual([]);
      expect(built.log.of('the session could not be opened')[0]?.level).toBe(
        level,
      );
    }
  });

  test('a fourth quarantine within the hour is refused', async () => {
    const faults = plan();
    const model = faux();
    answers(model, 'fresh', 16);
    const built = build(model, {
      sessions: sessionsWith((id, storage) =>
        id.includes('~') ? storage : faulty(storage, faults),
      ),
    });
    const threads = [];
    for (let i = 0; i < 4; i += 1) threads.push(await opened(built));
    failFrom(faults, 0);
    const prompt = (session: BrainSession, text: string) =>
      built.brain.prompt(session, text, new Recorder(), ASKER);
    for (const { session } of threads) {
      await prompt(session, 'one');
      await prompt(session, 'two');
    }
    for (const { session } of threads.slice(0, 3)) {
      expect(await prompt(session, 'three')).toMatchObject({ reset: true });
    }
    const last = threads[3] as (typeof threads)[number];
    await expect(prompt(last.session, 'three')).rejects.toBeInstanceOf(
      BrainUnavailable,
    );
    expect((await built.store.get(last.row.key))?.quarantined).toEqual([]);
    expect(
      built.log.of(
        'too many sessions set aside this hour; refusing to set aside another',
      ),
    ).toHaveLength(1);
  });
});

class FakeBridge implements McpBridge {
  private readonly listeners = new Set<() => void>();
  constructor(private listed: BridgedTool[] = []) {}
  tools(): readonly BridgedTool[] {
    return this.listed;
  }
  set(tools: BridgedTool[]): void {
    this.listed = tools;
    for (const listener of this.listeners) listener();
  }
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  start(): void {}
  async ready(): Promise<boolean> {
    return this.listed.length > 0;
  }
  async close(): Promise<void> {}
}

function kthxTool(
  name: string,
  execute: (context: Context) => Promise<string> = async () => 'listed',
): BridgedTool {
  return {
    name,
    description: 'a kthx tool',
    parameters: Type.Object({ app: Type.Optional(Type.String()) }),
    execute: async (_args, _api, context) => ({
      output: [{ type: 'text', text: await execute(context) }],
    }),
  };
}

interface Plan {
  failAfter: number | null;
  seen: number;
  delayMs: number;
  holdCommit: Promise<void> | null;
  holdClose: Promise<void> | null;
}

function faulty(storage: Storage, plan: Plan): Storage {
  return decorated(storage, {
    async commit(
      batches: readonly (readonly StorageWrite[])[],
      receive: Parameters<Storage['commit']>[1],
      context: Context,
    ) {
      if (plan.failAfter !== null && plan.seen++ >= plan.failAfter) {
        throw new Error('the connection to mate-db dropped');
      }
      if (plan.delayMs > 0) await Bun.sleep(plan.delayMs);
      await plan.holdCommit;
      return storage.commit(batches, receive, context);
    },
    async close(context: Context) {
      await plan.holdClose;
      await storage.close(context);
    },
  });
}

function plan(): Plan {
  return {
    failAfter: null,
    seen: 0,
    delayMs: 0,
    holdCommit: null,
    holdClose: null,
  };
}

function failFrom(target: Plan, after: number): void {
  target.failAfter = after;
  target.seen = 0;
}

function answers(model: Faux, text: string, count = 8): void {
  model.script(
    ...Array.from({ length: count }, () => fauxAssistantMessage(text)),
  );
}

describe('a harness that faults', () => {
  test('gives an error, and the next prompt opens a new session, discards the open run and answers', async () => {
    const faults = plan();
    const sessions = sessionsWith((_, storage) => faulty(storage, faults));
    const model = faux();
    answers(model, 'answered');
    const built = build(model, { sessions });
    const { session, row } = await opened(built);
    failFrom(faults, 1);
    const first = await built.brain.prompt(
      session,
      'one',
      new Recorder(),
      ASKER,
    );
    expect(first.stopReason).toBe('error');
    expect(first.error).toBe(
      'Crew lost its session state mid-turn: the connection to mate-db dropped',
    );
    expect(built.metrics.storeFailures).toContain('fault');
    expect(built.log.of('the harness faulted')[0]?.fields?.cause).toBe(
      'the connection to mate-db dropped',
    );

    faults.failAfter = null;
    const sink = new Recorder();
    const second = await built.brain.prompt(session, 'two', sink, ASKER);
    expect(second.stopReason).toBe('end_turn');
    expect(sink.text).toBe('answered');
    expect(sessions.opened).toEqual([row.sessionId, row.sessionId]);
  });

  test('refuses prompts while its close still drains, and opens no second harness', async () => {
    const faults = plan();
    const sessions = sessionsWith((_, storage) => faulty(storage, faults));
    const model = faux();
    answers(model, 'answered');
    const built = build(model, {
      sessions,
      timeouts: { harnessClose: 50 },
    });
    const { session } = await opened(built);
    let drain = () => {};
    faults.holdClose = new Promise<void>((resolve) => {
      drain = resolve;
    });
    failFrom(faults, 0);
    const first = await built.brain.prompt(
      session,
      'one',
      new Recorder(),
      ASKER,
    );
    expect(first.stopReason).toBe('error');

    const refused = await built.brain.prompt(
      session,
      'two',
      new Recorder(),
      ASKER,
    );
    expect(refused).toMatchObject({ stopReason: 'error', error: RECOVERING });
    expect(sessions.opened).toHaveLength(1);

    faults.failAfter = null;
    faults.holdClose = null;
    drain();
    const sink = new Recorder();
    const third = await promptOnceDrained(built, session, 'three', sink);
    expect(third.stopReason).toBe('end_turn');
    expect(sink.text).toBe('answered');
    expect(sessions.opened).toHaveLength(2);
  });

  test('a discard whose abort runs past its deadline waits for idle before the prompt', async () => {
    const faults = plan();
    const sessions = sessionsWith((_, storage) => faulty(storage, faults));
    const model = faux();
    answers(model, 'answered');
    const built = build(model, {
      sessions,
      timeouts: { discard: 400 },
    });
    const { session } = await opened(built);
    failFrom(faults, 1);
    await built.brain.prompt(session, 'one', new Recorder(), ASKER);

    faults.failAfter = null;
    faults.delayMs = 150;
    const sink = new Recorder();
    const second = await built.brain.prompt(session, 'two', sink, ASKER);
    expect(
      built.log.of('the abort ran past its deadline; waiting for the run'),
    ).toHaveLength(1);
    expect(second.stopReason).toBe('end_turn');
    expect(sink.text).toBe('answered');
  });

  test('two in a row set the session aside, and the thread starts afresh', async () => {
    const faults = plan();
    const sessions = sessionsWith((id, storage) =>
      id.includes('~') ? storage : faulty(storage, faults),
    );
    const model = faux();
    answers(model, 'fresh');
    const built = build(model, { sessions });
    const { session, row } = await opened(built);
    failFrom(faults, 0);
    for (const text of ['one', 'two']) {
      const result = await built.brain.prompt(
        session,
        text,
        new Recorder(),
        ASKER,
      );
      expect(result.stopReason).toBe('error');
    }
    const setAside = await built.brain.prompt(
      session,
      'three',
      new Recorder(),
      ASKER,
    );
    expect(setAside).toMatchObject({ stopReason: 'error', reset: true });
    const stored = await built.store.get(row.key);
    expect(stored?.sessionId).toBe(`${row.key}~1`);
    expect(stored?.quarantined).toEqual([row.key]);
    expect(await storageExists(database().sql, row.key)).toBe(true);
    expect((await built.brain.open(row)).resumed).toBe(false);

    const sink = new Recorder();
    const after = await built.brain.prompt(session, 'four', sink, ASKER);
    expect(after.stopReason).toBe('end_turn');
    expect(sink.text).toBe('fresh');
    expect(model.options.at(-1)?.sessionId).toBe(`${row.key}~1`);
  });

  test('a set-aside whose row write fails is not counted toward the hourly limit', async () => {
    const faults = plan();
    const sessions = sessionsWith((id, storage) =>
      id.includes('~') ? storage : faulty(storage, faults),
    );
    const model = faux();
    answers(model, 'fresh');
    const built = build(model, { sessions });
    let rowsDown = false;
    const patch = built.store.patch.bind(built.store);
    built.store.patch = async (key, change) => {
      if (rowsDown) {
        throw Object.assign(new Error('Connection refused'), {
          code: 'ERR_POSTGRES_CONNECTION_REFUSED',
        });
      }
      return patch(key, change);
    };
    const { session, row } = await opened(built);
    failFrom(faults, 0);
    for (const text of ['one', 'two']) {
      await built.brain.prompt(session, text, new Recorder(), ASKER);
    }
    rowsDown = true;
    for (const text of ['a', 'b', 'c']) {
      await expect(
        built.brain.prompt(session, text, new Recorder(), ASKER),
      ).rejects.toBeInstanceOf(BrainUnavailable);
    }
    rowsDown = false;
    faults.failAfter = null;
    const setAside = await built.brain.prompt(
      session,
      'back',
      new Recorder(),
      ASKER,
    );
    expect(setAside).toMatchObject({ stopReason: 'error', reset: true });
    expect((await built.store.get(row.key))?.quarantined).toEqual([row.key]);
    expect(
      built.log.of(
        'too many sessions set aside this hour; refusing to set aside another',
      ),
    ).toEqual([]);
  });
});

describe('a mate-db that stops answering', () => {
  test('faults the turn once the pool has heard nothing for its idle timeout', async () => {
    const proxy = stallingProxy(database().url);
    const sql = new SQL(proxy.url, {
      ...POOL_OPTIONS,
      idleTimeout: 1,
      connectionTimeout: 1,
    });
    const answer = gate();
    const model = faux();
    model.script(async () => {
      await answer.wait;
      return fauxAssistantMessage('streamed into a silent store');
    });
    const built = build(model, {
      sessions: postgresSessions(sql),
      timeouts: { harnessClose: 3_000 },
    });
    try {
      const { session } = await opened(built);
      const running = built.brain.prompt(session, 'hi', new Recorder(), ASKER);
      await Bun.sleep(50);
      proxy.freeze();
      answer.open();
      const started = performance.now();
      const result = await running;
      expect(performance.now() - started).toBeLessThan(5_000);
      expect(result.stopReason).toBe('error');
      expect(result.error).toContain('Crew lost its session state mid-turn');
      expect(built.metrics.storeFailures).toContain('fault');
    } finally {
      proxy.stop();
      await sql.close({ timeout: 0 });
    }
  });
});

const INTERRUPTED = 'was interrupted and may have partially run';

function aborted(context: Context): Promise<void> {
  return new Promise((resolve) => {
    context.abortSignal?.addEventListener('abort', () => resolve(), {
      once: true,
    });
  });
}

function gate() {
  let open = () => {};
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

async function until(check: () => boolean, ms = 5_000): Promise<void> {
  const deadline = performance.now() + ms;
  while (!check()) {
    if (performance.now() > deadline) throw new Error('timed out waiting');
    await Bun.sleep(5);
  }
}

describe('a restart mid-turn', () => {
  test('abandons the turn under SIGTERM, and a new brain resumes it: bash is interrupted and read runs again', async () => {
    const held = gate();
    const model = faux();
    model.script(
      fauxAssistantMessage(
        [
          fauxToolCall('bash', { command: 'sleep 30' }, { id: 'c-bash' }),
          fauxToolCall('read', { path: 'notes.txt' }, { id: 'c-read' }),
        ],
        { stopReason: 'toolUse' },
      ),
    );
    const first = build(model, {
      executor: {
        root,
        hold: (method) => (method === 'openBinaryReader' ? held.wait : null),
      },
    });
    const { session, row } = await opened(first);
    const card = new Recorder();
    const running = first.brain.prompt(session, 'go', card, ASKER);
    const outcome = running.then(
      () => null,
      (error: unknown) => error,
    );
    await until(() =>
      ['exec', 'openBinaryReader'].every((method) =>
        first.executor.calls.some((call) => call.method === method),
      ),
    );
    const drawn = card.updates.length;
    await first.brain.abandon();
    expect(await outcome).toBeInstanceOf(TurnAbandoned);
    expect(card.updates.slice(drawn)).toEqual([]);
    const log = first.executor.log;
    expect(log.indexOf('exec-aborted')).toBeGreaterThanOrEqual(0);
    expect(log.indexOf('exec-aborted')).toBeLessThan(log.indexOf('abandon'));
    expect(log).not.toContain('finish');

    const next = faux();
    next.script(fauxAssistantMessage('picked it back up'));
    const second = build(next);
    const reopened = await second.brain.open(row);
    expect(reopened.interrupted).not.toBeNull();
    const sink = new Recorder();
    const resumed = await second.brain.resume(reopened, sink, ASKER);
    expect(resumed.stopReason).toBe('end_turn');
    expect(sink.text).toBe('picked it back up');
    expect(sink.cards).toContainEqual({
      id: 'c-bash',
      title: '$ sleep 30',
      state: 'error',
      failure: 'interrupted',
      diagnostic:
        'The tool was interrupted and may have partially run. Check its effects before retrying.',
    });
    expect(second.executor.log[0]).toBe('warm');
    const said = await transcript(database().sql, row.sessionId);
    expect(toolText(said, 'c-bash')).toContain(INTERRUPTED);
    expect(toolText(said, 'c-read')).toContain('the notes');
    expect(
      second.executor.calls.filter(
        (call) => call.method === 'openBinaryReader',
      ),
    ).toHaveLength(1);
    held.open();
  });

  for (const how of ['discards it', 'prompts over it']) {
    test(`a thread that ${how} drops the interrupted run, and its tool never runs again`, async () => {
      const held = gate();
      const model = faux();
      model.script(tool('bash', { command: 'echo ran' }, 'c-cut'));
      const first = build(model, {
        executor: {
          root,
          hold: (method) => (method === 'exec' ? held.wait : null),
        },
      });
      const { session, row } = await opened(first);
      const outcome = first.brain
        .prompt(session, 'go', new Recorder(), ASKER)
        .then(
          () => null,
          (error: unknown) => error,
        );
      await until(() => first.executor.calls.some((c) => c.method === 'exec'));
      await first.brain.abandon();
      expect(await outcome).toBeInstanceOf(TurnAbandoned);

      const next = faux();
      next.script(fauxAssistantMessage('a fresh start'));
      const second = build(next);
      const reopened = await second.brain.open(row);
      expect(reopened.interrupted).not.toBeNull();
      if (how === 'discards it') await second.brain.discard(reopened);
      const sink = new Recorder();
      const result = await second.brain.prompt(reopened, 'again', sink, ASKER);
      expect(result.stopReason).toBe('end_turn');
      expect(sink.text).toBe('a fresh start');
      expect(second.executor.calls.filter((c) => c.method === 'exec')).toEqual(
        [],
      );
      expect(second.log.of('the run could not be aborted')).toEqual([]);
      held.open();
    });
  }

  for (const point of ['tool start', 'after the tool ended', 'mid-stream']) {
    test(`a crash at ${point} resumes to the answer`, async () => {
      const held = gate();
      const model = faux(
        'faux-new',
        'off',
        point === 'mid-stream' ? 200 : undefined,
      );
      const steps: FauxResponseStep[] = [
        tool('bash', { command: 'echo ran' }, 'c-point'),
      ];
      if (point === 'after the tool ended') {
        steps.push(async () => {
          await held.wait;
          return fauxAssistantMessage('never seen');
        });
      } else {
        steps.push(fauxAssistantMessage('never seen'));
      }
      if (point === 'mid-stream') {
        model.script(async () => {
          await Bun.sleep(1);
          return fauxAssistantMessage(`${'streaming words '.repeat(200)}`);
        });
      } else {
        model.script(...steps);
      }
      const first = build(model, {
        executor: {
          root,
          hold: (method) =>
            point === 'tool start' && method === 'exec' ? held.wait : null,
        },
        timeouts: { abandonClose: 100 },
      });
      const { session, row } = await opened(first);
      const sink = new Recorder();
      const outcome = first.brain.prompt(session, 'go', sink, ASKER).then(
        () => null,
        (error: unknown) => error,
      );
      if (point === 'tool start') {
        await until(() =>
          first.executor.calls.some((c) => c.method === 'exec'),
        );
      } else if (point === 'after the tool ended') {
        await until(() => sink.cards.some((card) => card.state === 'complete'));
        await Bun.sleep(20);
      } else {
        await until(() => sink.text.length > 0);
      }
      await first.brain.abandon();
      expect(await outcome).toBeInstanceOf(TurnAbandoned);

      const next = faux();
      answers(next, 'the answer');
      const second = build(next);
      const reopened = await second.brain.open(row);
      expect(reopened.interrupted).not.toBeNull();
      const resumed = new Recorder();
      const result = await second.brain.resume(reopened, resumed, ASKER);
      expect(result.stopReason).toBe('end_turn');
      expect(resumed.text).toContain('the answer');
      held.open();
    });
  }

  for (const bridge of ['a bridge that lists nothing', 'no bridge'] as const) {
    test(`a run cut off while a kthx tool was active resumes with ${bridge}, and the tool answers that kthx is unreachable`, async () => {
      const held = gate();
      const called = gate();
      const model = faux();
      model.script(tool('kthx_x', { app: 'a' }, 'c-kthx'));
      const first = build(model, {
        mcp: new FakeBridge([
          kthxTool('kthx_x', async (context) => {
            called.open();
            await Promise.race([held.wait, aborted(context)]);
            return 'too late';
          }),
        ]),
      });
      const { session, row } = await opened(first);
      const outcome = first.brain
        .prompt(session, 'deploy', new Recorder(), ASKER)
        .then(
          () => null,
          (error: unknown) => error,
        );
      await called.wait;
      await first.brain.abandon();
      expect(await outcome).toBeInstanceOf(TurnAbandoned);

      const next = faux();
      next.script(
        tool('kthx_x', { app: 'a' }, 'c-again'),
        fauxAssistantMessage('kthx is down, try later'),
      );
      const second = build(next, {
        mcp: bridge === 'no bridge' ? null : new FakeBridge([]),
        timeouts: { mcpBootWait: 10 },
      });
      const reopened = await second.brain.open(row);
      expect(reopened.interrupted).not.toBeNull();
      const sink = new Recorder();
      const result = await second.brain.resume(reopened, sink, ASKER);
      expect(result.stopReason).toBe('end_turn');
      expect(sink.text).toBe('kthx is down, try later');
      const said = await transcript(database().sql, row.sessionId);
      expect(toolText(said, 'c-kthx')).toContain(INTERRUPTED);
      expect(toolText(said, 'c-again')).toContain(
        'Tool kthx_x is not available',
      );
      held.open();
    });
  }
});

describe('a sandbox that went away between turns', () => {
  test('is told to the model once, at the start of the next prompt', async () => {
    const inputs: string[] = [];
    const model = faux();
    const record: FauxResponseStep = (context) => {
      const user = [...context.messages]
        .reverse()
        .find((message) => message.role === 'user');
      const content = user?.content;
      inputs.push(
        typeof content === 'string'
          ? content
          : (content ?? []).map((b) => ('text' in b ? b.text : '')).join(''),
      );
      return fauxAssistantMessage('ok');
    };
    model.script(tool('bash', { command: 'true' }), record, record, record);
    const built = build(model);
    const { session, row } = await opened(built);
    await built.brain.prompt(session, 'use a tool', new Recorder(), ASKER);
    await built.brain.release(row.ref, 'quiet');
    expect((await built.store.get(row.key))?.workspaceReset).toBe('quiet');

    const reopened = await built.brain.open(
      await built.store.open(row.ref, 'operator'),
    );
    await built.brain.prompt(reopened, 'next', new Recorder(), ASKER);
    await built.brain.prompt(reopened, 'and next', new Recorder(), ASKER);
    expect(inputs.at(-2)).toBe(`${resetNote('quiet')}\n\nnext`);
    expect(inputs.at(-1)).toBe('and next');
    expect((await built.store.get(row.key))?.workspaceReset).toBeNull();
  });
});

describe('putting threads away', () => {
  test('forget deletes the current session and every quarantined one', async () => {
    const built = build(faux());
    const ref = thread();
    const row = await built.store.open(ref, 'operator');
    const { sql } = database();
    for (const id of [row.key, `${row.key}~1`]) {
      await (await openStorage(sql, id)).close(ctx);
    }
    await built.store.patch(row.key, {
      sessionId: `${row.key}~1`,
      quarantined: [row.key],
    });
    await built.brain.open((await built.store.get(row.key)) as ThreadRow);
    await built.brain.forget(ref);
    expect(await storageExists(sql, row.key)).toBe(false);
    expect(await storageExists(sql, `${row.key}~1`)).toBe(false);
    expect(built.executor.released).toEqual([
      { key: threadKey(ref), reason: 'thread-deleted' },
    ]);
  });

  test('retention deletes old closed threads, but not one reopened meanwhile or one still open here', async () => {
    const { sql } = database();
    const clock = new FakeClock();
    const rows = new PostgresThreadStore(sql, clock);
    let reply: ThreadRef | null = null;
    const store = Object.assign(Object.create(rows) as PostgresThreadStore, {
      closedBefore: async (
        before: number,
        limit: number,
        profiles: readonly string[],
      ) => {
        const found = await rows.closedBefore(before, limit, profiles);
        if (reply) await rows.open(reply, 'operator');
        return found;
      },
    });
    const built = build(faux(), { store, clock });
    const old = await rows.open(thread(), 'operator');
    const reopened = await rows.open(thread(), 'operator');
    const live = await rows.open(thread(), 'operator');
    for (const row of [old, reopened, live]) {
      await (await openStorage(sql, row.sessionId)).close(ctx);
    }
    await built.brain.open(live);
    for (const row of [old, reopened, live]) {
      await rows.patch(row.key, { state: 'closed' });
    }
    reply = reopened.ref;
    await clock.advance(20 * 86_400_000);

    await built.brain.sweep(clock.now() - 14 * 86_400_000);
    expect(await rows.get(old.key)).toBeUndefined();
    expect(await storageExists(sql, old.sessionId)).toBe(false);
    expect((await rows.get(reopened.key))?.state).toBe('open');
    expect(await storageExists(sql, reopened.sessionId)).toBe(true);
    expect(await rows.get(live.key)).toBeDefined();
    expect(await storageExists(sql, live.sessionId)).toBe(true);
  });
});

describe('profiles', () => {
  function heard(messages: readonly Message[]) {
    let systemPrompt: string | undefined;
    const tools = new Set<string>();
    for (const message of messages) {
      if (message.role !== 'system') continue;
      systemPrompt = message.sections?.mate ?? systemPrompt;
      for (const tool of message.toolsAdded ?? []) tools.add(tool.name);
      for (const tool of message.toolsRemoved ?? []) tools.delete(tool.name);
    }
    return { systemPrompt, tools: [...tools].sort() };
  }

  function seen(model: Faux, text = 'ok', count = 4) {
    const asked: ReturnType<typeof heard>[] = [];
    model.script(
      ...Array.from(
        { length: count },
        (): FauxResponseStep => (context) => {
          asked.push(heard(context.messages));
          return fauxAssistantMessage(text);
        },
      ),
    );
    return asked;
  }

  const BASE = ['bash', 'edit', 'read', 'write'];
  const INVESTIGATOR_ORCHESTRATION = [HANDOFF_TOOL, ...SUBAGENT_TOOLS];
  const OPERATOR_ORCHESTRATION = [
    HANDOFF_TOOL,
    ...SUBAGENT_TOOLS,
    WORKTREE_TOOL,
  ];

  test('an investigator lists the base tools and weather only, before and after the listing changes', async () => {
    const model = faux();
    const asked = seen(model);
    const mcp = new FakeBridge([kthxTool('kthx_x'), kthxTool('weather_y')]);
    const built = build(model, { mcp });
    const { session } = await opened(built, thread(), 'investigator');
    await built.brain.prompt(session, 'look', new Recorder(), ASKER);
    expect(asked[0]?.tools).toEqual(
      [...BASE, ...INVESTIGATOR_ORCHESTRATION, 'weather_y'].sort(),
    );

    mcp.set([kthxTool('kthx_x'), kthxTool('kthx_z'), kthxTool('weather_w')]);
    await built.brain.prompt(session, 'again', new Recorder(), ASKER);
    expect(asked[1]?.tools).toEqual(
      [...BASE, ...INVESTIGATOR_ORCHESTRATION, 'weather_w'].sort(),
    );
  });

  function promptSource() {
    return loadPromptSource({
      root: fileURLToPath(new URL('../../../', import.meta.url)),
      workspace: root,
      checkoutRef: 'main',
      configured: {
        github: false,
        vault: false,
        kube: { admin: false, reader: false },
      },
      log: silentLog,
    });
  }
  test('only direct personal web turns can read private memory and live sharing revokes it', async () => {
    const model = faux();
    const profiles = new Map(profilesFor(model.setup));
    const operator = profiles.get('operator')!;
    const profile = {
      ...operator.profile,
      id: 'personal',
      personalChat: true as const,
    };
    profiles.set('personal', {
      ...operator,
      profile,
      prompts: (await promptSource()).forProfile(profile),
    });
    const members = new MemoryMemberStore();
    const reads: string[] = [];
    const built = build(model, {
      profiles,
      members,
      activePerson: (_, id) => id,
      resolvePerson: () => ({ id: 'u1', name: 'Jo', profile: 'personal' }),
      scopedMemory: {
        read: async (key) => {
          reads.push(`${key.scope}:${key.id}`);
          return 'Rosemary garden';
        },
      },
    });
    const ref: ThreadRef = { ...thread(), channel: 'web' };
    await built.store.create(ref, 'personal', 'u1');
    const { session, row } = await opened(built, ref, 'personal');
    const seenTurns = seen(model);
    const run = (direct: boolean) =>
      built.brain.prompt(session, 'Hello', new Recorder(), {
        ...ASKER,
        ...(direct ? { directPersonal: true as const } : {}),
      });
    await run(false);
    expect(reads).toHaveLength(0);
    await run(true);
    expect(reads).toEqual(['user:u1']);
    await members.upsert({
      threadKey: row.key,
      personId: 'guest',
      role: 'viewer',
      addedBy: 'u1',
    });
    await run(true);
    expect(reads).toHaveLength(1);
    await members.remove(row.key, 'guest');
    await built.store.patch(row.key, { visibility: 'household' });
    await run(true);
    expect(reads).toHaveLength(1);
    expect(
      seenTurns.map((turn) => !!turn.systemPrompt?.includes('Rosemary garden')),
    ).toEqual([false, true, false, false]);
    await built.brain.forget(ref);
  });

  test('Crew provisioning requires a direct owner turn and rechecks membership and the operator tool grant', async () => {
    const model = faux();
    const profiles = new Map(profilesFor(model.setup));
    const operator = profiles.get('operator')!;
    const grant = 'kthx_crewSaveAgent';
    profiles.set('lab-operator', {
      ...operator,
      profile: {
        ...operator.profile,
        id: 'lab-operator',
        personalChat: true,
        tools: { ...operator.profile.tools, mcp: [grant] },
      },
    });
    let writes = 0;
    const access = {
      person: {
        id: 'u1',
        ownerLogin: 'jo@example.test',
        profile: 'lab-operator',
      },
      admin: {
        crewOperator: () => 'lab-operator',
        isAdmin: () => true,
        isSuperAdmin: () => true,
        canManageAgents: () => true,
        saveScopedAgent: async () => {
          writes++;
        },
      },
    } as unknown as CrewAccess;
    const members = new MemoryMemberStore();
    const built = build(model, {
      profiles,
      members,
      activePerson: (_, id) => id,
      resolvePerson: () => ({ ...access.person, name: 'Jo', dailyTurns: 10 }),
      crewAccess: () => access,
    });
    const ref: ThreadRef = { ...thread(), channel: 'web' };
    await built.store.create(ref, 'lab-operator', 'u1');
    const { session, row } = await opened(built, ref, 'lab-operator');
    const call = async (id: string, human = true) => {
      model.script(
        tool(grant, { id: 'notes', settings: { prompt: 'Hi' } }, id),
        fauxAssistantMessage('done'),
      );
      await built.brain.prompt(session, 'save', new Recorder(), {
        ...ASKER,
        requester: 'Jo',
        ...(human ? { crewOwner: true } : {}),
      });
    };
    await call('wake', false);
    expect(writes).toBe(0);
    await call('direct');
    expect(writes).toBe(1);
    await members.upsert({
      threadKey: row.key,
      personId: 'guest',
      role: 'viewer',
      addedBy: 'u1',
    });
    await call('shared');
    expect(writes).toBe(1);
    await members.remove(row.key, 'guest');
    profiles.set('lab-operator', {
      ...operator,
      profile: {
        ...operator.profile,
        id: 'lab-operator',
        personalChat: true,
        tools: { ...operator.profile.tools, mcp: [] },
      },
    });
    await call('revoked');
    expect(writes).toBe(1);
  });
  test('radio checks the private owner turn, live grant and exact studio principal', async () => {
    const model = faux();
    const profiles = new Map(profilesFor(model.setup));
    const id = 'disco-studio';
    const { CHAT_ONLY } = await import('../src/profiles.ts');
    const studio = {
      ...profiles.get('short')!,
      profile: { ...CHAT_ONLY, id, radio: true, privateSiteTools: [] },
    };
    profiles.set(id, studio);
    let scoped = true;
    const access = {
      person: {
        id: 'u1',
        ownerLogin: 'owner@example.test',
        profile: 'operator',
      },
      admin: {
        canManageAgents: () => true,
        isSuperAdmin: () => true,
        isScopedAgent: () => scoped,
        scopedOptions: () => ({ tools: ['radio_folly'] }),
      },
    } as unknown as CrewAccess;
    let count = 0;
    const built = build(model, {
      profiles,
      members: new MemoryMemberStore(),
      crewAccess: () => access,
      radio: {
        publishingTool: () => {
          throw Error('Unexpected direct publishing');
        },
        tool: (authorize) => ({
          name: 'radio_folly',
          description: 'test',
          parameters: { type: 'object', properties: {} } as never,
          execute: async () => {
            if (await authorize()) count++;
            return { output: [{ type: 'text', text: 'ok' }] };
          },
        }),
      },
    });
    const ref: ThreadRef = { ...thread(), channel: 'web' };
    await built.store.create(ref, id, 'u1');
    const { session } = await opened(built, ref, id);
    const run = async (key: string) => {
      model.script(tool('radio_folly', {}, key), fauxAssistantMessage('done'));
      await built.brain.prompt(session, 'program', new Recorder(), {
        ...ASKER,
        ...(key === 'alias' ? {} : { crewOwner: true }),
        ...(key === 'other'
          ? {
              turnContext: {
                identity: {
                  kind: 'agent' as const,
                  email: 'wrong@example.test',
                  agentId: id,
                  displayName: id,
                },
              },
            }
          : {}),
      });
    };
    await run('alias');
    await run('other');
    expect(count).toBe(0);
    await run('one');
    expect(count).toBe(1);
    scoped = false;
    await run('revoked');
    expect(count).toBe(1);
  });
  test('Disco can program from a shared chat only with the active publishing grant', async () => {
    const model = faux();
    const profiles = new Map(profilesFor(model.setup));
    const id = 'disco-studio';
    const registry = new AgentRegistry([], null);
    const roster = initialRoster();
    roster.entries[id] = {
      capabilities: scopedCapabilities(),
      definition: {
        prompt: '',
        setup: '',
        skills: [],
        tools: ['site_read_files', 'site_write_files'],
        repositories: [{ name: 'example/studio', access: 'read-write' }],
        radioPublishing: true,
      },
    };
    registry.loadRoster(roster);
    const profile = registry.profiles.get(id)!;
    profiles.set(id, { ...profiles.get('short')!, profile });
    const access = {
      person: {
        id: 'u2',
        profile: 'operator',
        agentAccess: { all: false, ids: [id] },
      },
      admin: {},
    } as unknown as CrewAccess;
    const checks: boolean[] = [];
    const built = build(model, {
      profiles,
      activePerson: (_, id) => id,
      resolvePerson: () => access.person,
      crewAccess: () => access,
      radio: {
        tool: () => {
          throw Error('Unexpected approval tool');
        },
        publishingTool: (guard) => ({
          name: 'radio_folly',
          description: 'test',
          parameters: { type: 'object', properties: {} } as never,
          execute: async (_, api) => {
            const allowed = guard(api.conversationId);
            checks.push(await allowed());
            profiles.set(id, {
              ...profiles.get(id)!,
              profile: { ...profile, radioPublishing: undefined },
            });
            checks.push(await allowed());
            return { output: [{ type: 'text', text: 'ok' }] };
          },
        }),
      },
    });
    const ref = { ...thread(), channel: 'web' as const };
    await built.store.create(ref, id, 'u1', null, { visibility: 'household' });
    const { session } = await opened(built, ref, id);
    model.script(tool('radio_folly', {}), fauxAssistantMessage('done'));
    const result = await built.brain.prompt(
      session,
      'program',
      new Recorder(),
      { ...ASKER, asker: 'u2' },
    );
    expect(result.stopReason).toBe('end_turn');
    expect(checks).toEqual([true, false]);
  });
  test('scoped file tools run as the agent only for a direct owner and recheck tool revocation', async () => {
    const model = faux();
    const profiles = new Map(profilesFor(model.setup));
    const scoped = {
      ...profiles.get('short')!,
      profile: {
        ...SHORT,
        grants: { ...SHORT.grants, kthxSites: false },
        privateSiteTools: ['site_read_files', 'site_write_files'],
      },
    };
    profiles.set('short', scoped);
    const seenSites: string[] = [];
    const access = {
      person: {
        id: 'u1',
        ownerLogin: 'owner@example.test',
        profile: 'operator',
      },
      admin: {
        canManageAgents: () => true,
        isSuperAdmin: () => true,
        scopedOptions: () => ({
          tools: ['site_read_files', 'site_write_files'],
        }),
      },
    } as unknown as CrewAccess;
    const built = build(model, {
      profiles,
      members: new MemoryMemberStore(),
      crewAccess: () => access,
      personLogin: () => 'owner@example.test',
      kthxSites: {
        writeFiles: async (caller: { ownerLogin: string }, site: string) => {
          seenSites.push(`${caller.ownerLogin}:${site}`);
          return { uploaded: [] };
        },
        readFiles: async (_: unknown, site: string) => {
          seenSites.push(site);
          return { files: [] };
        },
      } as unknown as PiBrainDeps['kthxSites'],
    });
    const ref: ThreadRef = { ...thread(), channel: 'web' };
    await built.store.create(ref, 'short', 'u1');
    const { session } = await opened(built, ref, 'short');
    const asked = seen(model);
    const run = async (id: string) => {
      model.script(
        tool('site_read_files', { site: 'radio' }, id),
        tool(
          'site_write_files',
          { site: 'radio', files: [{ path: 'index.html', content: 'test' }] },
          `write-${id}`,
        ),
        fauxAssistantMessage('done'),
      );
      const result = await built.brain.prompt(session, 'read', new Recorder(), {
        ...ASKER,
        ...(id === 'alias' ? {} : { crewOwner: true }),
        ...(id === 'mismatch'
          ? {
              turnContext: {
                identity: {
                  kind: 'agent' as const,
                  email: 'wrong@example.test',
                  agentId: 'short',
                  displayName: 'short',
                },
              },
            }
          : {}),
      });
      expect(result.stopReason).toBe('end_turn');
    };
    const initial = await built.brain.prompt(
      session,
      'check',
      new Recorder(),
      ASKER,
    );
    expect(initial.stopReason).toBe('end_turn');
    expect(asked[0]?.tools).toContain('site_read_files');
    expect(asked[0]?.tools).not.toContain('site_create');
    expect(asked[0]?.tools).toContain('site_write_files');
    expect(asked[0]?.tools).not.toContain('site_export_wav');
    expect(asked[0]?.tools).not.toContain('radio_reload_ui');
    await run('alias');
    await run('mismatch');
    expect(seenSites).toEqual([]);
    await run('one');
    expect(seenSites).toEqual(['radio', 'short-agent@kthx.dev:radio']);
    profiles.set('short', {
      ...scoped,
      profile: { ...scoped.profile, privateSiteTools: [] },
    });
    await run('two');
    expect(seenSites).toEqual(['radio', 'short-agent@kthx.dev:radio']);
  });
  test('terminal grants follow the active agent in a shared chat and are rechecked before dialing', async () => {
    const model = faux();
    const profiles = new Map(profilesFor(model.setup));
    const host = 'homepi4.example.ts.net';
    const id = 'short';
    const entry = {
      ...profiles.get(id)!,
      profile: {
        ...SHORT,
        terminalHosts: [{ host, access: 'diagnostics' as const }],
      },
    };
    profiles.set(id, entry);
    const person = {
      id: 'u2',
      profile: 'operator',
      agentAccess: { ids: [id], all: false },
    };
    const members = new MemoryMemberStore();
    const calls: string[] = [];
    let enabled = true;
    const built = build(model, {
      profiles,
      members,
      activePerson: (_, id) => id,
      crewAccess: () => ({ person, admin: {} }) as unknown as CrewAccess,
      terminalTargets: () => (enabled ? [host] : []),
      terminalDial: (target, proxy) => {
        calls.push(`${proxy}:${target}`);
        throw Error('fixture');
      },
    });
    const ref = { ...thread(), channel: 'web' as const };
    await built.store.create(ref, id, 'u1', null, { visibility: 'household' });
    const { session } = await opened(built, ref, id);
    const run = async (step: string) => {
      model.script(
        tool(
          'agent_terminal',
          { host: 'homepi4', action: 'diagnostics' },
          step,
        ),
        fauxAssistantMessage('done'),
      );
      await built.brain.prompt(session, 'check', new Recorder(), {
        ...ASKER,
        asker: 'u2',
        turnContext: {
          identity: {
            kind: 'agent',
            agentId: id,
            displayName: id,
            email:
              step === 'mismatch'
                ? 'other@example.test'
                : 'short-agent@kthx.dev',
          },
        },
      });
    };
    await run('mismatch');
    expect(calls).toEqual([]);
    await run('shared');
    expect(calls).toEqual([`crew-rex:${host}`]);
    person.agentAccess.ids = [];
    await run('user-revoked');
    person.agentAccess.ids = [id];
    enabled = false;
    await run('disabled');
    enabled = true;
    profiles.set(id, {
      ...entry,
      profile: { ...entry.profile, terminalHosts: [] },
    });
    await run('removed');
    expect(calls).toHaveLength(1);
  });
  test.each(['private', 'schedule', 'shared', 'member', 'kiosk'])(
    'host action: %s',
    async (scenario) => {
      const kiosk = scenario === 'kiosk';
      const shared = scenario === 'shared' || kiosk;
      const schedule = scenario === 'schedule';
      const admin = scenario !== 'member' && !kiosk;
      const model = faux();
      const profiles = new Map(profilesFor(model.setup));
      const host = 'homepi4.example.ts.net';
      const id = kiosk ? 'disco-studio' : 'short';
      profiles.set(id, {
        ...profiles.get('short')!,
        profile: {
          ...SHORT,
          id,
          terminalHosts: [{ host, access: kiosk ? 'kiosk' : 'shell' }],
        },
      });
      const person = {
        id: 'u1',
        profile: 'operator',
        name: 'member',
        agentAccess: { all: admin, ids: [id] },
      };
      const access = {
        person,
        admin: { isSuperAdmin: () => admin, canManageAgents: () => admin },
      } as unknown as CrewAccess;
      const calls: string[] = [];
      const built = build(model, {
        profiles,
        members: new MemoryMemberStore(),
        activePerson: (_, id) => id,
        resolvePerson: () => access.person,
        crewAccess: () => access,
        terminalTargets: () => [host],
        terminalDial: (target, proxy) => {
          calls.push(`${proxy}:${target}`);
          throw Error('fixture');
        },
      });
      const ref = { ...thread(), channel: 'web' as const };
      if (schedule)
        await built.store.open(ref, id, 'u1', {
          id: 'daily',
          slug: 'daily',
          title: 'Daily',
        });
      else
        await built.store.create(ref, id, 'u1', null, {
          visibility: shared ? 'household' : 'private',
        });
      const { session } = await opened(built, ref, id);
      model.script(
        kiosk
          ? tool('radio_reload_ui', {})
          : tool('agent_terminal', {
              host: 'homepi4',
              action: 'shell',
              command: 'true',
            }),
        fauxAssistantMessage('done'),
      );
      await built.brain.prompt(session, 'check', new Recorder(), ASKER);
      expect(calls).toEqual(
        (!shared && admin) || kiosk ? [`crew-rex:${host}`] : [],
      );
    },
  );
  test('private inspection matches the tools in a non-editable studio turn and reads only site roles', async () => {
    const model = faux();
    const profiles = new Map(profilesFor(model.setup));
    const id = 'disco-studio';
    const verify = 'kthx_crewVerifyAgent';
    const host = 'homepi4.example.ts.net';
    const files = ['site_read_files', 'site_write_files'];
    const registry = new AgentRegistry([], null);
    const roster = initialRoster();
    roster.entries[id] = {
      capabilities: scopedCapabilities(),
      definition: {
        prompt: 'private instructions',
        setup: '',
        skills: [],
        tools: files,
        repositories: [{ name: 'example/studio', access: 'read-write' }],
        terminalHosts: [{ host, access: 'radio' }],
        radioPublishing: true,
      },
    };
    registry.loadRoster(roster);
    const studio = registry.profiles.get(id)!;
    profiles.set(id, { ...profiles.get('short')!, profile: studio });
    const operator = profiles.get('operator')!;
    profiles.set('operator', {
      ...operator,
      profile: { ...operator.profile, personalChat: true },
    });
    const access = {
      profiles: new Map([[id, studio]]),
      person: {
        id: 'u1',
        profile: 'operator',
        ownerLogin: 'owner@example.test',
        agentAccess: { all: true, ids: [] },
      },
      admin: {
        canManageAgents: () => true,
        isSuperAdmin: () => true,
        isAdmin: () => true,
        crewOperator: () => 'operator',
        isScopedAgent: () => false,
        scopedOptions: () => ({ tools: files }),
      },
    } as unknown as CrewAccess;
    const lookups: unknown[] = [];
    const built = build(model, {
      profiles,
      members: new MemoryMemberStore(),
      terminalTargets: () => [host],
      activePerson: (_, id) => id,
      resolvePerson: () => access.person,
      crewAccess: () => access,
      personLogin: () => 'owner@example.test',
      radio: {
        tool: () => {
          throw Error('unexpected approval tool');
        },
        publishingTool: () => ({
          name: 'radio_folly',
          description: 'test',
          parameters: Type.Object({}),
          execute: async () => ({ output: [] }),
        }),
      },
      kthxSites: {
        listSites: async (caller: unknown, scope: string) => {
          lookups.push({ caller, scope });
          return {
            items: [
              { name: 'radio-folly', role: 'editor', owner: 'private owner' },
            ],
            next: null,
          };
        },
      } as unknown as PiBrainDeps['kthxSites'],
    });
    const ref: ThreadRef = { ...thread(), channel: 'web' };
    await built.store.create(ref, 'operator', 'u1');
    const { session } = await opened(built, ref);
    const sink = new Recorder();
    model.script(tool(verify, { id, site: 'radio-folly' }), (ctx) =>
      fauxAssistantMessage(toolText(ctx.messages, `call-${verify}`)),
    );
    await built.brain.prompt(session, 'verify', sink, {
      ...ASKER,
      crewOwner: true,
    });
    expect(lookups).toEqual([
      {
        caller: {
          ownerLogin: 'disco-studio-agent@kthx.dev',
          principalKind: 'agent',
          role: 'member',
        },
        scope: 'accessible',
      },
    ]);
    expect(sink.text).not.toContain('private instructions');
    expect(sink.text).not.toContain('private owner');
    const report = JSON.parse(sink.text);
    expect(report).toMatchObject({
      id,
      editable: false,
      identity: 'disco-studio-agent@kthx.dev',
      siteRole: 'editor',
      radio: 'direct',
    });
    expect(report.privateWebTools).toContain('radio_reload_ui');
    expect(report.privateWebTools).toContain('radio_playback');
    expect(report.privateWebTools).toContain('radio_folly');
    expect(report.privateWebTools).toContain('site_write_files');
    expect(report.privateWebTools).not.toContain('rex_run');
    const chat: ThreadRef = { ...thread(), channel: 'web' };
    await built.store.create(chat, id, 'u1');
    const actual = await opened(built, chat, id);
    const asked = seen(model);
    await built.brain.prompt(actual.session, 'check', new Recorder(), {
      ...ASKER,
      crewOwner: true,
    });
    expect(report.privateWebTools.sort()).toEqual(asked[0]?.tools);
  });
  const workspaces = ['empty', 'repository'];
  test.each(workspaces)('Disco: %s workspace', async (workspace) => {
    const withRepo = workspace === 'repository';
    const model = faux();
    const profiles = new Map(profilesFor(model.setup));
    const id = 'disco-studio';
    const tools = ['site_read_files', 'site_write_files'];
    const registry = new AgentRegistry([], null);
    const roster = initialRoster();
    roster.entries[id] = {
      capabilities: scopedCapabilities(),
      definition: {
        prompt: '',
        setup: '',
        skills: [],
        tools,
        repositories: withRepo
          ? [{ name: 'example/studio', access: 'read-write' }]
          : [],
      },
    };
    registry.loadRoster(roster);
    const profile = registry.profiles.get(id)!;
    expect(profile.grants.github).toBe(false);
    expect(profile.githubPolicy?.mode).toBe(withRepo ? 'selected' : 'none');
    profiles.set(id, { ...profiles.get('short')!, profile });
    const access = {
      person: {
        id: 'u1',
        ownerLogin: 'owner@example.test',
        profile: 'operator',
      },
      admin: {
        canManageAgents: () => true,
        isSuperAdmin: () => true,
        isScopedAgent: (agent: string) => agent === id && !withRepo,
        scopedOptions: () => ({ tools }),
      },
    } as unknown as CrewAccess;
    const members = new MemoryMemberStore();
    let reads = 0;
    const built = build(model, {
      profiles,
      members,
      crewAccess: () => access,
      personLogin: () => 'owner@example.test',
      kthxSites: {
        readFiles: async () => {
          reads++;
          return {
            name: 'radio-folly',
            generation: '1',
            canWrite: true,
            visibility: 'household',
            files: [{}],
          };
        },
      } as unknown as PiBrainDeps['kthxSites'],
    });
    const ref: ThreadRef = { ...thread(), channel: 'web' };
    await built.store.create(ref, id, 'u1');
    const { session } = await opened(built, ref, id);
    const asked = seen(model);
    await built.brain.prompt(session, 'check', new Recorder(), ASKER);
    expect(asked[0]?.tools).toContain('site_export_wav');
    expect(asked[0]?.tools).not.toContain('radio_reload_ui');
    expect(asked[0]?.tools).not.toContain('rex_run');
    expect(asked[0]?.tools).not.toContain('bash');
    for (const step of ['alias', 'owner', 'shared', 'revoked']) {
      if (step === 'shared')
        await members.upsert({
          threadKey: threadKey(ref),
          personId: 'u2',
          role: 'viewer',
          addedBy: 'u1',
        });
      if (step === 'revoked') await members.remove(threadKey(ref), 'u2');
      if (step === 'revoked')
        profiles.set(id, {
          ...profiles.get(id)!,
          profile: { ...profile, privateSiteTools: [] },
        });
      model.script(
        tool(
          'site_export_wav',
          { source: 'preview', worker: 'mix.js', filename: 'vol2/name.wav' },
          `export-${step}`,
        ),
        fauxAssistantMessage('done'),
      );
      await built.brain.prompt(session, 'check', new Recorder(), {
        ...ASKER,
        ...(step === 'alias' ? {} : { crewOwner: true }),
      });
      expect(reads).toBe(step === 'alias' ? 0 : 1);
    }
  });
  test('audio import composes the scoped write and status grants and rechecks both before lookup', async () => {
    const model = faux();
    const profiles = new Map(profilesFor(model.setup));
    const status = 'elevenlabs_creative_get_flow_run_status';
    const write = 'site_write_files';
    const profile = {
      ...SHORT,
      grants: { ...SHORT.grants, kthxSites: false },
      privateSiteTools: [write],
      privateMcp: [status],
    };
    profiles.set('short', { ...profiles.get('short')!, profile });
    const calls: string[] = [];
    const lookup = kthxTool(status, async () => {
      calls.push('lookup');
      return '{}';
    });
    let connected = true;
    const mcp = Object.assign(new FakeBridge(), {
      ownerTools: () => (connected ? [lookup] : []),
    });
    let revoke = '';
    const access = {
      person: {
        id: 'u1',
        ownerLogin: 'owner@example.test',
        profile: 'operator',
      },
      admin: {
        canManageAgents: () => true,
        isSuperAdmin: () => true,
        scopedOptions: () => ({ tools: [status, write] }),
      },
    } as unknown as CrewAccess;
    const built = build(model, {
      profiles,
      mcp,
      members: new MemoryMemberStore(),
      crewAccess: () => access,
      personLogin: () => 'owner@example.test',
      kthxSites: {
        readFiles: async () => {
          calls.push('read');
          if (revoke === 'connector') connected = false;
          if (revoke === 'write')
            profiles.set('short', {
              ...profiles.get('short')!,
              profile: { ...profile, privateSiteTools: [] },
            });
          return { name: 'test', generation: '1', canWrite: true, files: [] };
        },
        importAudio: async () => {
          calls.push('write');
        },
      } as unknown as PiBrainDeps['kthxSites'],
    });
    const ref: ThreadRef = { ...thread(), channel: 'web' };
    await built.store.create(ref, 'short', 'u1');
    const { session } = await opened(built, ref, 'short');
    const asked = seen(model);
    await built.brain.prompt(session, 'check', new Recorder(), ASKER);
    expect(asked[0]?.tools).toContain('site_import_audio');
    expect(asked[0]?.tools).not.toContain('site_export_wav');
    expect(asked[0]?.tools).not.toContain('radio_reload_ui');
    for (const step of ['alias', 'ok', 'connector', 'write']) {
      connected = true;
      revoke = step;
      model.script(
        tool(
          'site_import_audio',
          {
            site: 'test',
            filename: 'clip.mp3',
            flow_id: 'flow',
            session_id: 'session',
            generation_id: 'take',
          },
          step,
        ),
        fauxAssistantMessage('done'),
      );
      await built.brain.prompt(session, 'import', new Recorder(), {
        ...ASKER,
        ...(step === 'alias' ? {} : { crewOwner: true }),
      });
      expect(calls.splice(0)).toEqual(
        step === 'alias' ? [] : step === 'ok' ? ['read', 'lookup'] : ['read'],
      );
    }
  });
  test('scoped Flow tools require a private direct owner turn and a live approval', async () => {
    const model = faux();
    const name = 'elevenlabs_creative_generate_in_flow';
    const helper = 'elevenlabs_creative_get_flow_node_types';
    const id = 'disco-studio';
    const profiles = new Map(profilesFor(model.setup));
    const { CHAT_ONLY } = await import('../src/profiles.ts');
    profiles.set(id, {
      ...profiles.get('short')!,
      profile: {
        ...CHAT_ONLY,
        id,
        privateSiteTools: [],
        privateMcp: [name, helper],
      },
    });
    let calls = 0;
    let enabled = true;
    let helpers = false;
    const discover = kthxTool(helper);
    const flow = kthxTool(name, async () => {
      calls++;
      return 'ok';
    });
    const mcp = Object.assign(new FakeBridge(), {
      ownerTools: () => [
        flow,
        discover,
        kthxTool('elevenlabs_account_get_usage'),
      ],
    });
    const access = {
      person: {
        id: 'u1',
        ownerLogin: 'owner@example.test',
        profile: 'operator',
      },
      admin: {
        canManageAgents: () => true,
        isSuperAdmin: () => true,
        scopedOptions: () => ({
          tools: enabled ? [name, ...(helpers ? [helper] : [])] : [],
        }),
      },
    } as unknown as CrewAccess;
    const built = build(model, {
      profiles,
      mcp,
      members: new MemoryMemberStore(),
      crewAccess: () => access,
    });
    const ref: ThreadRef = { ...thread(), channel: 'web' };
    await built.store.create(ref, id, 'u1');
    const { session } = await opened(built, ref, id);
    const asked = seen(model);
    await built.brain.prompt(session, 'check', new Recorder(), {
      ...ASKER,
      crewOwner: true,
    });
    expect(asked[0]?.tools).toContain(name);
    expect(asked[0]?.tools).not.toContain(helper);
    expect(asked[0]?.tools).not.toContain('elevenlabs_account_get_usage');
    helpers = true;
    mcp.set([]);
    await built.brain.prompt(session, 'check', new Recorder(), {
      ...ASKER,
      crewOwner: true,
    });
    expect(asked[1]?.tools).toContain(helper);
    const run = async (key: string) => {
      model.script(tool(name, {}, key), fauxAssistantMessage('done'));
      await built.brain.prompt(session, 'run', new Recorder(), {
        ...ASKER,
        ...(key === 'alias' ? {} : { crewOwner: true }),
      });
    };
    await run('alias');
    expect(calls).toBe(0);
    await run('direct');
    expect(calls).toBe(1);
    enabled = false;
    await run('revoked');
    expect(calls).toBe(1);
  });

  for (const scoped of [true, false]) {
    test(`in-flight audio attachments recheck the ${scoped ? 'scoped operator grant' : 'enabled owner tool'}`, async () => {
      const model = faux();
      const name = 'elevenlabs_creative_generate_in_flow';
      const id = scoped ? 'disco-studio' : 'operator';
      const { CHAT_ONLY } = await import('../src/profiles.ts');
      const profiles = new Map(profilesFor(model.setup));
      profiles.set(id, {
        ...profiles.get('operator')!,
        profile: {
          ...CHAT_ONLY,
          id,
          ...(scoped
            ? { privateSiteTools: [], privateMcp: [name] }
            : { tools: { ...CHAT_ONLY.tools, mcp: [name] } }),
        },
      });
      let enabled = true;
      const attached: boolean[] = [];
      const saved: string[] = [];
      const flow = kthxTool(name, async () => {
        const attach = mcpAudio.getStore()!;
        attached.push(await attach(Buffer.from('first'), 1));
        enabled = false;
        attached.push(await attach(Buffer.from('revoked'), 2));
        return 'ok';
      });
      const built = build(model, {
        profiles,
        members: new MemoryMemberStore(),
        mcp: Object.assign(new FakeBridge(), {
          ownerTools: () => (scoped || enabled ? [flow] : []),
        }),
        crewAccess: () => {
          const tools = scoped && enabled ? [name] : [];
          return {
            person: {
              id: 'u1',
              ownerLogin: 'owner@example.test',
              profile: 'operator',
            },
            admin: {
              canManageAgents: () => true,
              isSuperAdmin: () => true,
              scopedOptions: () => ({ tools }),
            },
          } as unknown as CrewAccess;
        },
        audio: {
          add: async (_scope, _name, data) => {
            saved.push(data.toString());
            return 'ok' as const;
          },
        },
      });
      const ref: ThreadRef = { ...thread(), channel: 'web' };
      await built.store.create(ref, id, 'u1');
      const { session } = await opened(built, ref, id);
      model.script(tool(name, {}), fauxAssistantMessage('done'));
      await built.brain.prompt(session, 'run', new Recorder(), {
        ...ASKER,
        crewOwner: true,
      });
      expect(attached).toEqual([true, false]);
      expect(saved).toEqual(['first']);
    });
  }

  test('private kthx grants are restricted to the operator and rechecked when a member joins', async () => {
    const model = faux();
    let calls = 0;
    const mcp = new FakeBridge([
      kthxTool('kthx_listApps', async () => {
        calls++;
        return 'apps';
      }),
      kthxTool('kthx_deleteApp'),
    ]);
    const profiles = new Map(profilesFor(model.setup));
    profiles.set('short', {
      ...profiles.get('short')!,
      profile: {
        ...SHORT,
        tools: { ...SHORT.tools, mcp: [] },
        privateMcp: ['kthx_listApps'],
      },
    });
    const members = new MemoryMemberStore();
    const access = {
      person: {
        id: 'u1',
        logins: ['owner@example.test'],
        ownerLogin: 'owner@example.test',
        profile: 'operator',
      },
      admin: { canManageAgents: () => true, isSuperAdmin: () => true },
      automations: null,
    } as unknown as CrewAccess;
    const built = build(model, {
      mcp,
      profiles,
      members,
      crewAccess: (id) => (id === 'u1' ? access : undefined),
    });
    const ref: ThreadRef = { ...thread(), channel: 'web' };
    await built.store.create(ref, 'short', 'u1');
    const { session, row } = await opened(built, ref, 'short');
    const asked = seen(model);
    await built.brain.prompt(session, 'check', new Recorder(), ASKER);
    expect(asked[0]?.tools).toContain('kthx_listApps');
    expect(asked[0]?.tools).not.toContain('kthx_deleteApp');
    model.script(
      tool('kthx_listApps', {}, 'one'),
      fauxAssistantMessage('done'),
    );
    await built.brain.prompt(session, 'list', new Recorder(), ASKER);
    expect(calls).toBe(1);
    await members.upsert({
      threadKey: row.key,
      personId: 'guest',
      role: 'viewer',
      addedBy: 'u1',
    });
    model.script(
      tool('kthx_listApps', {}, 'two'),
      fauxAssistantMessage('denied'),
    );
    await built.brain.prompt(session, 'again', new Recorder(), ASKER);
    expect(calls).toBe(1);
    const shared: ThreadRef = { ...thread(), channel: 'web' };
    await built.store.create(shared, 'short', 'u1', null, {
      visibility: 'household',
    });
    const other = await opened(built, shared, 'short');
    const sharedAsked = seen(model);
    await built.brain.prompt(other.session, 'check', new Recorder(), ASKER);
    expect(sharedAsked[0]?.tools).not.toContain('kthx_listApps');
  });

  test('an operator lists both servers', async () => {
    const model = faux();
    const asked = seen(model);
    const mcp = new FakeBridge([kthxTool('kthx_x'), kthxTool('weather_y')]);
    const built = build(model, { mcp });
    const { session } = await opened(built);
    await built.brain.prompt(session, 'go', new Recorder(), ASKER);
    expect(asked[0]?.tools).toEqual(
      [...BASE, ...OPERATOR_ORCHESTRATION, 'kthx_x', 'weather_y'].sort(),
    );
  });

  test('an operator lists wake, and its call keeps a wake for the asker; an investigator lists none', async () => {
    const model = faux();
    const kept: Wake[] = [];
    const wakes = new Wakes({
      store: {
        put: async (wake) => void kept.push(wake),
        list: async () => kept,
        take: async () => false,
        cancel: async () => false,
      },
      pulls: null,
      log: new RecordingLog(),
    });
    model.script(
      tool('wake', { minutes: 30, note: 'check the deploy' }),
      fauxAssistantMessage('back in 30'),
    );
    const built = build(model, { wakes });
    const { session, ref } = await opened(built);
    const sink = new Recorder();
    await built.brain.prompt(session, 'deploy then check', sink, ASKER);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({
      ref,
      asker: ASKER.asker,
      note: 'check the deploy',
      pr: null,
    });

    const asked = seen(model);
    const investigating = await opened(built, thread(), 'investigator');
    await built.brain.prompt(
      investigating.session,
      'look',
      new Recorder(),
      ASKER,
    );
    expect(asked[0]?.tools).toEqual(
      [...BASE, ...INVESTIGATOR_ORCHESTRATION].sort(),
    );
  });

  test('an operator lists the recall tools when Crew has a source, and a call reads a thread through it; a dreamer lists them and nothing bridged', async () => {
    const model = faux();
    const read: string[] = [];
    const recall: RecallSource = {
      forPerson: (id) => {
        expect(id).toBe(ASKER.asker);
        return recall;
      },
      threads: async () => [],
      messages: async (key) => {
        read.push(key);
        return [{ role: 'user', content: 'earlier ask', timestamp: 1 }];
      },
    };
    const first: ReturnType<typeof heard>[] = [];
    model.script(
      (context) => {
        first.push(heard(context.messages));
        return tool('recall_thread', { key: 'slack:C1:p-1' });
      },
      (context) =>
        fauxAssistantMessage(
          toolText(context.messages, 'call-recall_thread') || 'no result',
        ),
    );
    const mcp = new FakeBridge([kthxTool('kthx_x'), kthxTool('weather_y')]);
    const built = build(model, {
      recall,
      mcp,
      members: new MemoryMemberStore(),
      activePerson: (_, id) => id,
    });
    const row = await built.store.open(
      { ...thread(), channel: 'web' },
      'operator',
      ASKER.asker,
    );
    const session = await built.brain.open(row);
    const sink = new Recorder();
    await built.brain.prompt(session, 'what did we say?', sink, ASKER);
    expect(first[0]?.tools).toEqual(
      [
        ...BASE,
        ...OPERATOR_ORCHESTRATION,
        'kthx_x',
        'weather_y',
        'recall_thread',
        'recall_threads',
        'rex_run',
      ].sort(),
    );
    expect(read).toEqual(['slack:C1:p-1']);
    expect(sink.text).toContain('owner: earlier ask');

    await built.store.patch(row.key, { visibility: 'household' });
    model.script(
      () => tool('recall_thread', { key: 'slack:C1:p-1' }),
      () => fauxAssistantMessage('done'),
    );
    await built.brain.prompt(session, 'again', new Recorder(), ASKER);
    expect(read).toEqual(['slack:C1:p-1']);

    const asked = seen(model);
    const dreaming = await opened(built, thread(), 'dreamer');
    await built.brain.prompt(dreaming.session, 'dream', new Recorder(), ASKER);
    expect(asked[0]?.tools).toEqual([
      'read',
      'recall_thread',
      'recall_threads',
    ]);
  });

  test('each channel prompt reaches pi and the executor uses the thread profile', async () => {
    const model = faux();
    const asked = seen(model);
    const built = build(model);
    const slack: ThreadRef = { ...thread(), channel: 'slack' };
    const investigating = await opened(built, slack, 'investigator');
    await built.brain.prompt(
      investigating.session,
      'look',
      new Recorder(),
      ASKER,
    );
    const operating = await opened(built);
    await built.brain.prompt(operating.session, 'go', new Recorder(), ASKER);
    expect(asked.map((one) => one.systemPrompt)).toEqual([
      'You look on Slack.',
      'You help on Discord.',
    ]);
    expect(built.executor.profiles).toEqual([
      { key: investigating.row.key, profile: 'investigator' },
      { key: operating.row.key, profile: 'operator' },
    ]);
  });

  test('requester follows the active human turn, not the stored thread owner', async () => {
    const model = faux();
    const asked = seen(model);
    const source = await promptSource();
    const built = build(model, {
      profiles: new Map([
        brainProfile(model.setup, OPERATOR, 60_000, {
          prompts: source.forProfile(OPERATOR),
        }),
      ]),
    });
    const web: ThreadRef = { channel: 'web', chat: 'web', thread: 'w-1' };
    const row = await built.store.open(web, 'operator', 'jo');
    const session = await built.brain.open(row);
    for (const requester of ['Casey', 'Lee']) {
      await built.brain.prompt(session, 'hi', new Recorder(), {
        ...ASKER,
        requester,
      });
    }
    await built.brain.prompt(session, 'wake', new Recorder(), ASKER);
    const other = await opened(built);
    await built.brain.prompt(other.session, 'hi', new Recorder(), ASKER);
    expect(asked).toHaveLength(4);
    for (const [index, requester] of ['Casey', 'Lee'].entries()) {
      const prompt = asked[index]?.systemPrompt;
      expect(prompt).toContain(
        `## Requester\n\nYou are talking with ${requester}. Call them ${requester}, and name ${requester} as the requester in any pull request body you write for them.`,
      );
      expect(prompt?.match(/^## Requester$/gm)).toHaveLength(1);
    }
    for (const { systemPrompt } of asked.slice(2)) {
      expect(systemPrompt).toContain('# 1. Guardrails');
      expect(systemPrompt).not.toContain('## Requester');
    }
  });

  test('a row naming an undeclared profile opens nothing', async () => {
    const built = build(faux());
    const row = await built.store.open(thread(), 'nope');
    await expect(built.brain.open(row)).rejects.toThrow(
      new BrainUnavailable('profile nope is not declared'),
    );
    expect(built.executor.profiles).toEqual([]);
    expect(built.metrics.storeFailures).toEqual([]);
  });

  test("a session saved on another model is brought to its profile's model and level", async () => {
    const first = faux('faux-new', 'off');
    first.script(fauxAssistantMessage('new'));
    const before = build(first);
    const { session, row } = await opened(before);
    await before.brain.prompt(session, 'hi', new Recorder(), ASKER);
    await before.brain.release(row.ref, 'quiet');

    const next = faux('faux-new', 'off');
    next.script(fauxAssistantMessage('old'));
    const pinned = next.setup.models.getModel('faux', 'faux-old');
    if (!pinned) throw new Error('no faux-old');
    const after = build(next, {
      profiles: new Map([
        brainProfile(next.setup, OPERATOR, 60_000, {
          model: pinned,
          thinking: 'low',
        }),
      ]),
    });
    const reopened = await after.brain.open(row);
    expect(await agent(row.sessionId)).toMatchObject({
      model: { provider: 'faux', modelId: 'faux-old' },
      thinkingLevel: 'low',
    });
    await after.brain.prompt(reopened, 'hi', new Recorder(), ASKER);
    expect(next.options.map((one) => one.model)).toEqual(['faux-old']);
  });

  test('retention leaves investigator rows, whose rebirth would run as operator', async () => {
    const { sql } = database();
    const clock = new FakeClock();
    const rows = new PostgresThreadStore(sql, clock);
    const built = build(faux(), { store: rows, clock });
    const operating = await rows.open(thread(), 'operator');
    const investigating = await rows.open(thread(), 'investigator');
    for (const row of [operating, investigating]) {
      await (await openStorage(sql, row.sessionId)).close(ctx);
      await rows.patch(row.key, { state: 'closed' });
    }
    await clock.advance(20 * 86_400_000);

    await built.brain.sweep(clock.now() - 14 * 86_400_000);
    expect(await rows.get(operating.key)).toBeUndefined();
    expect(await storageExists(sql, operating.sessionId)).toBe(false);
    expect((await rows.get(investigating.key))?.profile).toBe('investigator');
    expect(await storageExists(sql, investigating.sessionId)).toBe(true);
  });
});

interface Routed {
  readonly setup: ModelSetup;
  readonly unrouted: ModelSetup;
  codex(...steps: FauxResponseStep[]): void;
  aperture(...steps: FauxResponseStep[]): void;
  readonly asked: string[];
}

function routed(): Routed {
  const asked: string[] = [];
  const track =
    (step: FauxResponseStep): FauxResponseStep =>
    (context, streamOptions, state, requested) => {
      asked.push(`${requested.provider}/${requested.id}`);
      return typeof step === 'function'
        ? step(context, streamOptions, state, requested)
        : step;
    };
  const codex = fauxProvider({
    api: 'faux-codex',
    provider: CHATGPT_PROVIDER,
    tokenSize: { min: 3, max: 3 },
    models: [{ id: 'gpt-6-sol', reasoning: true, cost: price }],
  });
  const aperture = fauxProvider({
    api: 'faux-aperture',
    provider: 'aperture',
    tokenSize: { min: 3, max: 3 },
    models: [{ id: 'gpt-6-luna', reasoning: true, cost: price }],
  });
  const inner = createModels();
  inner.setProvider(codex.provider);
  inner.setProvider(aperture.provider);
  const primary = codex.getModel('gpt-6-sol');
  const fallback = aperture.getModel('gpt-6-luna');
  if (!primary || !fallback) throw new Error('no faux models');
  const { models, router } = routeModels(inner, {
    primary,
    fallback: { model: fallback, thinking: 'medium' },
    clock: systemClock,
    log: silentLog,
  });
  return {
    setup: {
      models,
      direct: inner,
      model: primary,
      thinking: 'medium',
      router,
    },
    unrouted: {
      models: inner,
      direct: inner,
      model: fallback,
      thinking: 'medium',
      router: null,
    },
    codex: (...steps) => codex.appendResponses(steps.map(track)),
    aperture: (...steps) => aperture.appendResponses(steps.map(track)),
    asked,
  };
}

const usageLimit = () =>
  fauxAssistantMessage([], {
    stopReason: 'error',
    errorMessage: 'Codex error: The usage limit has been reached',
  });

describe('a routed model', () => {
  test('a tool turn whose second step ChatGPT cannot answer finishes on gpt-6-luna, says why in its status line, and carries the notice once', async () => {
    const models = routed();
    models.codex(tool('bash', { command: 'true' }), usageLimit());
    models.aperture(fauxAssistantMessage('done on luna'));
    const built = build({ ...faux(), setup: models.setup });
    const { session } = await opened(built);
    const sink = new Recorder();
    const result = await built.brain.prompt(session, 'go', sink, ASKER);
    expect(result.stopReason).toBe('end_turn');
    expect(sink.text).toBe('done on luna');
    expect(models.asked).toEqual([
      'openai-codex/gpt-6-sol',
      'openai-codex/gpt-6-sol',
      'aperture/gpt-6-luna',
    ]);
    const lines = sink.updates.flatMap((u) =>
      u.kind === 'status' && u.line ? [u.line] : [],
    );
    expect(lines).toContain(
      "↪️ gpt-6-luna is answering — ChatGPT's usage limit is reached",
    );
    expect(result.notice).toStartWith(LIMIT_FALLBACK);
    expect(built.log.of('turn ended')[0]?.fields).toMatchObject({
      route: 'mixed',
    });

    models.aperture(fauxAssistantMessage('luna again'));
    const next = await built.brain.prompt(
      session,
      'more',
      new Recorder(),
      ASKER,
    );
    expect(next.stopReason).toBe('end_turn');
    expect(next.notice).toBeUndefined();
    expect(built.log.of('turn ended')[1]?.fields).toMatchObject({
      route: 'fallback',
    });
  });

  test('a turn ChatGPT answers alone has no notice and no ↪️ line', async () => {
    const models = routed();
    models.codex(fauxAssistantMessage('from ChatGPT'));
    const built = build({ ...faux(), setup: models.setup });
    const { session } = await opened(built);
    const sink = new Recorder();
    const result = await built.brain.prompt(session, 'hi', sink, ASKER);
    expect(result.notice).toBeUndefined();
    expect(
      sink.updates.some((u) => u.kind === 'status' && u.line?.startsWith('↪️')),
    ).toBe(false);
    expect(built.log.of('turn ended')[0]?.fields).toMatchObject({
      route: 'primary',
    });
  });

  test('a session saved on gpt-6-luna is brought to ChatGPT at its next open', async () => {
    const models = routed();
    models.aperture(fauxAssistantMessage('old'));
    const first = build({ ...faux(), setup: models.unrouted });
    const { session, row } = await opened(first);
    await first.brain.prompt(session, 'hi', new Recorder(), ASKER);
    await first.brain.release(row.ref, 'quiet');
    expect(await agent(row.sessionId)).toMatchObject({
      model: { provider: 'aperture', modelId: 'gpt-6-luna' },
    });
    const second = build({ ...faux(), setup: models.setup });
    await second.brain.open(row);
    expect(await agent(row.sessionId)).toMatchObject({
      model: { provider: CHATGPT_PROVIDER, modelId: 'gpt-6-sol' },
      thinkingLevel: 'medium',
    });
  });

  test('a step a restart cut off on gpt-6-luna resumes on it, straight through the router', async () => {
    const models = routed();
    const asked = gate();
    models.aperture(() => {
      asked.open();
      return new Promise(() => {});
    });
    const first = build(
      { ...faux(), setup: models.unrouted },
      { timeouts: { abandonClose: 100 } },
    );
    const { session, row } = await opened(first);
    const running = first.brain
      .prompt(session, 'go', new Recorder(), ASKER)
      .catch((error: unknown) => error);
    await asked.wait;
    await first.brain.abandon();
    expect(await running).toBeInstanceOf(TurnAbandoned);

    models.aperture(fauxAssistantMessage('picked up on luna'));
    const second = build({ ...faux(), setup: models.setup });
    const reopened = await second.brain.open(row);
    expect(reopened.interrupted).not.toBeNull();
    const sink = new Recorder();
    const resumed = await second.brain.resume(reopened, sink, ASKER);
    expect(resumed.stopReason).toBe('end_turn');
    expect(sink.text).toBe('picked up on luna');
    expect(models.asked).toEqual([
      'aperture/gpt-6-luna',
      'aperture/gpt-6-luna',
    ]);
    expect(resumed.notice).toBeUndefined();
  });

  test("both failing is the fallback's own kind of error, after the clause for ChatGPT", async () => {
    const models = routed();
    models.codex(usageLimit());
    models.aperture(
      fauxAssistantMessage([], {
        stopReason: 'error',
        errorMessage: '401 Unauthorized',
      }),
    );
    const built = build(
      { ...faux(), setup: models.setup },
      { retry: { enabled: false, maxRetries: 0, baseDelayMs: 1 } },
    );
    const { session } = await opened(built);
    const result = await built.brain.prompt(
      session,
      'hi',
      new Recorder(),
      ASKER,
    );
    expect(result.error).toBe(
      "ChatGPT's usage limit is reached; aperture/gpt-6-luna: 401 Unauthorized",
    );
    expect(built.metrics.providerErrors).toEqual(['auth']);
  });
});

describe('providerErrorKind', () => {
  test.each([
    ['You have hit your ChatGPT usage limit (prolite plan).', 'limit'],
    ['Insufficient available balance', 'limit'],
    ['401 Unauthorized', 'auth'],
    ['Provider is not configured: openai-codex', 'auth'],
    ['Crew is not signed in to ChatGPT', 'auth'],
    ["Crew's ChatGPT sign-in stopped working", 'auth'],
    ['Request timed out', 'timeout'],
    ['model is not supported', 'other'],
    [
      "ChatGPT's usage limit is reached; aperture/gpt-6-luna: Request timed out",
      'timeout',
    ],
    [
      "Crew's ChatGPT sign-in stopped working; aperture/gpt-6-luna: 500 server error",
      'other',
    ],
  ])('%p is %s', (message, kind) => {
    expect(providerErrorKind(message)).toBe(kind as never);
  });
});

test('A Team Turn reads only the Team note, proposes against its revision and changes Coordinator on the next Turn', async () => {
  const model = faux();
  const profiles = new Map(profilesFor(model.setup));
  const chat = new ChatTargets();
  const publish = (coordinator: string) => {
    chat.sync(PROFILES, [
      {
        id: 'ops',
        name: 'Lab',
        description: 'Maintenance',
        coordinator,
        members: [],
        delegationFlow: '',
      },
    ]);
    const profile = chat.profiles.get('team_ops')!;
    profiles.set(profile.id, { ...profiles.get(coordinator)!, profile });
  };
  publish('operator');
  const calls: unknown[] = [];
  const built = build(model, {
    profiles,
    scopedMemory: {
      async read(key) {
        calls.push(key);
        return 'unexpected';
      },
    },
    teams: {
      async readMemory(id) {
        calls.push(id);
        return { text: 'a shared decision', revision: 3 };
      },
      async proposeMemory(...args) {
        calls.push(args);
      },
    },
  });
  const { session } = await opened(built, thread(), 'team_ops');
  model.script(
    tool('team_memory_propose', { text: 'first note' }),
    () => {
      publish('investigator');
      return fauxAssistantMessage(fauxText('first'));
    },
    tool('team_memory_propose', { text: 'second note' }, 'call-second'),
    fauxAssistantMessage(fauxText('second')),
  );
  const first = await built.brain.prompt(
    session,
    'first',
    new Recorder(),
    ASKER,
  );
  expect(first.stopReason).toBe('end_turn');
  const second = await built.brain.prompt(
    session,
    'second',
    new Recorder(),
    ASKER,
  );
  expect(second.stopReason).toBe('end_turn');
  expect(calls).toEqual([
    'ops',
    ['ops', 'first note', 3, 'operator'],
    'ops',
    ['ops', 'second note', 3, 'investigator'],
  ]);
});

test('a retired web thread pin inherits without rewriting the stored selection', async () => {
  const model = faux('faux-new');
  model.script(fauxAssistantMessage('hello'));
  const built = build(model, { webModels: ['faux/faux-new'] });
  const ref: ThreadRef = { ...thread(), channel: 'web' };
  const pin = 'opencode-go/gpt-6-luna';
  await built.store.create(ref, 'operator', 'u1', pin);
  const { session } = await opened(built, ref);
  await built.brain.prompt(session, 'hi', new Recorder(), ASKER);
  expect(model.options.map((option) => option.model)).toEqual(['faux-new']);
  expect((await built.store.get(session.key))?.model).toBe(pin);
});

test('a retired checkpoint resumes on the profile model after restart', async () => {
  const asked = gate();
  const legacy = faux('faux-old', 'off', undefined, 'opencode-go');
  legacy.script(() => {
    asked.open();
    return new Promise(() => {});
  });
  const first = build(legacy, { timeouts: { abandonClose: 100 } });
  const { session, row } = await opened(first);
  const running = first.brain
    .prompt(session, 'go', new Recorder(), ASKER)
    .catch((error: unknown) => error);
  await asked.wait;
  await first.brain.abandon();
  expect(await running).toBeInstanceOf(TurnAbandoned);
  const current = faux();
  current.script(fauxAssistantMessage('resumed'));
  const second = build(current);
  const reopened = await second.brain.open(row);
  expect(reopened.interrupted).not.toBeNull();
  const sink = new Recorder();
  const resumed = await second.brain.resume(reopened, sink, ASKER);
  expect(resumed.stopReason).toBe('end_turn');
  expect(sink.text).toBe('resumed');
  expect(current.options.map((option) => option.model)).toEqual(['faux-new']);
});

test('a fresh workspace resumes from conversation without repeating the request', async () => {
  const asked = gate();
  const legacy = faux();
  legacy.script(() => {
    asked.open();
    return new Promise(() => {});
  });
  const first = build(legacy, { timeouts: { abandonClose: 100 } });
  const { session, row } = await opened(first, { ...thread(), channel: 'web' });
  const running = first.brain
    .prompt(session, 'inspect the blue branch', new Recorder(), ASKER)
    .catch((error: unknown) => error);
  await asked.wait;
  await first.brain.abandon();
  expect(await running).toBeInstanceOf(TurnAbandoned);
  const current = faux();
  let history = '';
  current.script((context) => {
    history = JSON.stringify(context.messages);
    return fauxAssistantMessage('resumed');
  });
  const second = build(current);
  const reopened = await second.brain.open({ ...row, workspaceReset: 'lost' });
  expect(reopened.interrupted).not.toBeNull();
  const sink = new Recorder();
  const resumed = await second.brain.resume(reopened, sink, ASKER);
  expect(resumed.stopReason).toBe('end_turn');
  expect(sink.text).toBe('resumed');
  expect(history).toContain('Never repeat an action');
  expect(history.match(/inspect the blue branch/g)).toHaveLength(1);
});
