import { beforeEach, describe, expect, test } from 'bun:test';
import { type Channel, type Inbound, threadKey } from '../src/channel.ts';
import {
  RESUMING,
  STORE_DOWN,
  THREAD_CLOSED,
  TURN_WAITING,
} from '../src/notices.ts';
import { sandboxName } from '../src/sandboxes.ts';
import { MemoryThreadStore } from '../src/store.ts';
import { Threads, type ThreadsConfig } from '../src/threads.ts';
import { FakeChannel } from './fake-channel.ts';
import { FIXTURE_PROFILES as PROFILES } from './fixtures-profiles.ts';
import { type Script, StubBrain } from './stub-brain.ts';
import {
  FakeClock,
  FakeDiscord,
  RecordingInstruments,
  RecordingLog,
  settle,
} from './support.ts';

const ME = 'U0BOT';
const OWNER = 'UAR78LSKC';
const STRANGER = 'U0NOPE';
const CHANNEL = 'C062BS4GADR';
const QUIET_MS = 15 * 60_000;

const config: ThreadsConfig = {
  quietMs: QUIET_MS,
  maxTurnsPerThread: 30,
  maxTurnsPerDay: 120,
  maxConcurrent: 3,
};

let clock: FakeClock;
let channel: FakeChannel;
let log: RecordingLog;
let metrics: RecordingInstruments;
let serial = 0;

const streaming =
  (text: string): Script =>
  () => {
    const steps: ReturnType<Script> = [{ status: 'working' }, { wait: 100 }];
    for (const word of text.split(' '))
      steps.push({ text: `${word} ` }, { wait: 100 });
    steps.push({ status: null });
    return steps;
  };

function mention(content: string, overrides: Partial<Inbound> = {}): Inbound {
  return {
    channel: 'slack',
    id: `17583000${String(++serial).padStart(2, '0')}.000100`,
    chat: CHANNEL,
    threadId: null,
    authorId: OWNER,
    authorIsBot: false,
    content: `<@${ME}> ${content}`,
    mentionsMe: true,
    ...overrides,
  };
}

function inThread(
  threadId: string,
  content: string,
  authorId = OWNER,
): Inbound {
  channel.say(threadId, content, authorId);
  return {
    channel: 'slack',
    id: `17583001${String(++serial).padStart(2, '0')}.000100`,
    chat: CHANNEL,
    threadId,
    authorId,
    authorIsBot: false,
    content,
    mentionsMe: false,
  };
}

function build(
  opts: {
    script?: Script;
    brain?: StubBrain;
    store?: MemoryThreadStore;
    channels?: Channel[];
    config?: Partial<ThreadsConfig>;
  } = {},
) {
  const brain = opts.brain ?? new StubBrain({ clock, script: opts.script });
  const store = opts.store ?? new MemoryThreadStore(clock);
  const threads = new Threads({
    defaultProfile: () => 'operator',
    profiles: PROFILES,
    channels: opts.channels ?? [channel],
    brain,
    store,
    clock,
    log,
    config: { ...config, ...opts.config },
    editCadenceMs: 1_000,
    metrics,
  });
  return { threads, brain, store };
}

const key = (threadId: string) =>
  threadKey({ channel: 'slack', chat: CHANNEL, thread: threadId });

beforeEach(() => {
  clock = new FakeClock();
  channel = new FakeChannel(ME, new Set([OWNER]), new Set([CHANNEL]));
  log = new RecordingLog();
  metrics = new RecordingInstruments();
});

