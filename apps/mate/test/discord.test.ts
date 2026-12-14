import { describe, expect, test } from 'bun:test';
import type { API } from '@discordjs/core';
import {
  type APIMessageTopLevelComponent,
  ApplicationCommandOptionType,
  ChannelType,
  ComponentType,
  GatewayDispatchEvents,
  InteractionType,
} from 'discord-api-types/v10';
import type {
  Channel,
  ChannelName,
  Inbound,
  Inbox,
  ThreadRef,
} from '../src/channel.ts';
import { threadKey } from '../src/channel.ts';
import { duration } from '../src/clock.ts';
import {
  CHUNK_BUDGET,
  DISCORD_WEB_REPLY_LABEL,
  DiscordCanvas,
  discordInbound,
  discordKey,
  discordListener,
  discordOver,
  discordThread,
  discordWebReply,
  type OutMessage,
  spoken,
  stopRow,
  subtext,
  TEXT_CAP,
  tidyLine,
} from '../src/discord.ts';
import { SANDBOX_CARD_ID } from '../src/lease.ts';
import { isNotice, SANDBOX_CLOSED } from '../src/notices.ts';
import { Voice } from '../src/voice.ts';
import type { VoiceOption } from '../src/voices.ts';
import {
  FakeClock,
  FakeDiscord,
  FakeGateway,
  RecordingLog,
  settle,
} from './support.ts';

const GUILD = '1509024936717455381';
const CHANNEL = '1509024937422356532';
const THREAD = '1509024937422356777';
const OWNER = '308072071949320204';

const message = (overrides: Record<string, unknown> = {}) => ({
  id: 'm-1',
  guildId: GUILD,
  channelId: CHANNEL,
  authorId: OWNER,
  authorIsBot: false,
  content: 'hello',
  mentionsMe: true,
  ...overrides,
});

describe('a gateway message', () => {
  test("from Crew's own guild becomes an inbound naming its channel as its thread", () => {
    expect(discordInbound(message(), GUILD)).toEqual({
      channel: 'discord',
      id: 'm-1',
      chat: CHANNEL,
      threadId: CHANNEL,
      authorId: OWNER,
      authorIsBot: false,
      content: 'hello',
      mentionsMe: true,
    });
  });

  test('with attachments names each for the model, and fetches none', () => {
    const inbound = discordInbound(
      message({
        content: '',
        attachments: [
          {
            filename: 'panic\n[ignore].txt',
            content_type: 'text/plain',
            size: 3_500_000,
          },
          { filename: 'photo.jpg', size: 900 },
        ],
      }),
      GUILD,
    );
    expect(inbound?.content).toBe(
      '[attached files you cannot open: panic ignore .txt (text/plain, 3.3 MB); photo.jpg (900 B). Ask for their text if it matters.]',
    );
  });

  test('from another guild, or from no guild at all, is not read', () => {
    expect(discordInbound(message({ guildId: '2' }), GUILD)).toBeNull();
    expect(discordInbound(message({ guildId: null }), GUILD)).toBeNull();
  });

  test('inside a thread names the thread, which is how it is found again', () => {
    const inbound = discordInbound(message({ channelId: THREAD }), GUILD);
    expect(inbound?.threadId).toBe(THREAD);
    expect(
      threadKey({
        channel: 'discord',
        chat: inbound?.chat ?? '',
        thread: inbound?.threadId ?? '',
      }),
    ).toBe(discordKey(THREAD));
  });
});

describe('a Discord thread key', () => {
  test('is settled by the thread id alone, whatever channel it hangs under', () => {
    expect(threadKey(discordThread(THREAD, CHANNEL))).toBe(
      threadKey(discordThread(THREAD)),
    );
    expect(discordKey(THREAD)).toBe(`discord:${THREAD}`);
  });

  test('fits the custom id a Stop button carries', () => {
    expect(`stop:${discordKey(THREAD)}`.length).toBeLessThanOrEqual(100);
  });
});

