import { describe, expect, test } from 'bun:test';
import type { ThreadRow } from '../src/thread-store.ts';
import { type ArchiveSource, OwnerArchive } from '../src/web-archive.ts';

const row = {
  ref: { surface: 'slack', channelId: 'C1', id: '1760000000.000001' },
  key: 'slack:C1:1760000000.000001',
} as ThreadRow;

const source: ArchiveSource = {
  botId: 'BOT',
  rootAuthor: async () => 'OWNER',
  messages: async () => [
    {
      id: '1760000002.000001',
      authorId: 'BOT',
      authorName: 'mate',
      authorIsBot: true,
      content: 'Hello',
    },
    {
      id: '1760000001.000001',
      authorId: 'OTHER',
      authorName: 'Other',
      authorIsBot: false,
      content: 'Private reply',
    },
    {
      id: '1760000000.000001',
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
      new Map([['slack', 'OWNER']]),
      new Map([['slack', source]]),
    );
    expect(await archive.owns(row, 'owner')).toBe(true);
    expect(await archive.owns(row, 'other')).toBe(false);
    expect(
      await new OwnerArchive(
        'owner',
        new Map([['slack', 'ANOTHER']]),
        new Map([['slack', source]]),
      ).owns(row, 'owner'),
    ).toBe(false);
    expect(
      await new OwnerArchive(
        'owner',
        new Map([['slack', 'OWNER']]),
        new Map([
          [
            'slack',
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

  test('does not include anyone else’s reply in the owner’s archive', async () => {
    const archive = new OwnerArchive(
      'owner',
      new Map([['slack', 'OWNER']]),
      new Map([['slack', source]]),
    );
    const messages = await archive.page(row, undefined, 50);
    expect(messages.map((message) => message.text)).toEqual(['Hi', 'Hello']);
    expect(messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
    ]);
  });
});
