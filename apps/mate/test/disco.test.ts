import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { ToolExecutionApi } from '@earendil-works/pi-durable';
import type { ExecutionEnv } from '@earendil-works/pi-durable/env';
import { discoTools } from '../src/disco.ts';
import type { RexGrant } from '../src/rex-tool.ts';

const input = {
  source: 'preview',
  worker: 'records.js',
  track: 0,
  filename: 'vol2/song.wav',
};
const api = {} as ToolExecutionApi;
const wav = Buffer.alloc(4800044);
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
const sha256 = createHash('sha256').update(wav).digest('hex');
const source = 'private-worker-source';
function studio(mode = '', grant?: RexGrant) {
  const writes: unknown[] = [];
  const reads: unknown[] = [];
  const commands: unknown[] = [];
  let cleaned = false;
  let authorized = true;
  const ok = (value?: unknown) => ({ ok: true, value });
  const sandbox = {
    createTempDir: async () => ok('/tmp/render'),
    writeFile: async () => ok(),
    exec: async (argv: string[], opts: unknown) => {
      commands.push({ argv, opts });
      if (mode === 'revoked') authorized = false;
      return ok({ exitCode: mode === 'timeout' ? 1 : 0 });
    },
    fileInfo: async () =>
      ok({ size: mode === 'large' ? 33554433 : wav.length }),
    readBinaryFile: async (path: string) => {
      const start = path.endsWith('00') ? 0 : 4194304;
      return ok(
        mode === 'short'
          ? Buffer.alloc(5)
          : mode === 'invalid'
            ? Buffer.alloc(Math.min(4194304, wav.length - start))
            : wav.subarray(start, start + 4194304),
      );
    },
    remove: async () => {
      cleaned = true;
      return ok();
    },
  } as unknown as ExecutionEnv;
  const [save, reload] = discoTools(
    {
      async readFiles(who, name, paths, textOnly) {
        reads.push([who.ownerLogin, name, paths, textOnly]);
        if (name === 'radio-folly')
          return {
            name,
            generation: '1',
            visibility: mode === 'public' ? 'public' : 'household',
            canWrite: mode !== 'viewer',
            files:
              mode === 'collision'
                ? [
                    {
                      path: input.filename,
                      encoding: 'base64',
                      contentType: 'audio/wav',
                      size: 20,
                    },
                  ]
                : [],
          };
        if (mode === 'denied') throw Error(source);
        return {
          name,
          generation: mode === 'changed' && reads.length > 2 ? '9' : '8',
          visibility: mode === 'unlisted' ? 'unlisted' : 'private',
          files: [
            {
              path: input.worker,
              encoding: 'utf8',
              content: source,
              contentType: 'text/javascript',
              size: source.length,
            },
          ],
        };
      },
      async importAudio(who, name, path, bytes, generation) {
        writes.push([who, name, path, bytes.equals(wav), generation]);
        return {
          name,
          path,
          bytes: bytes.length,
          visibility: 'household',
          generation: '2',
          sha256: mode === 'corrupt' ? 'wrong' : sha256,
        };
      },
    },
    () => sandbox,
    () => grant,
    () => async () => {
      if (!authorized) throw Error('revoked');
    },
  );
  return {
    writes,
    reads,
    commands,
    cleaned: () => cleaned,
    run: (args: Record<string, unknown> = input) =>
      save!.execute(args, api, BACKGROUND_CONTEXT),
    reload: (args: Record<string, unknown> = {}) =>
      reload!.execute(args, api, BACKGROUND_CONTEXT),
  };
}

test('Disco reads a private worker, passes index zero, verifies all WAV chunks and publishes as itself', async () => {
  const f = studio();
  const result = await f.run();
  expect(f.reads).toEqual(
    ['radio-folly', 'preview', 'preview'].map((name) => [
      'disco-studio-agent@kthx.dev',
      name,
      [name === 'preview' ? input.worker : input.filename],
      true,
    ]),
  );
  expect(f.commands).toMatchObject([
    {
      argv: [
        '/bin/bash',
        '-c',
        expect.stringContaining('--deny-net'),
        'wav',
        '0',
      ],
      opts: { inheritEnv: false, timeout: 90 },
    },
  ]);
  expect(JSON.stringify(f.commands)).not.toContain(source);
  expect(f.writes).toEqual([
    [
      {
        ownerLogin: 'disco-studio-agent@kthx.dev',
        principalKind: 'agent',
        role: 'member',
      },
      'radio-folly',
      input.filename,
      true,
      '1',
    ],
  ]);
  expect(f.cleaned()).toBe(true);
  expect(JSON.stringify(result)).toContain(sha256);
  expect(JSON.stringify(result)).toContain('37.5');
  expect(JSON.stringify(result).length).toBeLessThan(450);
});

test('unsafe paths and arbitrary code or command arguments never reach a worker', async () => {
  const f = studio();
  for (const change of [
    { worker: '../a.js' },
    { filename: 'index.html' },
    { filename: 'vol2/../a.wav' },
    { source: 'https://example.test' },
    { track: -1 },
    { script: 'code' },
    { overwrite: true },
  ])
    await expect(f.run({ ...input, ...change })).rejects.toThrow();
  expect(f.reads).toHaveLength(0);
  expect(f.commands).toHaveLength(0);
});

test('refuses wrong access, visibility, collisions, invalid WAVs, revoked grants and source drift', async () => {
  for (const mode of [
    'public',
    'viewer',
    'collision',
    'unlisted',
    'denied',
    'changed',
    'revoked',
    'timeout',
    'large',
    'invalid',
    'short',
    'corrupt',
  ]) {
    const f = studio(mode);
    const result = await f.run();
    expect(result).toMatchObject({ isError: true });
    expect(JSON.stringify(result)).not.toContain(source);
    expect(f.writes).toHaveLength(mode === 'corrupt' ? 1 : 0);
    expect(f.cleaned()).toBe(
      !['public', 'viewer', 'collision', 'unlisted', 'denied'].includes(mode),
    );
  }
});

test('display reload demands a kiosk-specific approval and live editor access', async () => {
  let called = 0;
  const action = async () => {
    called++;
    return 'ok';
  };
  expect(await studio('', action).reload()).toMatchObject({ isError: true });
  const kiosk = Object.assign(action, { kiosk: true as const });
  await expect(studio('viewer', kiosk).reload()).rejects.toThrow();
  await expect(studio('', kiosk).reload({ command: 'ls' })).rejects.toThrow();
  expect(called).toBe(0);
  expect(JSON.stringify(await studio('', kiosk).reload())).toContain(
    'Submitted',
  );
  expect(called).toBe(1);
});