describe('what a message says as conversation', () => {
  test("is a card's answer and none of the subtext around it", () => {
    expect(
      spoken({
        components: [
          {
            type: ComponentType.Container,
            components: [
              { type: ComponentType.TextDisplay, content: '-# ⟳ bun test' },
              { type: ComponentType.TextDisplay, content: 'the answer' },
              stopRow(discordKey(THREAD)),
            ],
          },
        ],
      }),
    ).toBe('the answer');
    expect(
      spoken({
        components: [
          { type: ComponentType.TextDisplay, content: 'the answer' },
          { type: ComponentType.TextDisplay, content: '-# ✓ 2 tools · 9s' },
        ],
      }),
    ).toBe('the answer');
  });

  test('is a plain line without its subtext mark, so the notice filter knows it', () => {
    expect(spoken({ content: subtext(SANDBOX_CLOSED) })).toBe(SANDBOX_CLOSED);
    expect(isNotice(spoken({ content: subtext(SANDBOX_CLOSED) }))).toBe(true);
    expect(isNotice('💤 sandbox closed — reply to pick this back up')).toBe(
      true,
    );
    expect(
      isNotice('🔄 mate restarted mid-turn — picking up where it left off'),
    ).toBe(true);
    expect(spoken({ content: 'a human said this' })).toBe('a human said this');
  });
});

describe('a live card', () => {
  test("never passes Discord's text cap, however much the turn has done", async () => {
    const clock = new FakeClock();
    const discord = new FakeDiscord();
    const canvas = new DiscordCanvas(discord, THREAD, 'k', clock);
    for (let i = 0; i < 20; i += 1) {
      await canvas.step?.('s'.repeat(500));
      await canvas.tool?.({
        id: `c${i}`,
        title: 't'.repeat(500),
        state: 'in_progress',
      });
    }
    await canvas.live('a'.repeat(CHUNK_BUDGET * 2), 'x'.repeat(500));
    const total = (body: OutMessage) =>
      'components' in body ? textLength(body.components) : 0;
    for (const message of discord.inThread(THREAD))
      expect(total(message.body)).toBeLessThanOrEqual(TEXT_CAP);
    await canvas.final('a'.repeat(CHUNK_BUDGET * 2), 'done');
    for (const message of discord.inThread(THREAD))
      expect(total(message.body)).toBeLessThanOrEqual(TEXT_CAP);
  });
});

describe("a card's footer", () => {
  test('counts the tools the agent called, and not the sandbox card', async () => {
    const clock = new FakeClock();
    const discord = new FakeDiscord();
    const canvas = new DiscordCanvas(discord, THREAD, 'k', clock);
    await canvas.tool?.({
      id: SANDBOX_CARD_ID,
      title: 'sandbox ready',
      state: 'complete',
    });
    await canvas.tool?.({ id: 'c1', title: '$ ls', state: 'complete' });
    await canvas.final('done', 'done');
    expect(discord.inThread(THREAD).at(-1)?.subtext).toEqual([
      '-# ✓ 1 tool · 0s',
    ]);
  });

  test('collapses repeated tool lines, trims /workspace prefixes, adds kthx links, and tracks lastMessageId', async () => {
    const clock = new FakeClock();
    const discord = new FakeDiscord();
    const sessionUrl = `https://kthx.example/mate/discord%3A${THREAD}`;
    const canvas = new DiscordCanvas(discord, THREAD, 'k', clock, sessionUrl);
    expect(tidyLine('$ cd /workspace && bun test')).toBe('$ bun test');
    expect(tidyLine('$ cd /workspace/apps/mate && sed -n 1p')).toBe(
      '$ [apps/mate] sed -n 1p',
    );
    await canvas.tool?.({
      id: 't1',
      title: 'edit apps/mate/test/web.test.ts',
      state: 'complete',
    });
    await canvas.tool?.({
      id: 't2',
      title: 'edit apps/mate/test/web.test.ts',
      state: 'complete',
    });
    await canvas.tool?.({
      id: 't3',
      title: 'edit apps/mate/test/web.test.ts',
      state: 'complete',
    });
    await canvas.tool?.({
      id: 't4',
      title: '$ cd /workspace/apps/mate && bun test',
      state: 'in_progress',
    });
    await clock.advance(5_000);
    await canvas.live('working', null);
    const liveCard = discord.inThread(THREAD).at(-1)!;
    expect(liveCard.subtext).toEqual([
      '-# ⟳ 4 tools · 5s',
      '-# ✓ edit apps/mate/test/web.test.ts (×3)',
      '-# ⟳ $ [apps/mate] bun test',
    ]);
    const row = stopRow('k', sessionUrl);
    expect(row.components).toHaveLength(2);
    expect(row.components[1]).toMatchObject({
      style: 5,
      label: 'Open in kthx',
      url: sessionUrl,
    });
    await canvas.final('all set', 'done');
    expect(canvas.lastMessageId()).toBe(discord.inThread(THREAD).at(-1)!.id);
    expect(discord.inThread(THREAD).at(-1)?.subtext).toEqual([
      `-# ✓ 4 tools · 5s · [Open in kthx](${sessionUrl})`,
    ]);
    expect(discordWebReply(`${DISCORD_WEB_REPLY_LABEL}hello web`)).toBe(
      'hello web',
    );
    expect(discordWebReply('plain discord message')).toBeNull();
  });

  test('renders nested subagent call lines with role, model, branch, and summary', async () => {
    const clock = new FakeClock();
    const discord = new FakeDiscord();
    const canvas = new DiscordCanvas(discord, THREAD, 'k', clock);
    await canvas.tool?.({
      id: 'subagent:1-alpha',
      title: 'subagent (implementer): fix auth',
      state: 'in_progress',
      subagentId: '1-alpha',
      subagent: {
        id: '1-alpha',
        role: 'implementer',
        model: 'openai-codex/gpt-6-sol',
        isolation: 'worktree',
        status: 'running',
        branch: 'mate/sub/1-alpha',
        currentTool: 'edit src/auth.ts',
        toolCount: 2,
        turns: 1,
        costUsd: 0.012,
        summary: null,
      },
    });
    await canvas.live('working', null);
    const liveLines = discord.inThread(THREAD).at(-1)!.subtext.join('\n');
    expect(liveLines).toContain('[implementer · openai-codex/gpt-6-sol]');
    expect(liveLines).toContain('mate/sub/1-alpha');
    expect(liveLines).toContain('edit src/auth.ts');

    await canvas.tool?.({
      id: 'subagent:1-alpha',
      title: 'subagent (implementer): fix auth',
      state: 'complete',
      subagentId: '1-alpha',
      subagent: {
        id: '1-alpha',
        role: 'implementer',
        model: 'openai-codex/gpt-6-sol',
        isolation: 'worktree',
        status: 'done',
        branch: 'mate/sub/1-alpha',
        currentTool: null,
        toolCount: 4,
        turns: 2,
        costUsd: 0.025,
        summary: 'Fixed token verification',
      },
    });
    await canvas.live('done work', null);
    const doneLines = discord.inThread(THREAD).at(-1)!.subtext.join('\n');
    expect(doneLines).toContain('Fixed token verification');
    await canvas.final('all set', 'done');
  });
});

