import {
  BACKGROUND_CONTEXT,
  type Context,
} from '@earendil-works/chord/context';
import type {
  ToolExecutionApi,
  ToolRegistration,
} from '@earendil-works/pi-durable';
import type { ExecutionEnv } from '@earendil-works/pi-durable/env';
import type { TSchema } from 'typebox';
import { z } from 'zod';
import { AUDIO_LIMIT, audioReceipt, audioSeconds } from './audio-import.ts';
import { RADIO_PRINCIPAL } from './radio.ts';
import type { RexGrant } from './rex-tool.ts';
import type { KthxSitesClient } from './site-tools.ts';

const station = 'radio-folly';
const caller = {
  ownerLogin: RADIO_PRINCIPAL,
  principalKind: 'agent',
  role: 'member',
} as const;
const request = z.strictObject({
  source: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  worker: z
    .string()
    .max(256)
    .regex(/^(?:[\w-]+\/)*[\w-][\w.-]*\.js$/),
  track: z.number().int().min(0).max(255).optional(),
  filename: z.string().regex(/^vol2\/[a-z0-9][a-z0-9_-]{0,99}\.wav$/),
});
const empty = z.strictObject({});
const chunkBytes = 4 * 1024 * 1024;
const runner = `
const source = await new Response(Deno.stdin.readable).text();
const url = URL.createObjectURL(new Blob([source], {type: 'text/javascript'}));
const worker = new Worker(url, {type: 'module'});
const wav = await new Promise((resolve, reject) => {
  worker.onerror = reject;
  worker.onmessage = ({data}) => {
    if (data?.error) reject(new Error());
    if (data?.wav instanceof ArrayBuffer) resolve(data.wav);
  };
  if (Deno.args.length) worker.postMessage(Number(Deno.args[0]));
});
worker.terminate();
if (!wav.byteLength || wav.byteLength > ${AUDIO_LIMIT}) throw new Error();
const bytes = new Uint8Array(wav);
for (let i = 0; i < bytes.length;) i += await Deno.stdout.write(bytes.subarray(i));
`;
const command = `set -eu
ulimit -f ${AUDIO_LIMIT / 1024}
/usr/local/bin/deno run --no-prompt --no-config --no-code-cache --no-npm --no-remote --no-lock --cached-only --deny-read --deny-write --deny-net --deny-env --deny-sys --deny-run --deny-ffi --deny-import --v8-flags=--max-old-space-size=192 runner.js "$@" <source.js >output.wav 2>/dev/null
/usr/bin/split -b ${chunkBytes} -d output.wav part`;

function check(ok: unknown): asserts ok {
  if (!ok) throw Error('Studio operation refused');
}

export async function renderWav(
  env: ExecutionEnv,
  context: Context,
  source: string,
  track?: number,
) {
  const temp = await env.createTempDir('wav-', context);
  check(temp.ok);
  const cwd = temp.value;
  try {
    check((await env.writeFile(`${cwd}/source.js`, source, context)).ok);
    check((await env.writeFile(`${cwd}/runner.js`, runner, context)).ok);
    const run = await env.exec(
      [
        '/bin/bash',
        '-c',
        command,
        'wav',
        ...(track === undefined ? [] : [String(track)]),
      ],
      {
        cwd,
        inheritEnv: false,
        env: { DENO_DIR: `${cwd}/cache`, DENO_NO_UPDATE_CHECK: '1' },
        timeout: 90,
      },
      context,
    );
    check(run.ok && run.value.exitCode === 0);
    const info = await env.fileInfo(`${cwd}/output.wav`, context);
    check(info.ok && info.value.size > 0 && info.value.size <= AUDIO_LIMIT);
    const wav = Buffer.alloc(info.value.size);
    for (let i = 0; i < wav.length; i += chunkBytes) {
      const data = await env.readBinaryFile(
        `${cwd}/part0${i / chunkBytes}`,
        context,
      );
      check(
        data.ok && data.value.length === Math.min(chunkBytes, wav.length - i),
      );
      wav.set(data.value, i);
    }
    return wav;
  } finally {
    await env.remove(cwd, { recursive: true, force: true }, BACKGROUND_CONTEXT);
  }
}

