import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { Radio } from '../src/radio.ts';
import { PostgresThreadStore } from '../src/store.ts';
import { webRef } from '../src/web.ts';
import { withDatabase } from './db.ts';
import { silent } from './mp3-fixture.ts';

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
const allow = async () => true;
const token: string = crypto.randomUUID();

test('radio imports only named MP3s, atomically publishes pinned bytes and rolls back with fresh revisions', async () => {
  let data = silent;
  const radio = new Radio(
    database().sql,
    {
      readFiles: async (caller, site, paths) => {
        expect(caller).toEqual({
          ownerLogin: 'dj-agent@example.test',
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
  const run = (args: unknown) =>
    radio.command('dj-agent@example.test', args, allow);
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
    radio.command('dj-agent@example.test', publish, async () => ++checks === 1),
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
        'dj-agent@example.test',
        { action: 'preview', program: { ...plan, ...change } },
        allow,
      ),
    ).rejects.toThrow();
  await expect(
    radio.command(
      'dj-agent@example.test',
      { action: 'preview', program: plan },
      async () => false,
    ),
  ).rejects.toThrow();
  expect(reads).toBe(0);
});

async function studioRig(reader = async () => '') {
  const { sql } = database();
  const studio = await new PostgresThreadStore(sql).open(
    webRef(crypto.randomUUID()),
    'disco-studio',
    'jo',
  );
  const inbox = { data: silent, reads: [] as string[][] };
  const radio = new Radio(
    sql,
    {
      readFiles: async (_, name, paths = []) => {
        inbox.reads.push([...paths]);
        return {
          name,
          visibility: 'private',
          generation: 'one',
          files: paths.map((path) => ({
            path,
            encoding: 'base64',
            content: inbox.data.toString('base64'),
            contentType: 'audio/mpeg',
            size: inbox.data.length,
          })),
        };
      },
    },
    reader,
  );
  const tool = radio.tool(allow, studio, 'dj-agent@example.test');
  const run = async (args: Record<string, unknown>) => {
    const result = await tool.execute(args, {} as never, {} as never);
    if (result.kind !== undefined || result.isError)
      throw Error('radio tool failed');
    const part = result.output?.[0];
    if (part?.type !== 'text') throw Error('missing radio tool result');
    return JSON.parse(part.text);
  };
  return { sql, studio, inbox, radio, run };
}

test('direct programming requires a live reader and pinned preview, never stages approvals or exposes private listening', async () => {
  let verified = false;
  const { radio, studio, inbox, run } = await studioRig(async () =>
    verified ? 'a'.repeat(64) : '',
  );
  let remaining = Number.POSITIVE_INFINITY;
  const tool = radio.publishingTool(
    () => async () => --remaining >= 0,
    'dj-agent@example.test',
  );
  expect(tool.name).toBe('radio_publish');
  const invoke = (args: unknown) =>
    tool.execute(args, {} as never, {} as never);
  const preview = await run({ action: 'preview', program: plan });
  const publish = {
    action: 'publish',
    program: plan,
    expected: preview.revision,
    preview: preview.preview,
  };
  expect(await invoke(publish)).toMatchObject({ isError: true });
  verified = true;
  expect(await invoke({ action: 'listen', track: 'song' })).toMatchObject({
    isError: true,
  });
  expect(inbox.reads).toHaveLength(1);
  expect(await invoke({ ...publish, preview: '0'.repeat(64) })).toMatchObject({
    isError: true,
  });
  remaining = 1;
  expect(await invoke(publish)).toMatchObject({ isError: true });
  expect((await run({ action: 'status' })).revision).toBe(preview.revision);
  remaining = Number.POSITIVE_INFINITY;
  const published = await invoke(publish);
  expect(published.isError).not.toBe(true);
  expect(await radio.pending(studio)).toBeNull();
  expect((await run({ action: 'status' })).program).toEqual(preview.program);
  expect(await invoke(publish)).toMatchObject({ isError: true });

  const program = { ...plan, songsPerBreak: 5 };
  const next = await run({ action: 'preview', program });
  expect(
    (
      await invoke({
        ...publish,
        program,
        expected: next.revision,
        preview: next.preview,
      })
    ).isError,
  ).not.toBe(true);
  const live = await run({ action: 'status' });
  expect(live.program).toEqual(next.program);
  const rollback = { action: 'rollback', expected: live.revision };
  verified = false;
  expect(await invoke(rollback)).toMatchObject({ isError: true });
  expect((await run({ action: 'status' })).revision).toBe(live.revision);
  verified = true;
  expect((await invoke(rollback)).isError).not.toBe(true);
  expect((await run({ action: 'status' })).program).toEqual(preview.program);
  expect(await radio.pending(studio)).toBeNull();
  expect(await invoke(rollback)).toMatchObject({ isError: true });
});

test('radio tool publishes and rolls back directly with pinned previews and no proposal staging', async () => {
  const { studio, inbox, radio, run } = await studioRig();
  const program = {
    ...plan,
    assets: [...plan.assets, { id: 'a', kind: 'music', title: 'Second' }],
    stations: [['song', 'a'], [], []],
    links: { song: 'intro', a: 'intro' },
  };
  const preview = await run({ action: 'preview', program });
  const publish = {
    action: 'publish',
    program,
    expected: preview.revision,
    preview: preview.preview,
  };
  inbox.data = Buffer.concat([silent, silent]);
  await expect(run(publish)).rejects.toThrow();
  inbox.data = silent;
  const published = await run(publish);
  expect(published.revision).not.toBe(preview.revision);
  expect(await radio.pending(studio)).toBeNull();
  await expect(
    radio.approve(studio, crypto.randomUUID(), allow),
  ).rejects.toThrow();
  expect((await run({ action: 'status' })).program).toEqual(preview.program);

  const second = { ...plan, songsPerBreak: 5 };
  const next = await run({ action: 'preview', program: second });
  const live = await run({
    action: 'publish',
    program: second,
    preview: next.preview,
    expected: next.revision,
  });
  expect((await run({ action: 'status' })).program).toEqual(next.program);
  const rolled = await run({ action: 'rollback', expected: live.revision });
  expect(rolled.revision).not.toBe(live.revision);
  expect((await run({ action: 'status' })).program).toEqual(preview.program);
});

test('listen validates one inbox MP3 and rechecks access before attaching privately without publishing', async () => {
  const { studio, inbox, radio, run } = await studioRig();
  const before = await run({ action: 'status' });
  const saved: unknown[] = [];
  const audio = {
    add: async (target: unknown, name: string, data: Buffer) => {
      saved.push({ target, name, data });
      return 'ok' as const;
    },
  };
  const listen = { action: 'listen', track: 'song' };
  const invoke = (tool: ReturnType<Radio['tool']>, args = listen) =>
    tool.execute(args, {} as never, {} as never);
  const tool = radio.tool(allow, studio, 'dj-agent@example.test', audio);
  expect(
    await invoke(
      radio.tool(
        allow,
        { ...studio, person: null },
        'dj-agent@example.test',
        audio,
      ),
    ),
  ).toMatchObject({ isError: true });
  expect(
    await invoke(radio.tool(allow, studio, 'dj-agent@example.test')),
  ).toMatchObject({
    isError: true,
  });
  expect(await invoke(tool, { ...listen, track: '../song' })).toMatchObject({
    isError: true,
  });
  expect(inbox.reads).toHaveLength(0);
  inbox.data = Buffer.from('invalid');
  expect(await invoke(tool)).toMatchObject({ isError: true });
  inbox.data = silent;
  let checks = 0;
  expect(
    await invoke(
      radio.tool(
        async () => ++checks === 1,
        studio,
        'dj-agent@example.test',
        audio,
      ),
    ),
  ).toMatchObject({ isError: true });
  expect(saved).toHaveLength(0);
  const result = await invoke(tool);
  expect(result).toEqual({
    output: [
      {
        type: 'text',
        text: JSON.stringify({
          revision: before.revision,
          track: 'song',
          attached: true,
        }),
      },
    ],
  });
  expect(inbox.reads).toEqual([['song.mp3'], ['song.mp3'], ['song.mp3']]);
  expect(saved).toEqual([
    {
      target: { owner: 'jo', thread: studio.key },
      name: 'song.mp3',
      data: silent,
    },
  ]);
  expect(await radio.pending(studio)).toBeNull();
  expect(await run({ action: 'status' })).toEqual(before);
});

test('household publication pins private approval, full WAV and exact rotation', async () => {
  const wav = Buffer.alloc(44 + 32000 * 4 * 24);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(32000, 24);
  wav.writeUInt32LE(128000, 28);
  wav.writeUInt16LE(4, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  const catalogue = {
    version: 1,
    timeZone: 'America/Halifax',
    dayHours: [8, 21],
    songsPerBreak: 4,
    songsBetweenLinks: 2,
    dayOnly: [],
    links: {},
    ads: ['ad'],
    stations: ['Kettle & Keys', 'Porch Lights', 'Sleepy Circuits'].map(
      (name, id) => ({ name, id, rotation: ['0'] }),
    ),
    volumes: ['mack', 'vol2'].map((id) => ({
      id,
      title: id,
      order: ['ad', '0'],
      pauseAfter: { ad: 2 },
    })),
    assets: {
      '0': { title: 'A & B', kind: 'music', src: 'vol2/a.wav' },
      ad: { title: 'Spot', kind: 'ad', src: 'audio/ad.mp3' },
    },
  };
  let generation = '5';
  const radio = new Radio(
    database().sql,
    {
      readFiles: async (_, name, paths) => {
        const path = paths![0]!;
        const content =
          path === 'household.json'
            ? JSON.stringify({ generation: '5' })
            : path === 'program.json'
              ? JSON.stringify(catalogue)
              : path === 'vol2/a.wav'
                ? wav
                : silent;
        return {
          name,
          generation,
          visibility: name === 'radio-folly' ? 'household' : 'private',
          files: [
            {
              path,
              encoding: typeof content === 'string' ? 'utf8' : 'base64',
              content:
                typeof content === 'string'
                  ? content
                  : content.toString('base64'),
              size: content.length,
              contentType: 'application/octet-stream',
            },
          ],
        };
      },
    },
    async () => createHash('sha256').update(token).digest('hex'),
  );
  const run = () =>
    radio.command(
      'dj-agent@example.test',
      { action: 'preview', household: true },
      allow,
    );
  const preview = await run();
  if (!('preview' in preview)) throw Error();
  expect(preview.program).toMatchObject({
    version: 2,
    stations: [['0'], ['0'], ['0']],
    volumes: catalogue.volumes,
  });
  await radio.command(
    'dj-agent@example.test',
    {
      action: 'publish',
      household: true,
      preview: preview.preview,
      expected: preview.revision,
    },
    allow,
  );
  const response = await radio.feed(
    new Request(
      `https://example.test/api/radio-folly/blobs/${createHash('sha256').update(wav).digest('hex')}`,
      { headers: { Authorization: `Bearer ${token}` } },
    ),
  );
  expect(response.headers.get('Content-Type')).toBe('audio/wav');
  expect(Buffer.from(await response.arrayBuffer()).equals(wav)).toBe(true);
  generation = '6';
  await expect(run()).rejects.toThrow();
});