describe('a thread on a surface that is not Discord', () => {
  test('a mention from the allowlisted user opens a thread and the answer lands in it', async () => {
    const { threads } = build({ script: streaming('hello there') });
    const start = mention('say hi');
    await threads.onMessage(start);
    await settle();
    expect(channel.opened).toHaveLength(1);
    expect(channel.opened[0]).toMatchObject({
      channelId: CHANNEL,
      messageId: start.id,
      title: 'say hi',
    });
    await clock.advance(5_000);
    expect(threads.stateOf(key(start.id))).toBe('idle');
    expect(channel.answerIn(start.id)).toBe('hello there ');
    expect(channel.canvases.get(start.id)?.outcome).toBe('done');
    expect(channel.askers).toEqual([OWNER]);
  });

  test('a turn hands the surface every tool call, beside the same answer', async () => {
    const { threads } = build({
      script: () => [
        { tool: { id: 'c1', title: 'read files', state: 'in_progress' } },
        { status: 'read files…' },
        { text: 'found it' },
        { tool: { id: 'c1', title: 'read files', state: 'complete' } },
        { status: null },
      ],
    });
    const start = mention('go');
    await threads.onMessage(start);
    await clock.advance(5_000);
    expect(channel.canvases.get(start.id)?.cards).toEqual([
      { id: 'c1', title: 'read files', state: 'in_progress' },
      { id: 'c1', title: 'read files', state: 'complete' },
    ]);
    expect(channel.answerIn(start.id)).toBe('found it');
    expect(channel.canvases.get(start.id)?.outcome).toBe('done');
  });

  test('a restart under a running turn clears the working sign and picks the turn up', async () => {
    const before = build({
      script: () => [{ status: 'thinking…' }, { wait: 10_000_000 }],
    });
    const start = mention('a long job');
    await before.threads.onMessage(start);
    await clock.advance(5_000);
    expect(before.threads.stateOf(key(start.id))).toBe('turn');
    const draining = before.threads.drain(1_000);
    await clock.advance(10_000);
    await draining;

    before.brain.restart();
    const after = build({ brain: before.brain, store: before.store });
    await after.threads.rehydrate();
    await clock.advance(5_000);
    expect(channel.settled).toEqual([start.id]);
    expect(channel.linesIn(start.id)).toContain(RESUMING);
    expect(channel.answerIn(start.id)).toBe('resumed');
    expect(channel.askers).toEqual([OWNER, OWNER]);
  });

  test('a restart over an idle thread tells it nothing', async () => {
    const before = build({ script: streaming('alpha') });
    const start = mention('go');
    await before.threads.onMessage(start);
    await clock.advance(5_000);

    const after = build({ brain: before.brain, store: before.store });
    await after.threads.rehydrate();
    await settle();
    expect(channel.settled).toEqual([]);
    expect(after.threads.stateOf(key(start.id))).toBe('idle');
  });

  test('a mention from anyone else, or outside an allowed channel, is silence', async () => {
    const { threads } = build();
    await threads.onMessage(mention('hi', { authorId: STRANGER }));
    await threads.onMessage(mention('hi', { chat: 'C0OTHER' }));
    await threads.onMessage(mention('hi', { mentionsMe: false }));
    await settle();
    expect(channel.opened).toHaveLength(0);
    expect(channel.posted).toHaveLength(0);
  });

  test('Crew does not answer itself, even unmarked, in a thread it owns', async () => {
    const { threads, brain } = build({ script: streaming('ok') });
    const start = mention('start');
    await threads.onMessage(start);
    await clock.advance(5_000);
    await threads.onMessage({
      ...inThread(start.id, 'ok ', ME),
      authorIsBot: false,
    });
    await clock.advance(5_000);
    expect(brain.prompts).toHaveLength(1);
  });

  test("the allowlisted user's reply in a thread mate owns continues it", async () => {
    const { threads, brain } = build({ script: streaming('ok') });
    const start = mention('start');
    await threads.onMessage(start);
    await clock.advance(5_000);
    await threads.onMessage(inThread(start.id, 'and again'));
    await clock.advance(5_000);
    expect(brain.prompts).toEqual(['start', 'and again']);
    expect(channel.askers).toEqual([OWNER, OWNER]);
  });

  test('a reply from anyone else in a thread mate owns is silence', async () => {
    const { threads, brain } = build({ script: streaming('ok') });
    const start = mention('start');
    await threads.onMessage(start);
    await clock.advance(5_000);
    const stranger = inThread(start.id, 'and me', STRANGER);
    await threads.onMessage(stranger);
    await threads.onMessage({ ...stranger, mentionsMe: true });
    await clock.advance(5_000);
    expect(brain.prompts).toEqual(['start']);
    expect(channel.askers).toEqual([OWNER]);
    expect(threads.stateOf(key(start.id))).toBe('idle');
  });

  test("the allowlisted user's Stop ends the turn; anyone else's is ignored", async () => {
    const { threads } = build({ script: streaming('one two three four five') });
    const start = mention('go');
    await threads.onMessage(start);
    await clock.advance(250);
    await threads.onStop(key(start.id), STRANGER, async () => {});
    await settle();
    expect(threads.stateOf(key(start.id))).toBe('turn');
    await threads.onStop(key(start.id), OWNER, async () => {});
    await clock.advance(2_000);
    expect(threads.stateOf(key(start.id))).toBe('idle');
    expect(channel.canvases.get(start.id)?.outcome).toBe('stopped');
    expect(channel.answerIn(start.id)).not.toContain('five');
  });

  test('quiet releases the thread and tells it, with nothing to archive', async () => {
    const { threads, brain } = build({ script: streaming('done') });
    const start = mention('go');
    await threads.onMessage(start);
    await clock.advance(5_000);
    await clock.advance(QUIET_MS);
    expect(threads.stateOf(key(start.id))).toBe('closed');
    expect(brain.released).toEqual([{ key: key(start.id), reason: 'quiet' }]);
    expect(channel.linesIn(start.id).at(-1)).toBe(THREAD_CLOSED);
    expect(log.of('archive failed')).toHaveLength(0);
  });

  test('a session set aside is handed what the thread already said', async () => {
    const { threads, brain } = build({ script: streaming('alpha') });
    const start = mention('first question');
    await threads.onMessage(start);
    await clock.advance(5_000);
    await threads.onMessage(inThread(start.id, 'second question'));
    await clock.advance(5_000);
    await clock.advance(QUIET_MS);

    brain.corrupt = true;
    await threads.onMessage(inThread(start.id, 'third question'));
    await clock.advance(5_000);
    const prompt = brain.prompts.at(-1) ?? '';
    expect(prompt).toContain('jawn: second question');
    expect(prompt).not.toContain(THREAD_CLOSED);
    expect(prompt.endsWith('third question')).toBe(true);
  });

  test('an error is one plain line in the thread, never silence', async () => {
    const { threads, brain } = build();
    brain.openFails = 'connection refused';
    const start = mention('go');
    await threads.onMessage(start);
    await settle();
    expect(channel.linesIn(start.id)).toEqual([STORE_DOWN]);
  });
});

