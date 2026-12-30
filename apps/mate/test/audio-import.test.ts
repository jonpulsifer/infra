import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { ToolExecutionApi } from '@earendil-works/pi-durable';
import { Type } from 'typebox';
import {
  audioSeconds,
  FLOW_STATUS,
  siteImportAudio,
} from '../src/audio-import.ts';
import { silent } from './mp3-fixture.ts';

const input = {
  site: 'test',
  filename: 'vol2/cut.mp3',
  flow_id: 'flow',
  session_id: 'session',
  generation_id: 'take',
};
const caller = {
  ownerLogin: 'studio@example.test',
  role: 'member',
  principalKind: 'agent',
};
const signed =
  'https://elevenlabsusercontent.com/database/workspace/test/content_generation/session/take/content.mp3?signature=fixture';
const link = { generation_id: 'take', kind: 'audio', download_url: signed };
const session = { session_id: 'session', generation_links: [link] };
const run = {
  all_completed: true,
  has_failures: false,
  flow_id: 'flow',
  sessions: [session],
};
const sha256 = createHash('sha256').update(silent).digest('hex');
function fixture(
  options: {
    response?: unknown;
    fetch?: () => Response;
    viewer?: boolean;
    exists?: boolean;
    revokeAt?: number;
    digest?: string;
  } = {},
) {
  const calls: unknown[] = [];
  let count = 0;
  const tool = siteImportAudio(
    {
      async readFiles(...args) {
        calls.push(args);
        return {
          name: 'test',
          visibility: 'household',
          generation: '1',
          canWrite: !options.viewer,
          files: options.exists
            ? [
                {
                  path: input.filename,
                  encoding: 'base64',
                  size: 123,
                  contentType: 'audio/mpeg',
                },
              ]
            : [],
        };
      },
      async importAudio(who, name, path, data, previous) {
        calls.push([who, name, path, data.equals(silent), previous]);
        return {
          name,
          path,
          visibility: 'household',
          generation: '2',
          bytes: data.length,
          sha256: options.digest ?? sha256,
        };
      },
    },
    caller.ownerLogin,
    {
      name: FLOW_STATUS,
      description: 'read',
      parameters: Type.Object({}),
      execute: async (params) => {
        calls.push(params);
        return {
          output: [
            { type: 'text', text: JSON.stringify(options.response ?? run) },
          ],
        };
      },
    },
    () => async () => {
      if (++count === options.revokeAt) throw Error('revoked');
    },
    (async (url: URL, init: RequestInit) => {
      calls.push([url.href === signed, init.redirect, init.credentials]);
      return options.fetch ? options.fetch() : new Response(silent);
    }) as unknown as typeof fetch,
  );
  return {
    calls,
    execute: (params: Record<string, unknown> = input) =>
      tool.execute(params, {} as ToolExecutionApi, BACKGROUND_CONTEXT),
  };
}

test('one status lookup and a raw, verified new file; no links or bytes in the result', async () => {
  const f = fixture();
  const result = await f.execute();
  expect(f.calls).toEqual([
    [caller, 'test', [input.filename], true],
    { flow_id: 'flow', session_ids: ['session'] },
    [true, 'error', 'omit'],
    [caller, 'test', input.filename, true, '1'],
  ]);
  const text = JSON.stringify(result);
  expect(text).toContain(sha256);
  expect(text).toContain(input.filename);
  expect(text).toContain('verified');
  expect(text.length).toBeLessThan(450);
  expect(text).not.toContain('signature');
});

test('matches session and generation when links are on the completed run', async () => {
  const f = fixture({
    response: {
      ...run,
      sessions: [{ session_id: 'session', status: 'completed' }],
      generation_links: [link],
    },
  });
  expect(JSON.stringify(await f.execute())).toContain(sha256);
});

test('rejects unsafe input or missing access before lookup, and rechecks access after each network hop', async () => {
  for (const params of [
    { ...input, filename: '../cut.mp3' },
    { ...input, overwrite: true },
    { ...input, download_url: signed },
  ]) {
    const f = fixture();
    await expect(f.execute(params)).rejects.toThrow();
    expect(f.calls).toHaveLength(0);
  }
  for (const options of [
    { viewer: true },
    { exists: true },
    { revokeAt: 2 },
    { revokeAt: 3 },
    { revokeAt: 4 },
  ]) {
    const f = fixture(options);
    expect(await f.execute()).toMatchObject({ isError: true });
    expect(f.calls).toHaveLength((options.revokeAt ?? 2) - 1);
  }
});