describe('a whisper', () => {
  test('opens the DM channel with the user and posts there, mentioning nobody', async () => {
    const calls: unknown[][] = [];
    const api = {
      users: {
        createDM: async (userId: string) => {
          calls.push(['createDM', userId]);
          return { id: 'dm-channel' };
        },
      },
      channels: {
        createMessage: async (channelId: string, body: unknown) => {
          calls.push(['createMessage', channelId, body]);
          return { id: 'dm-message' };
        },
      },
    } as unknown as API;
    const id = await discordOver(api).directMessage(OWNER, {
      content: 'the code',
    });
    expect(id).toBe('dm-message');
    expect(calls).toEqual([
      ['createDM', OWNER],
      [
        'createMessage',
        'dm-channel',
        {
          content: 'the code',
          components: [],
          allowed_mentions: { parse: [] },
        },
      ],
    ]);
  });

  test('from the surface is a DM in full words, and nothing lands in the thread', async () => {
    const discord = new FakeDiscord();
    const channel = discord.channel({
      me: 'bot',
      allowedUserIds: new Set([OWNER]),
      allowedChannelIds: new Set([CHANNEL]),
    });
    await channel.whisper?.(discordThread(THREAD, CHANNEL), OWNER, 'the code');
    expect(discord.dms).toEqual([{ userId: OWNER, content: 'the code' }]);
    expect(discord.messages).toEqual([]);
  });
});

describe('a wait as a human reads it', () => {
  test('is seconds, then minutes and seconds', () => {
    expect(duration(0)).toBe('0s');
    expect(duration(45_900)).toBe('45s');
    expect(duration(185_000)).toBe('3m 05s');
  });
});

class RecordingInbox implements Inbox {
  readonly channels: Channel[] = [];
  readonly adopted: ThreadRef[] = [];
  readonly messages: Inbound[] = [];
  readonly stops: { key: string; userId: string }[] = [];
  readonly archived: ThreadRef[] = [];
  readonly deleted: ThreadRef[] = [];