describe('a thread key', () => {
  test('carries the surface, and the channel where the id alone is not unique', () => {
    expect(threadKey({ channel: 'discord', chat: 'c', thread: '123' })).toBe(
      'discord:123',
    );
    expect(
      threadKey({
        channel: 'slack',
        chat: CHANNEL,
        thread: '1758300000.000100',
      }),
    ).toBe(`slack:${CHANNEL}:1758300000.000100`);
  });

  test('the same timestamp in two channels is two threads', () => {
    const a = threadKey({
      channel: 'slack',
      chat: 'CARBAMA05',
      thread: '1758300000.000100',
    });
    const b = threadKey({
      channel: 'slack',
      chat: CHANNEL,
      thread: '1758300000.000100',
    });
    expect(a).not.toBe(b);
  });
});

describe('the sandbox a thread is named after', () => {
  test('is a valid Kubernetes name and label value on either channel', () => {
    const discord = sandboxName({
      channel: 'discord',
      chat: '1509024937422356532',
      thread: '1509024937422356777',
    });
    const slack = sandboxName({
      channel: 'slack',
      chat: CHANNEL,
      thread: '1758300000.000100',
    });
    expect(discord).toBe('crew-1509024937422356777');
    expect(slack).toBe('crew-slack-c062bs4gadr-1758300000-000100');
    for (const name of [discord, slack]) {
      expect(name).toMatch(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/);
      expect(name.length).toBeLessThanOrEqual(63);
    }
  });

  test('the thread and channel it is labelled with survive a round trip', () => {
    const label = /^[A-Za-z0-9]([A-Za-z0-9._-]{0,61}[A-Za-z0-9])?$/;
    expect('1758300000.000100').toMatch(label);
    expect(CHANNEL).toMatch(label);
  });

  test('refuses ids that are not the surface they claim', () => {
    expect(() =>
      sandboxName({
        channel: 'slack',
        chat: '../escape',
        thread: '1758300000.000100',
      }),
    ).toThrow(/not a Slack thread/);
    expect(() =>
      sandboxName({ channel: 'slack', chat: CHANNEL, thread: 'nope' }),
    ).toThrow(/not a Slack thread/);
  });
});

