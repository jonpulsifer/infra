import { createHash } from 'node:crypto';
import type { Context } from '@earendil-works/chord/context';
import type {
  ToolExecutionApi,
  ToolRegistration,
} from '@earendil-works/pi-durable';
import type { TSchema } from 'typebox';
import { z } from 'zod';
import { checkMp3 } from './radio.ts';
import type { KthxSitesClient } from './site-tools.ts';

export const FLOW_STATUS = 'elevenlabs_creative_get_flow_run_status';
export const AUDIO_LIMIT = 32 * 1024 * 1024;
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const request = z.strictObject({
  flow_id: id,
  session_id: id,
  generation_id: id,
  site: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  filename: z
    .string()
    .max(256)
    .regex(
      /^(?!(?:api|files|node_modules)\/)(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.(mp3|wav|ogg)$/,
    )
    .refine((path) => path.split('/').every((part) => part.length <= 128)),
});

function check(ok: unknown): asserts ok {
  if (!ok) throw Error('Invalid audio');
}

function wavSeconds(data: Buffer) {
  check(
    data.toString('latin1', 0, 4) === 'RIFF' &&
      data.readUInt32LE(4) + 8 === data.length &&
      data.toString('latin1', 8, 12) === 'WAVE',
  );
  let rate = 0;
  let frame = 0;
  let size = 0;
  for (let at = 12; at < data.length; ) {
    const chunk = data.toString('latin1', at, at + 4);
    const length = data.readUInt32LE(at + 4);
    at += 8;
    if (chunk === 'fmt ') {
      check(!rate && length >= 16);
      const encoding = data.readUInt16LE(at);
      const channels = data.readUInt16LE(at + 2);
      const bits = data.readUInt16LE(at + 14);
      check(
        ((encoding === 1 && [8, 16, 24, 32].includes(bits)) ||
          (encoding === 3 && bits === 32)) &&
          channels >= 1 &&
          channels <= 8,
      );
      rate = data.readUInt32LE(at + 4);
      frame = (channels * bits) / 8;
      check(
        rate >= 8000 &&
          rate <= 384000 &&
          data.readUInt32LE(at + 8) === rate * frame &&
          data.readUInt16LE(at + 12) === frame,
      );
    } else if (chunk === 'data') {
      check(!size && length && length % frame === 0);
      size = length;
    }
    at += length + (length % 2);
    check(at <= data.length);
  }
  return size / (rate * frame);
}

function oggSeconds(data: Buffer) {
  let rate = 0;
  let skip = 0;
  let page = 0;
  let samples = 0;
  let ended = false;
  const serial = data.readUInt32LE(14);
  for (let at = 0; at < data.length; ) {
    check(
      !ended &&
        data.toString('latin1', at, at + 5) === 'OggS\0' &&
        data.readUInt32LE(at + 14) === serial &&
        data.readUInt32LE(at + 18) === page,
    );
    const flags = data[at + 5]!;
    const start = at + 27 + data[at + 26]!;
    const size = data.subarray(at + 27, start).reduce((a, b) => a + b, 0);
    check(start + size <= data.length);
    if (page === 0) {
      check(flags === 2);
      if (data.toString('latin1', start, start + 8) === 'OpusHead') {
        check(size >= 19 && data[start + 9]);
        rate = 48000;
        skip = data.readUInt16LE(start + 10);
      } else {
        check(
          size >= 30 &&
            data.toString('latin1', start, start + 7) === '\x01vorbis' &&
            data[start + 11],
        );
        rate = data.readUInt32LE(start + 12);
        check(rate >= 8000 && rate <= 384000);
      }
    }
    ended = !!(flags & 4);
    if (ended) {
      check(page >= 2 && size);
      samples = Number(data.readBigInt64LE(at + 6));
    }
    page++;
    at = start + size;
  }
  check(ended);
  return (samples - skip) / rate;
}

export function audioSeconds(data: Buffer, filename: string) {
  const seconds = filename.endsWith('.mp3')
    ? checkMp3(data, 600)
    : filename.endsWith('.wav')
      ? wavSeconds(data)
      : oggSeconds(data);
  check(seconds >= 0.1 && seconds <= 600);
  return seconds;
}

const links = z.object({
  session_id: z.string().optional(),
  status: z.string().optional(),
  generation_links: z
    .array(
      z.object({
        generation_id: z.string(),
        kind: z.string(),
        download_url: z.string().nullish(),
      }),
    )
    .optional(),
});
const completed = links.extend({
  flow_id: z.string().optional(),
  all_completed: z.literal(true),
  has_failures: z.literal(false),
  sessions: z.array(links).optional(),
  results: z.array(links).optional(),
  runs: z.array(links).optional(),
});

function downloadUrl(text: string, input: z.infer<typeof request>) {
  const run = completed.parse(JSON.parse(text));
  check(run.flow_id === undefined || run.flow_id === input.flow_id);
  check(run.session_id === undefined || run.session_id === input.session_id);
  const sessions = run.sessions ?? run.results ?? run.runs;
  const session = sessions?.find((s) => s.session_id === input.session_id);
  check(!sessions || session);
  for (const state of [run.status, session?.status]) {
    check(
      state === undefined ||
        /^(completed?|succeeded|success|done)$/i.test(state),
    );
  }
  const link = (session?.generation_links ?? run.generation_links)?.find(
    (g) => g.generation_id === input.generation_id && g.kind === 'audio',
  );
  check(link?.download_url);
  const url = new URL(link.download_url);
  check(
    url.origin === 'https://elevenlabsusercontent.com' &&
      !url.username &&
      !url.password &&
      /^\/database\/workspace\/[\w-]+\/content_generation\/[\w-]+\/[\w-]+\/content\.(?:mp3|wav|ogg)$/.test(
        url.pathname,
      ) &&
      url.pathname.includes(
        `/content_generation/${input.session_id}/${input.generation_id}/`,
      ),
  );
  return url;
}

async function download(url: URL, signal: AbortSignal, fetcher: typeof fetch) {
  const response = await fetcher(url, {
    redirect: 'error',
    credentials: 'omit',
    signal,
  });
  const reader = response.body?.getReader();
  check(reader);
  try {
    const length = response.headers.get('content-length');
    check(
      response.status === 200 && (!length || Number(length) <= AUDIO_LIMIT),
    );
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      check(size <= AUDIO_LIMIT);
      chunks.push(value);
    }
    check(size && (!length || size === Number(length)));
    return Buffer.concat(chunks, size);
  } finally {
    await reader.cancel();
  }
}

