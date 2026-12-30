import { createHash, timingSafeEqual } from 'node:crypto';
import type {
  ConversationId,
  ToolRegistration,
} from '@earendil-works/pi-durable';
import type { SQL } from 'bun';
import type { TSchema } from 'typebox';
import { z } from 'zod';
import type { KthxSitesClient } from './site-tools.ts';
import type { AudioTakes } from './web-audio.ts';

type Studio = { key: string; sessionId: string; person: string | null };

export const RADIO_PROFILE = 'disco-studio';
export const RADIO_PRINCIPAL = 'disco-studio-agent@kthx.dev';
export const RADIO_TOOL = 'radio_folly';
const INBOX = 'radio-folly-inbox';
const id = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/);
const names = z.array(id).max(64);
const program = z.strictObject({
  assets: z
    .array(
      z.strictObject({
        id,
        kind: z.enum(['music', 'dj', 'ad']),
        title: z
          .string()
          .min(1)
          .max(96)
          .refine((s) => /^[\p{L}\p{N}\p{P}\p{S} ]+$/u.test(s))
          .refine((s) => s.trim() === s && !/[<>"&`]/.test(s)),
      }),
    )
    .max(64),
  stations: z.array(names).length(3),
  ads: names,
  links: z.record(id, id),
  dayOnly: names,
  songsPerBreak: z.number().int().min(2).max(12),
});
const request = z.strictObject({
  action: z.enum(['status', 'listen', 'preview', 'publish', 'rollback']),
  track: id.optional(),
  program: program.optional(),
  expected: z
    .string()
    .regex(/^[0-9]{1,20}$/)
    .optional(),
  preview: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});
const publishingRequest = request
  .omit({ track: true })
  .extend({ action: request.shape.action.exclude(['listen']) });
const sha = (data: Buffer | string) =>
  createHash('sha256').update(data).digest('hex');
function check(ok: unknown): asserts ok {
  if (!ok) throw Error('Invalid or stale radio programming');
}

function validate(plan: z.infer<typeof program>) {
  const kinds = new Map(plan.assets.map((a) => [a.id, a.kind]));
  check(kinds.size === plan.assets.length);
  const is = (ids: string[], kind: string) =>
    new Set(ids).size === ids.length && ids.every((n) => kinds.get(n) === kind);
  const songs = new Set(plan.stations.flat());
  check(
    plan.stations.every((s) => is(s, 'music')) &&
      is(plan.ads, 'ad') &&
      is(plan.dayOnly, 'music'),
  );
  check(
    plan.dayOnly.every((n) => songs.has(n)) &&
      Object.entries(plan.links).every(
        ([song, dj]) => songs.has(song) && kinds.get(dj) === 'dj',
      ),
  );
  check(
    new Set([...songs, ...plan.ads, ...Object.values(plan.links)]).size ===
      kinds.size,
  );
}

export function checkMp3(data: Buffer, maxSeconds: number) {
  let offset = 0;
  if (data.toString('ascii', 0, 3) === 'ID3') {
    const sizes = data.subarray(6, 10);
    check(sizes.length === 4 && sizes.every((n) => n < 128));
    offset = 10 + sizes.reduce((total, n) => total * 128 + n, 0);
  }
  let seconds = 0;
  while (offset + 4 <= data.length) {
    if (
      data.length - offset === 128 &&
      data.toString('ascii', offset, offset + 3) === 'TAG'
    ) {
      offset += 128;
      break;
    }
    const header = data.readUInt32BE(offset);
    const version = (header >>> 19) & 3;
    check(
      header >>> 21 === 2047 && version !== 1 && ((header >>> 17) & 3) === 1,
    );
    const rate = [44100, 48000, 32000][(header >>> 10) & 3];
    const kbps = (
      version === 3
        ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
        : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
    )[(header >>> 12) & 15];
    check(rate && kbps);
    const hz = rate / (version === 3 ? 1 : version === 2 ? 2 : 4);
    const samples = version === 3 ? 1152 : 576;
    offset += Math.floor((samples * 125 * kbps) / hz) + ((header >>> 9) & 1);
    seconds += samples / hz;
  }
  check(offset === data.length && seconds >= 0.1 && seconds <= maxSeconds);
  return seconds;
}

export class Radio {
  constructor(
    private sql: SQL,
    private sites: Pick<KthxSitesClient, 'readFiles'>,
    private reader: () => Promise<string>,
  ) {}

  private async load(requested: z.infer<typeof program>['assets']) {
    const paths = requested.map((a) => `${a.id}.mp3`);
    const files = paths.length
      ? await this.sites.readFiles(
          {
            ownerLogin: RADIO_PRINCIPAL,
            principalKind: 'agent',
            role: 'member',
          },
          INBOX,
          paths,
        )
      : null;
    check(
      !files ||
        (files.name === INBOX &&
          files.visibility === 'private' &&
          files.files.length === paths.length),
    );
    const blobs = new Map<string, Buffer>();
    let total = 0;
    const assets = requested.map((asset, i) => {
      const file = files?.files.find((f) => f.path === paths[i]);
      check(
        file?.encoding === 'base64' &&
          file.content &&
          file.size > 0 &&
          file.size <= 2 * 1024 * 1024 &&
          file.content.length === 4 * Math.ceil(file.size / 3),
      );
      total += file.size;
      check(total <= 32 * 1024 * 1024);
      const data = Buffer.from(file.content, 'base64');
      check(
        data.length === file.size && data.toString('base64') === file.content,
      );
      checkMp3(data, asset.kind === 'music' ? 600 : 120);
      const sha256 = sha(data);
      blobs.set(sha256, data);
      return { ...asset, bytes: data.length, sha256 };
    });
    return { assets, blobs };
  }

  private async prepare(plan: z.infer<typeof program>) {
    validate(plan);
    const { assets, blobs } = await this.load(plan.assets);
    const manifest = JSON.stringify({ version: 1, ...plan, assets });
    check(Buffer.byteLength(manifest) <= 65536);
    return { manifest, blobs, preview: sha(manifest) };
  }

  async pending(studio: Studio) {
    if (!studio.person) return null;
    const [row] = await this.sql`
      SELECT id, request::json->>'action' AS action, request::json->>'expected' AS expected, program
      FROM mate_radio_proposals WHERE thread=${studio.key} AND owner=${studio.person}
        AND session=${studio.sessionId} AND expires>now()`;
    return row ?? null;
  }

  async approve(studio: Studio, id: string, authorize: () => Promise<boolean>) {
    check(studio.person && (await authorize()));
    const [row] = await this.sql`
      DELETE FROM mate_radio_proposals WHERE thread=${studio.key} AND owner=${studio.person}
        AND session=${studio.sessionId} AND expires>now() AND id=${id} RETURNING request`;
    check(row);
    return this.command(JSON.parse(row.request), authorize);
  }

  async command(
    args: unknown,
    authorize: () => Promise<boolean>,
    propose?: Studio,
    audio?: Pick<AudioTakes, 'add'>,
  ) {
    check(await authorize());
    const input = request.parse(args);
    const [current, previous] = await this
      .sql`SELECT revision::text AS id, manifest FROM mate_radio ORDER BY revision DESC LIMIT 2`;
    const revision = current?.id ?? '0';
    if (input.action === 'listen') {
      check(propose?.person && audio);
      const track = id.parse(input.track);
      const { blobs } = await this.load([
        { id: track, title: track, kind: 'music' },
      ]);
      const [data] = blobs.values();
      check(data && (await authorize()));
      check(
        (await audio.add(
          { owner: propose.person, thread: propose.key },
          `${track}.mp3`,
          data,
          'agent',
        )) === 'ok',
      );
      return { revision, track, attached: true };
    }
    if (input.action === 'status')
      return {
        revision,
        previous: previous?.id ?? null,
        program: current ? JSON.parse(current.manifest) : null,
      };
    const candidate =
      input.action === 'rollback'
        ? null
        : await this.prepare(program.parse(input.program));
    if (input.action === 'preview' && candidate)
      return {
        revision,
        preview: candidate.preview,
        program: JSON.parse(candidate.manifest),
      };
    check(
      input.expected === revision &&
        (candidate ? candidate.preview === input.preview : previous),
    );
    return this.sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext('mate_radio'))`;
      const [live] =
        await tx`SELECT revision::text AS id FROM mate_radio ORDER BY revision DESC LIMIT 1`;
      check((live?.id ?? '0') === revision && (await authorize()));
      if (propose) {
        check(propose.person);
        const manifest = candidate ? candidate.manifest : previous.manifest;
        await tx`INSERT INTO mate_radio_proposals (thread,owner,session,id,request,program,expires)
          VALUES (${propose.key},${propose.person},${propose.sessionId},${crypto.randomUUID()},
            ${JSON.stringify(input)},${manifest}::text::jsonb,now()+interval '30 minutes')
          ON CONFLICT (thread) DO UPDATE SET owner=excluded.owner, session=excluded.session,
            id=excluded.id, request=excluded.request, program=excluded.program, expires=excluded.expires`;
        return {
          revision,
          pendingApproval: true,
          message:
            'No change made. Owner must review and approve in private chat audio panel within 30 minutes.',
        };
      }
      if (candidate) {
        await tx`DELETE FROM mate_radio WHERE revision < ${revision}`;
        const [next] =
          await tx`INSERT INTO mate_radio (manifest) VALUES (${candidate.manifest}) RETURNING revision::text AS id`;
        for (const [digest, data] of candidate.blobs)
          await tx`INSERT INTO mate_radio_audio(revision,digest,audio) VALUES (${next.id},${digest},${data})`;
        return { revision: next.id };
      }
      const [next] =
        await tx`UPDATE mate_radio SET revision=DEFAULT WHERE revision=${previous.id} RETURNING revision::text AS id`;
      return { revision: next.id };
    });
  }

  tool(
    authorize: () => Promise<boolean>,
    studio: Studio,
    audio?: Pick<AudioTakes, 'add'>,
  ): ToolRegistration {
    return {
      name: RADIO_TOOL,
      description:
        'Program Radio Folly. IDs name private radio-folly-inbox MP3s without extensions (2 MiB each, 32 MiB total). Listen with track=ID to attach one inbox MP3 in private chat without publishing. Three ordered station lists of music IDs prepend local songs; links map music IDs to DJ IDs. Preview the entire program; publish the same program with expected=revision and preview hash. Rollback with expected=revision. Publish and rollback require explicit owner approval in the private chat audio panel within 30 minutes. Status reads the feed, not the speaker.',
      parameters: z.toJSONSchema(request, {
        target: 'draft-7',
        io: 'input',
      }) as unknown as TSchema,
      replay: 'unsafe',
      execute: async (args) => {
        try {
          check(studio.person);
          const result = await this.command(args, authorize, studio, audio);
          return { output: [{ type: 'text', text: JSON.stringify(result) }] };
        } catch {
          return {
            isError: true,
            output: [
              {
                type: 'text',
                text: 'Radio request failed. Check the private MP3s and programming, then preview again.',
              },
            ],
          };
        }
      },
    };
  }

  publishingTool(
    guard: (id: ConversationId) => () => Promise<boolean>,
  ): ToolRegistration {
    return {
      name: RADIO_TOOL,
      description:
        'Program the physical Radio Folly feed using approved radio-folly-inbox MP3 IDs without extensions (2 MiB each, 32 MiB total). Three ordered station lists prepend music to local songs. Links map music IDs to DJ IDs. Read status, preview the complete program, then publish the same program with expected=revision and preview hash. Rollback uses expected=revision. Changes are immediate on the feed, not proof the speaker synced. Check status before retrying.',
      parameters: z.toJSONSchema(publishingRequest, {
        target: 'draft-7',
        io: 'input',
      }) as unknown as TSchema,
      replay: 'unsafe',
      execute: async (args, api, context) => {
        const allowed = guard(api.conversationId);
        const authorize = async () =>
          /^[a-f0-9]{64}$/.test((await this.reader()).trim()) &&
          (await allowed()) &&
          !context.abortSignal?.aborted;
        try {
          const result = await this.command(
            publishingRequest.parse(args),
            authorize,
          );
          check(await authorize());
          return { output: [{ type: 'text', text: JSON.stringify(result) }] };
        } catch {
          return {
            isError: true,
            output: [
              {
                type: 'text',
                text: 'Radio feed request not confirmed. Check status, reader configuration and inbox access before previewing again.',
              },
            ],
          };
        }
      },
    };
  }

  async feed(req: Request): Promise<Response> {
    const deny = () => new Response(null, { status: 404 });
    const { pathname, search } = new URL(req.url);
    const key =
      /^\/api\/radio-folly\/(manifest\.json|blobs\/[a-f0-9]{64})$/.exec(
        pathname,
      )?.[1];
    if (!key || req.method !== 'GET' || search) return deny();
    try {
      const token = /^Bearer ([a-zA-Z0-9._~-]{32,256})$/.exec(
        req.headers.get('authorization') ?? '',
      )?.[1];
      if (!token) return deny();
      const expected = (await this.reader()).trim();
      if (
        !/^[a-f0-9]{64}$/.test(expected) ||
        !timingSafeEqual(Buffer.from(sha(token)), Buffer.from(expected))
      )
        return deny();
      const manifest = key === 'manifest.json';
      const [row] = manifest
        ? await this
            .sql`SELECT manifest AS data FROM mate_radio ORDER BY revision DESC LIMIT 1`
        : await this
            .sql`SELECT audio AS data FROM mate_radio_audio WHERE revision=(SELECT max(revision) FROM mate_radio) AND digest=${key.slice(6)}`;
      return row
        ? new Response(row.data, {
            headers: {
              'Content-Type': manifest ? 'application/json' : 'audio/mpeg',
              'Cache-Control': 'private, no-store',
              'X-Content-Type-Options': 'nosniff',
            },
          })
        : deny();
    } catch {
      return deny();
    }
  }
}