test('rejects pending, failed, unrelated, non-audio and untrusted download references before fetching', async () => {
  const invalid = [
    { ...link, kind: 'video' },
    { ...link, generation_id: 'other' },
    ...[
      'http://elevenlabsusercontent.com',
      'https://elevenlabsusercontent.com.example.org',
      'https://example.org@elevenlabsusercontent.com',
    ].map((origin) => ({
      ...link,
      download_url: signed.replace('https://elevenlabsusercontent.com', origin),
    })),
    { ...link, download_url: signed.replace('/session/', '/wrong/') },
  ];
  for (const response of [
    { ...run, all_completed: false },
    { ...run, has_failures: true },
    { ...run, sessions: [{ ...session, status: 'pending' }] },
    { ...run, flow_id: 'other' },
    { ...run, sessions: [{ ...session, session_id: 'other' }] },
    ...invalid.map((entry) => ({
      ...run,
      sessions: [{ ...session, generation_links: [entry] }],
    })),
  ]) {
    const f = fixture({ response });
    const result = await f.execute();
    expect(result).toMatchObject({ isError: true });
    expect(f.calls).toHaveLength(2);
    expect(JSON.stringify(result)).not.toContain('signature');
  }
});

test('refuses redirects, oversize, partial and invalid data; suppresses provider errors; rejects a mismatched receipt', async () => {
  for (const fetch of [
    () => Response.redirect(signed),
    () => new Response(silent, { headers: { 'content-length': '33554433' } }),
    () => new Response(silent, { status: 206 }),
    () => new Response('invalid'),
    () => {
      throw Error(signed);
    },
  ]) {
    const f = fixture({ fetch });
    const result = await f.execute();
    expect(result).toMatchObject({ isError: true });
    expect(JSON.stringify(result)).not.toContain('signature');
    expect(f.calls).toHaveLength(3);
  }
  const f = fixture({ digest: 'wrong' });
  expect(await f.execute()).toMatchObject({ isError: true });
  expect(f.calls).toHaveLength(4);
});

function page(index: number, flags: number, body: Buffer, samples = 0) {
  const header = Buffer.alloc(28);
  header.write('OggS');
  header[5] = flags;
  header.writeBigInt64LE(BigInt(samples), 6);
  header.writeUInt32LE(index, 18);
  header[26] = 1;
  header[27] = body.length;
  return Buffer.concat([header, body]);
}

test('measures MP3 frames, PCM samples and Opus granules; rejects truncation, mismatched formats and bad durations', () => {
  const wav = Buffer.alloc(8044);
  wav.write('RIFF');
  wav.writeUInt32LE(8036, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(8000, 40);
  const head = Buffer.alloc(19);
  head.write('OpusHead');
  head[8] = 1;
  head[9] = 1;
  head.writeUInt16LE(312, 10);
  const ogg = (samples: number) =>
    Buffer.concat([
      page(0, 2, head),
      page(1, 0, Buffer.from('OpusTags')),
      page(2, 4, Buffer.from([248, 255, 254]), samples),
    ]);
  expect(audioSeconds(silent, 'a.mp3')).toBeCloseTo(1.045);
  expect(audioSeconds(wav, 'a.wav')).toBe(1);
  expect(audioSeconds(ogg(48312), 'a.ogg')).toBe(1);
  for (const [name, data] of [
    ['a.mp3', silent],
    ['a.wav', wav],
    ['a.ogg', ogg(48312)],
  ] as const)
    expect(() => audioSeconds(data.subarray(0, -1), name)).toThrow();
  expect(() => audioSeconds(wav, 'a.mp3')).toThrow();
  expect(() => audioSeconds(ogg(0), 'a.ogg')).toThrow();
  expect(() => audioSeconds(ogg(48000 * 601), 'a.ogg')).toThrow();
});
