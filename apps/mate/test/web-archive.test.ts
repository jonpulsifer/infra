import { describe, expect, test } from 'bun:test';
import type { ThreadRow } from '../src/thread-store.ts';
import { type ArchiveSource, OwnerArchive } from '../src/web-archive.ts';
import { FakeClock } from './support.ts';

const row = {
  ref: { channel: 'discord', chat: 'C1', thread: '1760000000000000001' },
  key: 'discord:C1:1760000000000000001',
} as ThreadRow;

const source: ArchiveSource = {
  botId: 'BOT',
  rootAuthor: async () => 'OWNER',
  messages: async () => [
    {
      id: '1760000002000000001',
      authorId: 'BOT',
      authorName: 'mate',
      authorIsBot: true,
      content: 'Hello',
    },
    {
      id: '1760000001000000001',
      authorId: 'OTHER',
      authorName: 'Other',
      authorIsBot: false,
      content: 'Private reply',
    },
    {
      id: '1760000000000000001',
      authorId: 'OWNER',
      authorName: 'Owner',
      authorIsBot: false,
      content: 'Hi',
    },
  ],
};

describe('the owner archive', () => {
  test('only trusts a platform root authored by the mapped owner', async () => {
    const archive = new OwnerArchive(
      'owner',
      new Map([['discord', 'OWNER']]),
      new Map([['discord', source]]),
    );
    expect(await archive.owns(row, 'owner')).toBe(true);
    expect(await archive.owns(row, 'owner', 'ANOTHER')).toBe(false);
    expect(await archive.owns(row, 'other')).toBe(false);
    expect(
      await new OwnerArchive(
        'owner',
        new Map([['discord', 'ANOTHER']]),
        new Map([['discord', source]]),
      ).owns(row, 'owner'),
    ).toBe(false);
    expect(
      await new OwnerArchive(
        'owner',
        new Map([['discord', 'OWNER']]),
        new Map([
          [
            'discord',
            {
              ...source,
              rootAuthor: async () => {
                throw new Error('unavailable');
              },
            },
          ],
        ]),
      ).owns(row, 'owner'),
    ).toBe(false);
  });

  test('pages through other participants without exposing their lines', async () => {
    const all = Array.from({ length: 201 }, (_, i) => ({
      id: `${1760000200 - i}000000001`,
      authorId: i % 50 === 0 ? 'OWNER' : 'OTHER',
      authorName: i % 50 === 0 ? 'Owner' : 'Other',
      authorIsBot: false,
      content: i % 50 === 0 ? `Mine ${i}` : 'Not mine',
    }));
    const paged: ArchiveSource = {
      ...source,
      messages: async (_row, before, limit) => {
        const start = before
          ? all.findIndex((item) => item.id === before) + 1
          : 0;
        return all.slice(start, start + limit);
      },
    };
    const archive = new OwnerArchive(
      'owner',
      new Map([['discord', 'OWNER']]),
      new Map([['discord', paged]]),
    );
    const newest = await archive.page(row, undefined, 2);
    expect(newest.messages.map((message) => message.text)).toEqual([
      'Mine 50',
      'Mine 0',
    ]);
    expect(newest.hasEarlier).toBe(true);
    const older = await archive.page(row, newest.messages[0]?.id, 2);
    expect(older.messages.map((message) => message.text)).toEqual([
      'Mine 150',
      'Mine 100',
    ]);
    expect(older.hasEarlier).toBe(true);
    expect(await archive.title(row)).not.toBe('Not mine');
  });

  test('does not include anyone else’s reply in the owner’s archive', async () => {
    const archive = new OwnerArchive(
      'owner',
      new Map([['discord', 'OWNER']]),
      new Map([['discord', source]]),
    );
    const { messages, hasEarlier } = await archive.page(row, undefined, 50);
    expect(messages.map((message) => message.text)).toEqual(['Hi', 'Hello']);
    expect(messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
    ]);
    expect(hasEarlier).toBe(false);
  });

  test('sends Discord web replies and caches positive ownership checks for 60s', async () => {
    const clock = new FakeClock();
    let rootChecks = 0;
    const posted: string[] = [];
    const discordRow = {
      ref: { channel: 'discord', chat: 'C1', thread: '1509024937422356777' },
      key: 'discord:1509024937422356777',
    } as ThreadRow;
    const archive = new OwnerArchive(
      'owner',
      new Map([['discord', 'DISCORD_OWNER']]),
      new Map([
        [
          'discord',
          {
            ...source,
            rootAuthor: async () => {
              rootChecks += 1;
              return 'DISCORD_OWNER';
            },
            postFromWeb: async (_row, _authorId, text) => {
              posted.push(text);
              return '1509024937422356999';
            },
          },
        ],
      ]),
      clock,
    );
    expect(await archive.owns(discordRow, 'owner')).toBe(true);
    expect(await archive.owns(discordRow, 'owner')).toBe(true);
    expect(rootChecks).toBe(1);
    await clock.advance(60_001);
    expect(await archive.owns(discordRow, 'owner')).toBe(true);
    expect(rootChecks).toBe(2);
    expect(
      await archive.sendDiscord(discordRow, 'owner', 'hi discord'),
    ).toEqual({
      id: '1509024937422356999',
      authorId: 'DISCORD_OWNER',
    });
    expect(posted).toEqual(['hi discord']);
  });
});