export function audioReceipt(
  before: { name: string; visibility: string; generation: string },
  saved: Awaited<ReturnType<NonNullable<KthxSitesClient['importAudio']>>>,
  filename: string,
  bytes: Buffer,
  seconds: number,
) {
  const site = before.name;
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  check(
    saved.name === site &&
      saved.path === filename &&
      saved.generation &&
      saved.generation !== before.generation &&
      saved.visibility === before.visibility &&
      saved.bytes === bytes.length &&
      saved.sha256 === sha256,
  );
  return {
    output: [
      {
        type: 'text' as const,
        text: JSON.stringify({
          site,
          path: filename,
          bytes: bytes.length,
          seconds,
          sha256,
          generation: saved.generation,
          verified: true,
        }),
      },
    ],
  };
}

export function siteImportAudio(
  sites: Pick<KthxSitesClient, 'readFiles' | 'importAudio'>,
  agent: string,
  status: ToolRegistration,
  guard: (api: ToolExecutionApi, context: Context) => () => Promise<unknown>,
  fetcher = fetch,
): ToolRegistration {
  return {
    name: 'site_import_audio',
    description:
      'With explicit owner approval, save one completed ElevenLabs audio generation as a NEW site file (relative filename, MP3/WAV/OGG, 32 MiB, 0.1–600 seconds). Requires Site Access Editor. Never regenerates or overwrites. Use IDs only, never URLs.',
    parameters: z.toJSONSchema(request) as TSchema,
    replay: 'unsafe',
    execute: async (params, api, context) => {
      const input = request.parse(params);
      const { flow_id, session_id, site, filename } = input;
      const authorize = guard(api, context);
      await authorize();
      let failure = 'Site Access Editor required.';
      const caller = {
        ownerLogin: agent,
        principalKind: 'agent',
        role: 'member',
      } as const;
      try {
        const before = await sites.readFiles(caller, site, [filename], true);
        check(
          sites.importAudio &&
            before.canWrite &&
            before.name === site &&
            before.generation,
        );
        failure =
          'Destination exists. Choose a new filename. No recording was replaced.';
        check(!before.files.length);
        failure = 'Import authorization expired.';
        await authorize();
        failure =
          'Completed audio not found. Check the flow, session and generation IDs. Do not regenerate.';
        check(status.name === FLOW_STATUS);
        const result = await status.execute(
          { flow_id, session_ids: [session_id] },
          api,
          context,
        );
        check(!result.kind && !result.isError);
        const block = result.output?.[0];
        check(block?.type === 'text');
        const url = downloadUrl(block.text, input);
        failure = 'Import authorization expired.';
        await authorize();
        failure =
          'Audio download failed or exceeded 32 MiB. Do not regenerate.';
        const timeout = AbortSignal.timeout(60000);
        const signal = context.abortSignal
          ? AbortSignal.any([timeout, context.abortSignal])
          : timeout;
        const bytes = await download(url, signal, fetcher);
        failure = 'Invalid audio format, extension or duration.';
        const seconds = audioSeconds(bytes, filename);
        failure = 'Import authorization expired.';
        await authorize();
        failure =
          'Site write not verified. Check Editor access and whether this path already exists. Never overwrite.';
        const saved = await sites.importAudio(
          caller,
          site,
          filename,
          bytes,
          before.generation,
          signal,
        );
        return audioReceipt(before, saved, filename, bytes, seconds);
      } catch {
        return { isError: true, output: [{ type: 'text', text: failure }] };
      }
    },
  };
}