describe('two surfaces, one mate', () => {
  const discordMention = (content: string): Inbound => ({
    channel: 'discord',
    id: `m-${++serial}`,
    chat: '1509024937422356532',
    threadId: '1509024937422356532',
    authorId: '308072071949320204',
    authorIsBot: false,
    content: `<@900000000000000001> ${content}`,
    mentionsMe: true,
  });

  const fakeDiscord = () => {
    const discord = new FakeDiscord('900000000000000001');
    return {
      discord,
      channel: discord.channel({
        me: '900000000000000001',
        allowedUserIds: new Set(['308072071949320204']),
        allowedChannelIds: new Set(['1509024937422356532']),
      }),
    };
  };

  test('each comes up on its own and claims only its own threads', async () => {
    const { discord, channel: discordChannel } = fakeDiscord();
    const before = build({
      script: streaming('ok'),
      channels: [channel, discordChannel],
    });
    const onSlack = mention('slack first');
    await before.threads.onMessage(onSlack);
    await before.threads.onMessage(discordMention('discord first'));
    await clock.advance(5_000);
    const discordThreadId = discord.threads[0]?.id ?? '';

    const after = build({
      brain: before.brain,
      store: before.store,
      channels: [],
    });
    await after.threads.add(channel);
    await settle();
    expect(after.threads.channelNames).toEqual(['slack']);
    expect(after.threads.stateOf(key(onSlack.id))).toBe('idle');
    expect(after.threads.stateOf(`discord:${discordThreadId}`)).toBeUndefined();

    await after.threads.add(discordChannel);
    await settle();
    expect(after.threads.channelNames).toEqual(['slack', 'discord']);
    expect(after.threads.stateOf(`discord:${discordThreadId}`)).toBe('idle');
  });

  test('share the concurrency cap, and each is answered on its own', async () => {
    const { discord, channel: discordChannel } = fakeDiscord();
    const { threads } = build({
      script: streaming('ok'),
      channels: [discordChannel, channel],
      config: { maxConcurrent: 1 },
    });

    await threads.onMessage({
      channel: 'discord',
      id: 'm-1',
      chat: '1509024937422356532',
      threadId: '1509024937422356532',
      authorId: '308072071949320204',
      authorIsBot: false,
      content: '<@900000000000000001> first',
      mentionsMe: true,
    });
    const second = mention('second');
    await threads.onMessage(second);
    await settle();

    const discordThreadId = discord.threads[0]?.id ?? '';
    expect(threads.stateOf(`discord:${discordThreadId}`)).toBe('turn');
    expect(threads.stateOf(key(second.id))).toBe('waiting');
    expect(channel.linesIn(second.id)).toEqual([`${TURN_WAITING} · next up`]);

    await clock.advance(5_000);
    expect(threads.stateOf(key(second.id))).toBe('idle');
    expect(channel.answerIn(second.id)).toBe('ok ');
    expect(discord.contentsIn(discordThreadId).at(-1)).toBe('ok ');
  });
});