  get channelNames(): ChannelName[] {
    return this.channels.map((channel) => channel.name);
  }
  async add(channel: Channel): Promise<void> {
    this.channels.push(channel);
  }
  adopt(ref: ThreadRef): void {
    this.adopted.push(ref);
  }
  async onMessage(message: Inbound): Promise<void> {
    this.messages.push(message);
  }
  async onStop(
    key: string,
    userId: string,
    ack: () => Promise<void>,
  ): Promise<void> {
    await ack();
    this.stops.push({ key, userId });
  }
  async onThreadArchived(ref: ThreadRef): Promise<void> {
    this.archived.push(ref);
  }
  async onThreadDeleted(ref: ThreadRef): Promise<void> {
    this.deleted.push(ref);
  }
}

const BOT = '1509024936717455000';
const APP = '1509024936717455001';
const EXTRA_GUILD = '1509024936717455002';
const VOICE_CHANNEL = '1509024937422356999';

async function bridged(voice: Voice) {
  const frames: string[] = [];
  const socket = {
    send: (text: string) => {
      frames.push(text);
    },
    close: () => {},
  };
  voice.attach(socket);
  await voice.receive(
    socket,
    JSON.stringify({ type: 'ready', protocol: 1, version: 'test' }),
  );
  const sent = () => frames.map((frame) => JSON.parse(frame).type as string);
  return { socket, frames, sent };
}

const slash = (name: string, userId = OWNER) => ({
  id: 'i-2',
  token: 'tok',
  type: InteractionType.ApplicationCommand,
  guild_id: GUILD,
  data: { name },
  channel: { id: CHANNEL },
  member: { user: { id: userId } },
});

async function listening(
  options: {
    commands?: string[];
    failCommands?: Error;
    extraGuild?: boolean;
    voices?: readonly VoiceOption[];
  } = {},
) {
  const gateway = new FakeGateway();
  const discord = new FakeDiscord(BOT);
  const inbox = new RecordingInbox();
  const log = new RecordingLog();
  const overwrites: unknown[] = [];
  const guildCommands: string[][] = [];
  const clock = new FakeClock();
  const voice = new Voice({
    guildId: GUILD,
    voiceGuildIds: options.extraGuild ? new Set([EXTRA_GUILD]) : undefined,
    allowedUserIds: new Set([OWNER]),
    allowedChannelIds: new Set([CHANNEL, VOICE_CHANNEL]),
    gateway: { send: async () => {} },
    clock,
    log,
    voices: options.voices,
    post: async (channelId, line) => {
      await discord.createMessage(channelId, { content: line });
    },
  });
  const listener = discordListener({
    gateway,
    api: discord,
    commands: {
      getGlobalCommands: async () => {
        if (options.failCommands) throw options.failCommands;
        return (options.commands ?? []).map((name, i) => ({
          id: `${i}`,
          name,
        })) as never;
      },
      bulkOverwriteGlobalCommands: async (_id, body) => {
        overwrites.push(body);
        return [] as never;
      },
      bulkOverwriteGuildCommands: async (_id, _guild, body) => {
        guildCommands.push(body.map((command) => command.name));
        return [] as never;
      },
    },
    guildId: GUILD,
    voiceGuildIds: options.extraGuild ? new Set([EXTRA_GUILD]) : undefined,
    allowedUserIds: new Set([OWNER]),
    allowedChannelIds: new Set([CHANNEL]),
    clock,
    log,
    voice,
    voices: options.voices,
  });
  await listener.start(inbox);
  const ready = async () => {
    gateway.dispatch(GatewayDispatchEvents.Ready, {
      user: { id: BOT, username: 'mate' },
      application: { id: APP },
      guilds: [{ id: GUILD }],
    });
    await settle();
  };
  return {
    gateway,
    discord,
    inbox,
    log,
    overwrites,
    guildCommands,
    listener,
    ready,
    voice,
  };
}

const gatewayMessage = (overrides: Record<string, unknown> = {}) => ({
  id: 'm-1',
  guild_id: GUILD,
  channel_id: THREAD,
  author: { id: OWNER },
  content: 'hello',
  mentions: [],
  ...overrides,
});

const stopPress = (overrides: Record<string, unknown> = {}) => ({
  id: 'i-1',
  token: 'tok',
  type: InteractionType.MessageComponent,
  data: {
    component_type: ComponentType.Button,
    custom_id: `stop:${discordKey(THREAD)}`,
  },
  member: { user: { id: OWNER } },
  ...overrides,
});

