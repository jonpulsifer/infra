import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { Radio, type RadioProgram } from '../src/radio.ts';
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

async function studioRig() {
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
    async () => '',
  );
  const tool = radio.tool(allow, studio);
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

test('radio staging preserves link order for the preview hash and binds one approval to the same owner and session', async () => {
  const { sql, studio, inbox, radio, run } = await studioRig();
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
  const stage = async () => {
    expect(await run(publish)).toMatchObject({
      revision: preview.revision,
      pendingApproval: true,
    });
    const proposal = await radio.pending(studio);
    expect(proposal).toMatchObject({
      action: 'publish',
      expected: preview.revision,
      program: preview.program,
    });
    if (!proposal) throw Error('proposal missing');
    return proposal.id;
  };
  const replaced = await stage();
  const id = await stage();
  expect(id).not.toBe(replaced);
  await expect(radio.approve(studio, replaced, allow)).rejects.toThrow();
  for (const other of [
    { ...studio, person: 'other' },
    { ...studio, sessionId: crypto.randomUUID() },
    { ...studio, key: 'other' },
  ]) {
    expect(await radio.pending(other)).toBeNull();
    await expect(radio.approve(other, id, allow)).rejects.toThrow();
  }
  await expect(radio.approve(studio, id, async () => false)).rejects.toThrow();
  expect((await radio.pending(studio))?.id).toBe(id);
  await sql`UPDATE mate_radio_proposals SET expires=now() WHERE thread=${studio.key}`;
  expect(await radio.pending(studio)).toBeNull();
  await expect(radio.approve(studio, id, allow)).rejects.toThrow();

  const changed = await stage();
  inbox.data = Buffer.concat([silent, silent]);
  await expect(radio.approve(studio, changed, allow)).rejects.toThrow();
  inbox.data = silent;
  await expect(radio.approve(studio, changed, allow)).rejects.toThrow();
  const revoked = await stage();
  let checks = 0;
  await expect(
    radio.approve(studio, revoked, async () => ++checks < 3),
  ).rejects.toThrow();
  expect((await run({ action: 'status' })).revision).toBe(preview.revision);

  const valid = await stage();
  const published = await radio.approve(studio, valid, allow);
  expect(published.revision).not.toBe(preview.revision);
  expect(await radio.pending(studio)).toBeNull();
  await expect(radio.approve(studio, valid, allow)).rejects.toThrow();
  expect((await run({ action: 'status' })).program).toEqual(preview.program);

  const second = { ...plan, songsPerBreak: 5 };
  const next = await run({ action: 'preview', program: second });
  await run({
    action: 'publish',
    program: second,
    preview: next.preview,
    expected: next.revision,
  });
  const nextProposal = await radio.pending(studio);
  if (!nextProposal) throw Error('proposal missing');
  const live = await radio.approve(studio, nextProposal.id, allow);
  expect(
    await run({ action: 'rollback', expected: live.revision }),
  ).toMatchObject({ pendingApproval: true });
  const rollback = await radio.pending(studio);
  expect(rollback).toMatchObject({
    action: 'rollback',
    expected: live.revision,
    program: preview.program,
  });
  expect((await run({ action: 'status' })).program).toEqual(next.program);
  if (!rollback) throw Error('rollback missing');
  await radio.approve(studio, rollback.id, allow);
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
  const tool = radio.tool(allow, studio, audio);
  expect(
    await invoke(radio.tool(allow, { ...studio, person: null }, audio)),
  ).toMatchObject({ isError: true });
  expect(await invoke(radio.tool(allow, studio))).toMatchObject({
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
    await invoke(radio.tool(async () => ++checks === 1, studio, audio)),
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

async function householdRig() {
  const { sql, studio } = await studioRig();
  const take = crypto.randomUUID();
  await sql`INSERT INTO mate_audio_takes (id,owner,thread,name,audio) VALUES (${take},'jo',${studio.key},'Local.mp3',${silent})`;
  const site = {
    generation: 'one',
    login: 'jo@example.com' as string | undefined,
    revision: '0',
  };
  const releases: { program: RadioProgram; blobs: Record<string, string> }[] =
    [];
  const identity = {
    ownerLogin: 'disco-studio-agent@kthx.dev',
    role: 'member',
    principalKind: 'agent',
    createdBy: 'jo@example.com',
  } as const;
  const radio = new Radio(
    sql,
    {
      readFiles: async () => {
        throw Error('unexpected rack read');
      },
      radioStatus: async (caller, revision) => {
        expect(caller).toEqual(identity);
        return {
          generation: site.generation,
          revision: site.revision,
          program:
            releases[Number(revision ?? site.revision) - 1]?.program ?? null,
          history: releases
            .map((_, n) => ({
              revision: String(n + 1),
              at: new Date(0).toISOString(),
            }))
            .reverse(),
        };
      },
      releaseRadio: async (caller, body) => {
        expect(caller).toEqual(identity);
        expect(body.generation).toBe(site.generation);
        expect(body.expected).toBe(site.revision);
        releases.push(body);
        site.revision = String(releases.length);
        return { revision: site.revision };
      },
    },
    undefined,
    (person) => (person === 'jo' ? site.login : undefined),
  );
  const program = {
    ...plan,
    assets: plan.assets.map((a) => ({ ...a, take })),
    ui: { headline: 'Morning', accent: 'gold' },
  };
  const run = async (input: Record<string, unknown>) => {
    const result = await radio
      .tool(allow, studio)
      .execute({ target: 'household', ...input }, {} as never, {} as never);
    if (result.kind !== undefined || result.isError)
      throw Error('radio tool failed');
    const part = result.output?.[0];
    if (part?.type !== 'text') throw Error('missing result');
    expect(part.text).not.toContain(silent.toString('base64'));
    return JSON.parse(part.text);
  };
  const pending = async () => {
    const proposal = await radio.pending(studio);
    if (!proposal) throw Error('proposal missing');
    return proposal;
  };
  const publish = async (draft: unknown = program) => {
    const { preview, revision } = await run({
      action: 'preview',
      program: draft,
    });
    expect(
      await run({
        action: 'publish',
        program: draft,
        preview,
        expected: revision,
      }),
    ).toMatchObject({ pendingApproval: true });
    return pending();
  };
  const approve = (id: string, authorize = allow) =>
    radio.approve(studio, id, authorize, 'household');
  return {
    radio,
    sql,
    studio,
    take,
    site,
    releases,
    program,
    run,
    pending,
    publish,
    approve,
  };
}

test('household takes stay in the owner thread and do not open a rack without a reader', async () => {
  const { radio, sql, studio, take, site, program, run } = await householdRig();
  const other = await studioRig();
  const saved = crypto.randomUUID();
  const foreign = crypto.randomUUID();
  await sql`INSERT INTO mate_audio_takes (id,owner,thread,name,audio,saved) VALUES
    (${saved},'jo',${other.studio.key},'Saved.mp3',${silent},true),
    (${foreign},'another',${studio.key},'Private.mp3',${silent},true)`;
  expect((await run({ action: 'takes' })).takes).toEqual([
    { id: take, name: 'Local.mp3', bytes: silent.length },
  ]);
  for (const id of [saved, foreign]) {
    await expect(
      run({
        action: 'preview',
        program: {
          ...program,
          assets: program.assets.map((a) => ({ ...a, take: id })),
        },
      }),
    ).rejects.toThrow();
  }
  for (const target of ['rack', undefined]) {
    for (const action of ['status', 'listen', 'preview', 'publish', 'rollback'])
      await expect(
        radio.command({ target, action, program: plan }, allow, studio),
      ).rejects.toThrow();
  }
  expect(
    (
      await radio.feed(
        new Request('https://example.test/api/radio-folly/manifest.json', {
          headers: { Authorization: `Bearer ${token}` },
        }),
      )
    ).status,
  ).toBe(404);
  await expect(
    radio.command({ target: 'household', action: 'status' }, allow),
  ).rejects.toThrow();
  site.login = undefined;
  await expect(run({ action: 'takes' })).rejects.toThrow();
  await expect(run({ action: 'status' })).rejects.toThrow();
});

test('household preview pins bytes, site generation, order and UI; only a fresh targeted owner approval publishes once', async () => {
  const {
    radio,
    sql,
    studio,
    take,
    site,
    releases,
    program,
    run,
    publish,
    approve,
    pending,
  } = await householdRig();
  const preview = await run({ action: 'preview', program });
  expect(preview.preview).toBe(
    createHash('sha256')
      .update(JSON.stringify([site.generation, '0', preview.program]))
      .digest('hex'),
  );
  expect(JSON.stringify(preview.program)).not.toContain(take);
  const changed = { ...program, ui: { ...program.ui, headline: 'Changed' } };
  await expect(
    run({
      action: 'publish',
      program: changed,
      expected: '0',
      preview: preview.preview,
    }),
  ).rejects.toThrow();
  const staged = await publish();
  expect(staged).toMatchObject({
    target: 'household',
    sources: { song: take, intro: take, spot: take },
    program: preview.program,
  });
  await expect(radio.approve(studio, staged.id, allow)).rejects.toThrow();
  await expect(
    radio.approve(studio, staged.id, allow, 'rack'),
  ).rejects.toThrow();
  expect((await pending()).id).toBe(staged.id);
  await sql`UPDATE mate_audio_takes SET audio=${Buffer.concat([silent, silent])} WHERE id=${take}`;
  await expect(approve(staged.id)).rejects.toThrow();
  await sql`UPDATE mate_audio_takes SET audio=${silent} WHERE id=${take}`;
  await expect(approve(staged.id)).rejects.toThrow();
  const stale = await publish();
  site.generation = 'two';
  await expect(approve(stale.id)).rejects.toThrow();
  const revoked = await publish();
  let checks = 0;
  await expect(approve(revoked.id, async () => ++checks < 3)).rejects.toThrow();
  const changedSite = await publish();
  let calls = 0;
  await expect(
    approve(changedSite.id, async () => {
      if (++calls === 2) site.generation = 'three';
      return true;
    }),
  ).rejects.toThrow();
  const retarget = await publish();
  site.login = 'other@example.test';
  await expect(approve(retarget.id)).rejects.toThrow();
  site.login = 'jo@example.com';
  const valid = await publish();
  expect(releases).toHaveLength(0);
  const approvals = await Promise.allSettled([
    approve(valid.id),
    approve(valid.id),
  ]);
  expect(approvals.filter((a) => a.status === 'fulfilled')).toHaveLength(1);
  expect(releases).toHaveLength(1);
  expect(releases[0]?.program).toEqual(preview.program);
  expect(releases[0]?.blobs).toEqual({
    [createHash('sha256').update(silent).digest('hex')]:
      silent.toString('base64'),
  });
  await expect(approve(valid.id)).rejects.toThrow();
});

test('playlist edits reuse live same-kind audio and rollback uses retained revisions after the take is deleted', async () => {
  const { sql, take, releases, program, run, publish, approve, pending } =
    await householdRig();
  const draft = {
    ...program,
    assets: [program.assets[0]!],
    links: {},
    ads: [],
  };
  await approve((await publish(draft)).id);
  await sql`DELETE FROM mate_audio_takes WHERE id=${take}`;
  const live = await run({ action: 'status' });
  expect(live.history).toMatchObject([{ revision: '1' }]);
  const sha256 = live.program.assets[0].sha256;
  await expect(
    run({
      action: 'preview',
      program: {
        ...program,
        assets: plan.assets.map((a) => ({ ...a, sha256 })),
      },
    }),
  ).rejects.toThrow();
  const edit = {
    ...draft,
    assets: [{ ...plan.assets[0], sha256 }],
    stations: [[], ['song'], []],
    ui: { headline: 'Evening', accent: 'mint' },
  };
  const next = await publish(edit);
  await approve(next.id);
  expect(releases[1]).toMatchObject({
    program: { stations: edit.stations, ui: edit.ui },
    blobs: {},
  });
  await expect(run({ action: 'rollback', expected: '2' })).rejects.toThrow();
  await expect(
    run({ action: 'rollback', expected: '1', restore: '1' }),
  ).rejects.toThrow();
  for (const restore of ['0', '1']) {
    const expected = String(releases.length);
    await run({ action: 'rollback', restore, expected });
    const proposal = await pending();
    expect(proposal).toMatchObject({
      target: 'household',
      action: 'rollback',
      restore,
      expected,
    });
    expect(String(releases.length)).toBe(expected);
    await approve(proposal.id);
    expect(releases.at(-1)?.blobs).toEqual({});
  }
  expect(releases[2]?.program).toEqual({
    version: 1,
    assets: [],
    stations: [[], [], []],
    ads: [],
    links: {},
    dayOnly: [],
    songsPerBreak: 4,
    ui: { headline: '', accent: 'peach' },
  });
  expect(releases[3]?.program).toEqual(live.program);
});

test('household draft rejects untrusted UI, bad playlist references, invalid or oversized MP3s and extra source fields', async () => {
  const { sql, take, program, run } = await householdRig();
  for (const change of [
    { ui: undefined },
    { ui: { headline: '<script>', accent: 'mint' } },
    { ui: { headline: 'x'.repeat(97), accent: 'mint' } },
    { ui: { headline: '', accent: 'purple' } },
    { stations: [['spot'], [], []] },
    { assets: program.assets.map((a) => ({ ...a, sha256: 'a'.repeat(64) })) },
  ])
    await expect(
      run({ action: 'preview', program: { ...program, ...change } }),
    ).rejects.toThrow();
  for (const audio of [
    Buffer.from('invalid'),
    Buffer.concat(Array(126).fill(silent)),
  ]) {
    await sql`UPDATE mate_audio_takes SET audio=${audio} WHERE id=${take}`;
    await expect(run({ action: 'preview', program })).rejects.toThrow();
  }
});
