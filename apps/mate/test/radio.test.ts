import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { Radio } from '../src/radio.ts';
import { withDatabase } from './db.ts';

const database = withDatabase();
const plan = {
  assets: [
    { id: 'song', kind: 'music', title: 'Song' },
    { id: 'intro', kind: 'dj', title: 'Intro' },
    { id: 'spot', kind: 'ad', title: 'Spot' },
  ],
  stations: [['song'], [], []],
  links: { song: 'intro' },
  ads: ['spot'],
  dayOnly: [],
  songsPerBreak: 4,
};
const frame = Buffer.concat([
  Buffer.from([255, 251, 144, 100]),
  Buffer.alloc(413),
]);
const silent = Buffer.concat(Array(40).fill(frame));
const allow = async () => true;
const token: string = crypto.randomUUID();

test('radio imports only named MP3s, atomically publishes pinned bytes and rolls back with fresh revisions', async () => {
  let data = silent;
  const radio = new Radio(
    database().sql,
    {
      readFiles: async (caller, site, paths) => {
        expect(caller).toEqual({
          ownerLogin: 'disco-studio-agent@kthx.dev',
          role: 'member',
          principalKind: 'agent',
        });
        expect(site).toBe('radio-folly-inbox');
        expect(paths).toEqual(['song.mp3', 'intro.mp3', 'spot.mp3']);
        return {
          name: site,
          visibility: 'private',
          generation: 'one',
          files: paths!.map((path) => ({
            path,
            encoding: 'base64',
            content: data.toString('base64'),
            contentType: 'audio/mpeg',
            size: data.length,
          })),
        };
      },
    },
    async () => createHash('sha256').update(token).digest('hex'),
  );
  const feed = (key = 'manifest.json', bearer = token, method = 'GET') =>
    radio.feed(
      new Request(`https://example.test/api/radio-folly/${key}`, {
        method,
        headers: { Authorization: `Bearer ${bearer}` },
      }),
    );
  expect((await feed()).status).toBe(404);
  const run = (args: unknown) => radio.command(args, allow);
  const preview = await run({ action: 'preview', program: plan });
  if (!('preview' in preview)) throw Error('preview missing');
  const publish = {
    action: 'publish',
    program: plan,
    preview: preview.preview,
    expected: preview.revision,
  };
  data = Buffer.concat([silent, silent]);
  await expect(run(publish)).rejects.toThrow();
  data = silent;
  let checks = 0;
  await expect(
    radio.command(publish, async () => ++checks === 1),
  ).rejects.toThrow();
  const attempts = await Promise.allSettled([run(publish), run(publish)]);
  expect(attempts.filter((a) => a.status === 'fulfilled')).toHaveLength(1);
  const first = await run({ action: 'status' });
  const current = await (await feed()).json();
  expect(current).toMatchObject({ version: 1, stations: plan.stations });
  const key = `blobs/${current.assets[0].sha256}`;
  expect(Buffer.from(await (await feed(key)).arrayBuffer())).toEqual(silent);
  expect((await feed(key, crypto.randomUUID())).status).toBe(404);
  expect((await feed(key, token, 'POST')).status).toBe(404);
  expect((await feed('blobs/not-a-digest')).status).toBe(404);
  expect((await feed('manifest.json?url=anything')).status).toBe(404);
  const empty = {
    ...plan,
    assets: [],
    stations: [[], [], []],
    ads: [],
    links: {},
  };
  const next = await run({ action: 'preview', program: empty });
  if (!('preview' in next)) throw Error('preview missing');
  const second = await run({
    action: 'publish',
    program: empty,
    expected: first.revision,
    preview: next.preview,
  });
  expect((await feed(key)).status).toBe(404);
  await expect(
    run({ action: 'rollback', expected: first.revision }),
  ).rejects.toThrow();
  const third = await run({ action: 'rollback', expected: second.revision });
  expect(third.revision).not.toBe(first.revision);
  expect(await (await feed()).json()).toEqual(current);
  expect((await feed(key)).status).toBe(200);
  data = Buffer.from('not mp3');
  await expect(run({ action: 'preview', program: plan })).rejects.toThrow();
});

test('radio rejects out-of-contract data before reading any source', async () => {
  let reads = 0;
  const radio = new Radio(
    database().sql,
    {
      readFiles: async () => {
        reads++;
        throw Error();
      },
    },
    async () => '',
  );
  for (const change of [
    { path: 'hi' },
    { links: { song: 'spot' } },
    { dayOnly: ['spot'] },
    { stations: [['../song'], [], []] },
    { assets: [{ kind: 'music', title: 'song', id: 'https://example.org' }] },
    { ads: ['missing'] },
    { songsPerBreak: 1 },
  ])
    await expect(
      radio.command(
        { action: 'preview', program: { ...plan, ...change } },
        allow,
      ),
    ).rejects.toThrow();
  await expect(
    radio.command({ action: 'preview', program: plan }, async () => false),
  ).rejects.toThrow();
  expect(reads).toBe(0);
});