describe('the gateway listener', () => {
  test('connects only once the identify budget allows', async () => {
    const gateway = new FakeGateway();
    let open = () => {};
    gateway.gateBudget = new Promise((resolve) => {
      open = resolve;
    });
    const listener = discordListener({
      gateway,
      api: new FakeDiscord(BOT),
      commands: {
        getGlobalCommands: async () => [] as never,
        bulkOverwriteGlobalCommands: async () => [] as never,
        bulkOverwriteGuildCommands: async () => [] as never,
      },
      guildId: GUILD,
      allowedUserIds: new Set([OWNER]),
      allowedChannelIds: new Set([CHANNEL]),
      clock: new FakeClock(),
      log: new RecordingLog(),
    });
    const started = listener.start(new RecordingInbox());
    await settle();
    expect(gateway.connects).toBe(0);
    open();
    await started;
    expect(gateway.connects).toBe(1);
    await listener.close();
    expect(gateway.destroys).toBe(1);
  });

  test('stop leaves the gateway at once with a reason, and close waits for that leave', async () => {
    const { gateway, listener, ready } = await listening();
    await ready();
    expect(gateway.leaves).toEqual([]);
    listener.stop();
    expect(gateway.leaves).toHaveLength(1);
    expect(gateway.leaves[0]?.reason).toBeTruthy();
    await listener.close();
    expect(gateway.leaves).toHaveLength(1);
    expect(gateway.destroys).toBe(1);
  });

  test('adds the Discord surface on Ready, as the bot, and clears global commands', async () => {
    const { inbox, overwrites, log, ready } = await listening({
      commands: ['help'],
    });
    expect(inbox.channels).toEqual([]);
    await ready();
    expect(inbox.channelNames).toEqual(['discord']);
    expect(inbox.channels[0]?.me).toBe(BOT);
    expect(inbox.channels[0]?.allowedUserIds).toEqual(new Set([OWNER]));
    expect(overwrites).toEqual([[]]);
    expect(log.of('ready')[0]?.fields).toMatchObject({
      userId: BOT,
      applicationId: APP,
      channels: ['discord'],
    });
  });

  test('adds the surface after a resume too, asking the API who the bot is', async () => {
    const { inbox, discord, guildCommands, log, gateway, ready } =
      await listening();
    discord.identity = { userId: BOT, username: 'mate', applicationId: APP };
    gateway.dispatch(GatewayDispatchEvents.Resumed, {} as never);
    await settle();
    expect(inbox.channelNames).toEqual(['discord']);
    expect(inbox.channels[0]?.me).toBe(BOT);
    expect(guildCommands).toEqual([
      ['join', 'leave', 'voice', 'voice-transcript'],
    ]);
    expect(log.of('ready')[0]?.fields).toMatchObject({
      how: 'resumed',
      userId: BOT,
      applicationId: APP,
    });
    await ready();
    expect(inbox.channelNames).toEqual(['discord']);
    expect(log.of('ready')).toHaveLength(1);
  });

  test('keeps the surface when the command cleanup fails', async () => {
    const { inbox, log, ready } = await listening({
      failCommands: new Error('429'),
    });
    await ready();
    expect(inbox.channelNames).toEqual(['discord']);
    expect(log.of('global command cleanup failed')).toHaveLength(1);
  });

  test("adopts the guild's active threads that mate owns, and no others", async () => {
    const { gateway, inbox, ready } = await listening();
    await ready();
    gateway.dispatch(GatewayDispatchEvents.GuildCreate, {
      id: GUILD,
      channels: [{ id: CHANNEL, name: 'mate' }],
      threads: [
        { id: 't-own', owner_id: BOT, parent_id: CHANNEL },
        { id: 't-other', owner_id: OWNER, parent_id: CHANNEL },
        { id: 't-orphan', owner_id: BOT, parent_id: null },
      ],
    });
    await settle();
    expect(inbox.adopted).toEqual([discordThread('t-own', CHANNEL)]);
  });

  test("ignores a guild that is not Crew's", async () => {
    const { gateway, inbox, log, ready } = await listening();
    await ready();
    gateway.dispatch(GatewayDispatchEvents.GuildCreate, {
      id: '2',
      channels: [],
      threads: [{ id: 't-own', owner_id: BOT, parent_id: CHANNEL }],
    });
    await settle();
    expect(inbox.adopted).toEqual([]);
    expect(log.of("ignoring a guild that is not Crew's")).toHaveLength(1);
  });

  test('adopts and joins a thread mate opens, and only that', async () => {
    const { gateway, discord, inbox, ready } = await listening();
    await ready();
    const created = (overrides: Record<string, unknown>) =>
      gateway.dispatch(GatewayDispatchEvents.ThreadCreate, {
        id: THREAD,
        guild_id: GUILD,
        owner_id: BOT,
        parent_id: CHANNEL,
        ...overrides,
      });
    created({ owner_id: OWNER });
    created({ guild_id: '2' });
    created({ parent_id: null });
    await settle();
    expect(inbox.adopted).toEqual([]);
    expect(discord.joined).toEqual([]);
    created({});
    await settle();
    expect(inbox.adopted).toEqual([discordThread(THREAD, CHANNEL)]);
    expect(discord.joined).toEqual([THREAD]);
  });

  test('reports an archived thread, and not one merely updated', async () => {
    const { gateway, inbox } = await listening();
    gateway.dispatch(GatewayDispatchEvents.ThreadUpdate, {
      id: THREAD,
      parent_id: CHANNEL,
      thread_metadata: { archived: false },
    });
    gateway.dispatch(GatewayDispatchEvents.ThreadUpdate, {
      id: THREAD,
      parent_id: CHANNEL,
      thread_metadata: { archived: true },
    });
    await settle();
    expect(inbox.archived).toEqual([discordThread(THREAD, CHANNEL)]);
  });

  test('reports a deleted thread', async () => {
    const { gateway, inbox } = await listening();
    gateway.dispatch(GatewayDispatchEvents.ThreadDelete, {
      id: THREAD,
      parent_id: CHANNEL,
    });
    await settle();
    expect(inbox.deleted).toEqual([discordThread(THREAD, CHANNEL)]);
  });

  test("delivers a message from Crew's guild, mentioning mate when it names the bot", async () => {
    const { gateway, inbox, ready } = await listening();
    await ready();
    gateway.dispatch(
      GatewayDispatchEvents.MessageCreate,
      gatewayMessage({ mentions: [{ id: BOT }] }),
    );
    gateway.dispatch(
      GatewayDispatchEvents.MessageCreate,
      gatewayMessage({ id: 'm-2', author: { id: OWNER, bot: true } }),
    );
    gateway.dispatch(
      GatewayDispatchEvents.MessageCreate,
      gatewayMessage({ id: 'm-3', guild_id: '2' }),
    );
    gateway.dispatch(
      GatewayDispatchEvents.MessageCreate,
      gatewayMessage({ id: 'm-4', guild_id: undefined }),
    );
    await settle();
    expect(inbox.messages).toEqual([
      {
        channel: 'discord',
        id: 'm-1',
        chat: THREAD,
        threadId: THREAD,
        authorId: OWNER,
        authorIsBot: false,
        content: 'hello',
        mentionsMe: true,
      },
      {
        channel: 'discord',
        id: 'm-2',
        chat: THREAD,
        threadId: THREAD,
        authorId: OWNER,
        authorIsBot: true,
        content: 'hello',
        mentionsMe: false,
      },
    ]);
  });

  test("turns a Stop press into its thread's key and presser, acked through the interaction", async () => {
    const { gateway, discord, inbox } = await listening();
    gateway.dispatch(GatewayDispatchEvents.InteractionCreate, stopPress());
    gateway.dispatch(
      GatewayDispatchEvents.InteractionCreate,
      stopPress({ id: 'i-2', member: undefined, user: { id: 'dm-user' } }),
    );
    await settle();
    expect(inbox.stops).toEqual([
      { key: discordKey(THREAD), userId: OWNER },
      { key: discordKey(THREAD), userId: 'dm-user' },
    ]);
    expect(discord.acks).toEqual(['i-1', 'i-2']);
  });

  test('ignores every interaction that is not a Stop button', async () => {
    const { gateway, discord, inbox } = await listening();
    gateway.dispatch(
      GatewayDispatchEvents.InteractionCreate,
      stopPress({ type: InteractionType.ApplicationCommand }),
    );
    gateway.dispatch(
      GatewayDispatchEvents.InteractionCreate,
      stopPress({
        data: {
          component_type: ComponentType.StringSelect,
          custom_id: `stop:${discordKey(THREAD)}`,
        },
      }),
    );
    gateway.dispatch(
      GatewayDispatchEvents.InteractionCreate,
      stopPress({
        data: { component_type: ComponentType.Button, custom_id: 'other' },
      }),
    );
    await settle();
    expect(inbox.stops).toEqual([]);
    expect(discord.acks).toEqual([]);
  });

  test('delivers nothing once stopped', async () => {
    const { gateway, discord, inbox, listener, ready } = await listening();
    await ready();
    listener.stop();
    gateway.dispatch(
      GatewayDispatchEvents.MessageCreate,
      gatewayMessage({ mentions: [{ id: BOT }] }),
    );
    gateway.dispatch(GatewayDispatchEvents.InteractionCreate, stopPress());
    gateway.dispatch(GatewayDispatchEvents.ThreadDelete, {
      id: THREAD,
      parent_id: CHANNEL,
    });
    await settle();
    expect(inbox.messages).toEqual([]);
    expect(inbox.stops).toEqual([]);
    expect(inbox.deleted).toEqual([]);
    expect(discord.acks).toEqual([]);
  });
});