const fail = (text: string) => ({
  isError: true,
  output: [{ type: 'text' as const, text }],
});
export function discoTools(
  sites: Pick<KthxSitesClient, 'readFiles' | 'importAudio'>,
  env: () => ExecutionEnv | undefined,
  approval: () => RexGrant | undefined,
  guard: (api: ToolExecutionApi, context: Context) => () => Promise<void>,
): ToolRegistration[] {
  const destination = async (path: string) => {
    const before = await sites.readFiles(caller, station, [path], true);
    check(
      before.name === station &&
        before.canWrite &&
        before.visibility === 'household' &&
        before.generation,
    );
    return before;
  };
  return [
    {
      name: 'site_export_wav',
      description:
        'With explicit owner approval export an existing private site’s self-contained JS Web Worker to a NEW radio-folly vol2/name.wav. Worker must post {wav: ArrayBuffer}. Supply track only for workers expecting a zero-based index. No generation, overwrite or playlist changes. Export one at a time.',
      parameters: z.toJSONSchema(request) as TSchema,
      replay: 'unsafe',
      execute: async (params, api, context) => {
        const { source, worker, filename, track } = request.parse(params);
        const authorize = guard(api, context);
        await authorize();
        let failure = 'Radio Folly must be household with Editor access.';
        try {
          const before = await destination(filename);
          if (before.files.length)
            return fail('File already exists. No replacement allowed.');
          failure =
            'Private source worker unavailable. Check Viewer access and the JS path.';
          const read = () => sites.readFiles(caller, source, [worker], true);
          const snapshot = await read();
          const file = snapshot.files[0];
          check(
            snapshot.name === source &&
              snapshot.visibility === 'private' &&
              snapshot.generation &&
              snapshot.files.length === 1 &&
              file?.path === worker &&
              file.encoding === 'utf8' &&
              file.content &&
              Buffer.byteLength(file.content) <= 65536,
          );
          await authorize();
          failure =
            'WAV export failed. Check the self-contained worker, track, format, duration and 32 MiB limit.';
          const sandbox = env();
          check(sandbox && sites.importAudio);
          const bytes = await renderWav(sandbox, context, file.content, track);
          const seconds = audioSeconds(bytes, filename);
          failure = 'Source or permission changed during export.';
          await authorize();
          const latest = await read();
          check(
            latest.generation === snapshot.generation &&
              latest.visibility === 'private' &&
              latest.files[0]?.content === file.content,
          );
          await authorize();
          failure =
            'Write not verified. Inspect the destination before retrying.';
          const saved = await sites.importAudio(
            caller,
            station,
            filename,
            bytes,
            before.generation,
            context.abortSignal ?? undefined,
          );
          return audioReceipt(before, saved, filename, bytes, seconds);
        } catch {
          return fail(failure);
        }
      },
    },
    {
      name: 'radio_reload_ui',
      replay: 'unsafe',
      parameters: z.toJSONSchema(empty) as TSchema,
      description:
        'Only for the owner’s exact /reload-radio message. Submit one display-only refresh on homepi4. Does not restart radiopi0. No host or command input. Submission is not proof of completion.',
      execute: async (params, api, context) => {
        empty.parse(params);
        const authorize = guard(api, context);
        const grant = approval();
        if (!grant?.kiosk)
          return fail(
            'Send /reload-radio alone in this private chat with homepi4 enabled.',
          );
        const recheck = async () => {
          await authorize();
          await destination('index.html');
          await authorize();
        };
        await recheck();
        try {
          await grant(
            AbortSignal.any([
              AbortSignal.timeout(30000),
              ...(context.abortSignal ? [context.abortSignal] : []),
            ]),
            recheck,
          );
          return {
            output: [
              {
                type: 'text',
                text: 'Submitted a homepi4 display refresh. Check Terminal for completion. No playback command sent.',
              },
            ],
          };
        } catch {
          return fail(
            'Could not confirm submission. Check Terminal. Do not retry automatically.',
          );
        }
      },
    },
  ];
}
