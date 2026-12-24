import { expect, test } from 'bun:test';
import { api } from '../../src/web/views/mate/lib/api.ts';
import {
  reviewTransfers,
  runTransfers,
} from '../../src/web/views/sites/bulk-owner.tsx';

const owner = 'agent@example.test';
const signedInAs = 'human@example.test';
function fixture() {
  const items = Array.from({ length: 23 }, (_, i) => ({
    name: `site-${i}`,
    owner,
  }));
  items.push({ name: 'other', owner: 'other@example.test' });
  const client = {
    ...api,
    transferInventory: async () => ({ items, signedInAs }),
    siteGrants: async (site: string) => ({
      site,
      owner: items.find((i) => i.name === site)?.owner ?? '',
      visibility: 'private' as const,
      items: [
        {
          site,
          subject: owner,
          role: 'editor' as const,
          grantedBy: owner,
          createdAt: '',
          updatedAt: '',
        },
      ],
    }),
    transferSiteOwner: async (site: string, to: string, expected?: string) => {
      const item = items.find((i) => i.name === site);
      if (!item || item.owner !== expected) throw new Error('stale');
      item.owner = to;
      return { owner: to };
    },
  };
  return { items, client };
}
test('transfers only reviewed sites and verifies each retained grant', async () => {
  const { client, items } = fixture();
  const plan = await reviewTransfers(owner, client);
  expect(plan.names).toHaveLength(23);
  items.push({ name: 'added-later', owner });
  const done: string[] = [];
  await runTransfers(plan, (name) => done.push(name), client);
  expect(done).toEqual(plan.names);
  expect(items.filter((i) => i.owner === signedInAs)).toHaveLength(23);
  expect(items.at(-1)?.owner).toBe(owner);
});
test('stops before a changed owner or missing editing grant', async () => {
  const { client, items } = fixture();
  const plan = await reviewTransfers(owner, client);
  items[0]!.owner = 'changed@example.test';
  await expect(runTransfers(plan, () => {}, client)).rejects.toThrow(
    'ownership changed',
  );
  items[0]!.owner = owner;
  const read = client.siteGrants;
  client.siteGrants = async (site) => ({ ...(await read(site)), items: [] });
  await expect(runTransfers(plan, () => {}, client)).rejects.toThrow(
    'editing grant',
  );
  expect(items[0]?.owner).toBe(owner);
});