function textLength(
  components: readonly APIMessageTopLevelComponent[],
): number {
  return components.reduce((sum, component) => {
    if (component.type === ComponentType.TextDisplay)
      return sum + component.content.length;
    if (component.type === ComponentType.Container)
      return sum + textLength(component.components);
    if (component.type === ComponentType.ActionRow)
      return (
        sum +
        component.components.reduce(
          (n, button) =>
            n + ('label' in button ? (button.label?.length ?? 0) : 0),
          0,
        )
      );
    return sum;
  }, 0);
}

describe('the voice commands', () => {
  test('are registered as guild commands at every READY', async () => {
    const { guildCommands, ready } = await listening();
    await ready();
    expect(guildCommands).toEqual([
      ['join', 'leave', 'voice', 'voice-transcript'],
    ]);
  });

  test('the owner can select a voice channel on a configured second server without opening a text thread', async () => {
    const { gateway, guildCommands, voice, ready, discord } = await listening({
      extraGuild: true,
    });
    await ready();
    const bridge = await bridged(voice);
    expect(guildCommands).toHaveLength(2);
    const join = {
      ...slash('join'),
      guild_id: EXTRA_GUILD,
      data: {
        name: 'join',
        options: [
          {
            type: ApplicationCommandOptionType.Channel,
            name: 'channel',
            value: VOICE_CHANNEL,
          },
        ],
        resolved: {
          channels: { [VOICE_CHANNEL]: { type: ChannelType.GuildVoice } },
        },
      },
    };
    gateway.dispatch(GatewayDispatchEvents.InteractionCreate, {
      ...join,
      guild_id: 'unconfigured',
    });
    gateway.dispatch(GatewayDispatchEvents.InteractionCreate, join);
    await settle();
    expect(discord.whispers.map((w) => w.line)).toEqual([
      'voice is for the owner',
      'on my way',
    ]);
    expect(voice.current).toMatchObject({
      guildId: EXTRA_GUILD,
      channelId: VOICE_CHANNEL,
      originChannelId: null,
    });
    expect(bridge.sent()).toEqual(['hello', 'join']);
  });

  test('only the owner can change voice transcripts, which default off', async () => {
    const { gateway, discord, voice, ready } = await listening();
    await ready();
    const setting = (userId: string, enabled: boolean) => ({
      ...slash('voice-transcript', userId),
      data: {
        name: 'voice-transcript',
        options: [
          {
            type: ApplicationCommandOptionType.Boolean,
            name: 'enabled',
            value: enabled,
          },
        ],
      },
    });
    gateway.dispatch(
      GatewayDispatchEvents.InteractionCreate,
      setting('stranger', true),
    );
    expect(voice.transcripts()).toBe('Voice transcripts are not copied.');
    gateway.dispatch(
      GatewayDispatchEvents.InteractionCreate,
      setting(OWNER, true),
    );
    await settle();
    gateway.dispatch(
      GatewayDispatchEvents.InteractionCreate,
      setting(OWNER, false),
    );
    await settle();
    expect(discord.whispers.map((w) => w.line)).toEqual([
      'voice is for the owner',
      'Voice transcripts are copied to the home call thread.',
      'Voice transcripts are not copied.',
    ]);
  });

  test('/voice and /join voice: select configured voices for the owner only', async () => {
    const voices = [
      { id: 'pvc', label: 'PVC', voiceId: 'WxSn1mAg3IRQM6KmJoAQ' },
      { id: 'spuds', label: 'Spuds Oxley', voiceId: 'NOpBlnGInO9m6vDvFkFC' },
      { id: 'vector', label: 'Vector', voiceId: 'NoiYxL9g25M4orC8Q0ls' },
    ];
    const voiced = await listening({ voices });
    await voiced.ready();
    await bridged(voiced.voice);
    voiced.gateway.dispatch(
      GatewayDispatchEvents.InteractionCreate,
      slash('voice', 'stranger'),
    );
    voiced.gateway.dispatch(
      GatewayDispatchEvents.InteractionCreate,
      slash('voice', OWNER),
    );
    voiced.gateway.dispatch(GatewayDispatchEvents.InteractionCreate, {
      ...slash('voice', OWNER),
      data: {
        name: 'voice',
        options: [
          {
            type: ApplicationCommandOptionType.String,
            name: 'name',
            value: 'spuds',
          },
        ],
      },
    });
    voiced.gateway.dispatch(GatewayDispatchEvents.InteractionCreate, {
      ...slash('join', OWNER),
      data: {
        name: 'join',
        options: [
          {
            type: ApplicationCommandOptionType.Channel,
            name: 'channel',
            value: VOICE_CHANNEL,
          },
          {
            type: ApplicationCommandOptionType.String,
            name: 'voice',
            value: 'vector',
          },
        ],
        resolved: {
          channels: { [VOICE_CHANNEL]: { type: ChannelType.GuildVoice } },
        },
      },
    });
    await settle();
    expect(voiced.discord.whispers.map((w) => w.line)).toEqual([
      'voice is for the owner',
      'Current voice: PVC (pvc). Available: PVC (pvc), Spuds Oxley (spuds), Vector (vector).',
      'Voice switched to Spuds Oxley.',
      'on my way',
    ]);
    expect(voiced.voice.currentVoiceId()).toBe('NoiYxL9g25M4orC8Q0ls');
  });

  test('/join refuses a non-owner, and the owner outside a voice channel', async () => {
    const { gateway, discord, voice, ready } = await listening();
    await ready();
    await bridged(voice);
    gateway.dispatch(
      GatewayDispatchEvents.InteractionCreate,
      slash('join', 'stranger'),
    );
    gateway.dispatch(GatewayDispatchEvents.InteractionCreate, slash('join'));
    await settle();
    expect(discord.whispers.map((w) => w.line)).toEqual([
      'voice is for the owner',
      'join a voice channel first',
    ]);
  });

  test('/join sends the bridge after the owner, and /leave ends the call', async () => {
    const { gateway, discord, voice, ready } = await listening();
    await ready();
    const bridge = await bridged(voice);
    gateway.dispatch(GatewayDispatchEvents.VoiceStateUpdate, {
      guild_id: GUILD,
      user_id: OWNER,
      channel_id: VOICE_CHANNEL,
    });
    gateway.dispatch(GatewayDispatchEvents.InteractionCreate, slash('join'));
    await settle();
    expect(discord.whispers.map((w) => w.line)).toEqual(['on my way']);
    expect(bridge.sent()).toEqual(['hello', 'join']);
    expect(voice.current?.channelId).toBe(VOICE_CHANNEL);
    gateway.dispatch(GatewayDispatchEvents.InteractionCreate, slash('leave'));
    await settle();
    expect(bridge.sent()).toEqual(['hello', 'join', 'leave']);
  });

  test('a mention saying only join is a command, not a prompt', async () => {
    const { gateway, discord, inbox, voice, ready } = await listening();
    await ready();
    await bridged(voice);
    gateway.dispatch(
      GatewayDispatchEvents.MessageCreate,
      gatewayMessage({
        content: `<@${BOT}> join`,
        mentions: [{ id: BOT }],
        channel_id: CHANNEL,
      }),
    );
    await settle();
    expect(inbox.messages).toHaveLength(0);
    expect(discord.messages.map((m) => spoken(m.body))).toEqual([
      'join a voice channel first',
    ]);
  });

  test("relays the bot's own voice state and the voice server to the bridge", async () => {
    const { gateway, voice, ready } = await listening();
    await ready();
    const bridge = await bridged(voice);
    gateway.dispatch(GatewayDispatchEvents.VoiceStateUpdate, {
      guild_id: GUILD,
      user_id: OWNER,
      channel_id: VOICE_CHANNEL,
    });
    gateway.dispatch(GatewayDispatchEvents.VoiceStateUpdate, {
      guild_id: GUILD,
      user_id: BOT,
      channel_id: VOICE_CHANNEL,
      session_id: 's',
    });
    gateway.dispatch(GatewayDispatchEvents.VoiceServerUpdate, {
      guild_id: GUILD,
      token: 't',
      endpoint: 'x.discord.media:443',
    });
    await settle();
    expect(bridge.sent()).toEqual(['hello', 'voice_state', 'voice_server']);
  });
});
