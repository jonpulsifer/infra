import { createHash, timingSafeEqual } from 'node:crypto';
import type { ToolRegistration } from '@earendil-works/pi-durable';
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
const plain = z
  .string()
  .max(96)
  .refine((s) => /^[\p{L}\p{N}\p{P}\p{S} ]*$/u.test(s))
  .refine((s) => s.trim() === s && !/[<>"&`]/.test(s));
const asset = z.strictObject({
  id,
  kind: z.enum(['music', 'dj', 'ad']),
  title: plain.min(1),
});
const program = z.strictObject({
  assets: z.array(asset).max(64),
  stations: z.array(names).length(3),
  ads: names,
  links: z.record(id, id),
  dayOnly: names,
  songsPerBreak: z.number().int().min(2).max(12),
});
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const revisionId = z.string().regex(/^[0-9]{1,20}$/);
const ui = z.strictObject({
  headline: plain,
  accent: z.enum(['mint', 'peach', 'gold']),
});
const draft = program.extend({
  assets: z
    .array(
      z.union([
        asset.extend({ take: z.uuid() }),
        asset.extend({ sha256: digest }),
      ]),
    )
    .max(64),
  ui,
});
const maxTake = 2 * 1024 * 1024;
const maxAudio = 20 * 1024 * 1024;
const published = z.strictObject({
  version: z.literal(1),
  ...program.shape,
  assets: z
    .array(
      asset.extend({
        bytes: z.number().int().positive().max(maxTake),
        sha256: digest,
      }),
    )
    .max(64),
  ui,
});
const status = z.strictObject({
  generation: z.string().min(1),
  revision: revisionId,
  program: published.nullable(),
  history: z
    .array(z.strictObject({ revision: revisionId, at: z.string() }))
    .max(50),
});
export type RadioProgram = z.infer<typeof published>;
export type RadioStatus = z.infer<typeof status>;
const empty: RadioProgram = {
  version: 1,
  assets: [],
  stations: [[], [], []],
  ads: [],
  links: {},
  dayOnly: [],
  songsPerBreak: 4,
  ui: { headline: '', accent: 'peach' },
};
const request = z.strictObject({
  target: z.enum(['household', 'rack']).optional(),
  action: z.enum([
    'status',
    'listen',
    'takes',
    'preview',
    'publish',
    'rollback',
  ]),
  track: id.optional(),
  program: z.union([program, draft]).optional(),
  expected: revisionId.optional(),
  restore: revisionId.optional(),
  preview: digest.optional(),
});
type Input = z.infer<typeof request>;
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
}

export class Radio {
  constructor(
    private sql: SQL,
    private sites: Pick<
      KthxSitesClient,
      'readFiles' | 'radioStatus' | 'releaseRadio'
    >,
    private reader?: () => Promise<string>,
    private ownerLogin?: (person: string) => string | undefined,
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

  private async stage(
    sql: SQL,
    studio: Studio,
    input: Input,
    manifest: string,
    revision: string,
    createdBy?: string,
  ) {
    check(studio.person);
    await sql`INSERT INTO mate_radio_proposals (thread,owner,session,id,request,program,expires)
      VALUES (${studio.key},${studio.person},${studio.sessionId},${crypto.randomUUID()},
        ${JSON.stringify({ ...input, createdBy })},${manifest}::text::jsonb,now()+interval '30 minutes')
      ON CONFLICT (thread) DO UPDATE SET owner=excluded.owner, session=excluded.session,
        id=excluded.id, request=excluded.request, program=excluded.program, expires=excluded.expires`;
    return {
      revision,
      pendingApproval: true,
      message:
        'No change made. Owner must review and approve in private chat audio panel within 30 minutes.',
    };
  }

  async pending(studio: Studio) {
    if (!studio.person) return null;
    const [row] = await this.sql`
      SELECT id, request, program
      FROM mate_radio_proposals WHERE thread=${studio.key} AND owner=${studio.person}
        AND session=${studio.sessionId} AND expires>now()`;
    if (!row) return null;
    const {
      target = 'rack',
      restore,
      action,
      expected,
      program,
      createdBy,
    } = JSON.parse(row.request);
    if (
      target === 'household' &&
      (!createdBy || this.ownerLogin?.(studio.person) !== createdBy)
    )
      return null;
    const sources =
      target === 'household' && action === 'publish'
        ? Object.fromEntries(
            draft
              .parse(program)
              .assets.flatMap((a) => ('take' in a ? [[a.id, a.take]] : [])),
          )
        : undefined;
    return {
      id: row.id,
      target,
      action,
      expected,
      restore,
      program: row.program,
      sources,
    };
  }

  async approve(
    studio: Studio,
    id: string,
    authorize: () => Promise<boolean>,
    target: 'rack' | 'household' = 'rack',
  ) {
    check(studio.person && (await authorize()));
    const [row] = await this.sql`
      DELETE FROM mate_radio_proposals WHERE thread=${studio.key} AND owner=${studio.person}
        AND session=${studio.sessionId} AND expires>now() AND id=${id}
        AND coalesce(request::json->>'target','rack')=${target} RETURNING request`;
    check(row);
    const { createdBy, ...args } = JSON.parse(row.request);
    if (target === 'household') {
      check(createdBy && createdBy === this.ownerLogin?.(studio.person));
      return this.#release(request.parse(args), studio, createdBy, authorize);
    }
    return this.command(args, authorize);
  }

  private caller(createdBy: string) {
    return {
      ownerLogin: RADIO_PRINCIPAL,
      role: 'member',
      principalKind: 'agent',
      createdBy,
    } as const;
  }

  private async status(createdBy: string, restore?: string) {
    check(this.sites.radioStatus);
    const live = status.parse(
      await this.sites.radioStatus(this.caller(createdBy), restore),
    );
    if (live.program) validate(live.program);
    return live;
  }

  private async prepareHousehold(
    input: Input,
    studio: Studio,
    live: RadioStatus,
  ) {
    const blobs: Record<string, string> = {};
    let program: RadioProgram;
    if (input.action === 'rollback') {
      check(input.restore !== undefined && !input.program);
      const restored = input.restore === '0' ? empty : live.program;
      check(restored);
      program = restored;
    } else {
      check(
        input.restore === undefined &&
          (input.action === 'preview' || input.action === 'publish'),
      );
      const plan = draft.parse(input.program);
      validate(plan);
      const assets: RadioProgram['assets'] = [];
      let total = 0;
      for (const item of plan.assets) {
        const { id, kind, title } = item;
        if ('take' in item) {
          const [row] = await this
            .sql`SELECT audio FROM mate_audio_takes WHERE id=${item.take}
            AND thread=${studio.key} AND owner=${studio.person} AND octet_length(audio)<=${maxTake}`;
          check(row);
          const data = Buffer.from(row.audio);
          checkMp3(data, kind === 'music' ? 600 : 120);
          const sha256 = sha(data);
          total += data.length;
          check(total <= maxAudio);
          blobs[sha256] = data.toString('base64');
          assets.push({ id, kind, title, bytes: data.length, sha256 });
        } else {
          const source = live.program?.assets.find(
            (a) => a.kind === kind && a.sha256 === item.sha256,
          );
          check(source);
          total += source.bytes;
          check(total <= maxAudio);
          assets.push({
            id,
            kind,
            title,
            bytes: source.bytes,
            sha256: source.sha256,
          });
        }
      }
      program = published.parse({ version: 1, ...plan, assets });
    }
    check(
      program.assets.reduce((sum, a) => sum + a.bytes, 0) <= maxAudio &&
        Buffer.byteLength(JSON.stringify(program)) <= 65536,
    );
    const preview = sha(
      JSON.stringify([live.generation, live.revision, program]),
    );
    return { program, blobs, preview };
  }

  private async household(
    input: Input,
    studio: Studio,
    authorize: () => Promise<boolean>,
  ) {
    check(
      studio.person &&
        input.action !== 'listen' &&
        (!input.restore ||
          input.action === 'rollback' ||
          input.action === 'status'),
    );
    const login = this.ownerLogin?.(studio.person);
    check(login);
    const live = await this.status(
      login,
      input.restore === '0' ? undefined : input.restore,
    );
    const { revision } = live;
    if (input.action === 'status') {
      check((await authorize()) && this.ownerLogin?.(studio.person) === login);
      return live;
    }
    if (input.action === 'takes') {
      const takes = await this
        .sql`SELECT id,name,octet_length(audio) AS bytes FROM mate_audio_takes
        WHERE owner=${studio.person} AND thread=${studio.key} ORDER BY created_at DESC,id`;
      check((await authorize()) && this.ownerLogin?.(studio.person) === login);
      return { revision, takes };
    }
    const { program, preview } = await this.prepareHousehold(
      input,
      studio,
      live,
    );
    check((await authorize()) && this.ownerLogin?.(studio.person) === login);
    if (input.action === 'preview') return { revision, program, preview };
    check(
      input.expected === revision &&
        (input.action === 'rollback' || input.preview === preview),
    );
    return this.stage(
      this.sql,
      studio,
      { ...input, preview },
      JSON.stringify(program),
      revision,
      login,
    );
  }

  async #release(
    input: Input,
    studio: Studio,
    login: string,
    authorize: () => Promise<boolean>,
  ) {
    check(
      input.target === 'household' &&
        (input.action === 'publish' || input.action === 'rollback') &&
        studio.person &&
        this.sites.releaseRadio,
    );
    const live = await this.status(
      login,
      input.restore === '0' ? undefined : input.restore,
    );
    const { program, blobs, preview } = await this.prepareHousehold(
      input,
      studio,
      live,
    );
    check(
      input.preview === preview &&
        input.expected === live.revision &&
        (await authorize()) &&
        this.ownerLogin?.(studio.person) === login,
    );
    const { generation, revision } = await this.status(login);
    check(
      generation === live.generation &&
        revision === live.revision &&
        (await authorize()) &&
        this.ownerLogin?.(studio.person) === login,
    );
    return this.sites.releaseRadio(this.caller(login), {
      generation,
      expected: revision,
      program,
      blobs,
    });
  }

  async command(
    args: unknown,
    authorize: () => Promise<boolean>,
    propose?: Studio,
    audio?: Pick<AudioTakes, 'add'>,
  ) {
    check(await authorize());
    const input = request.parse(args);
    if (input.target === 'household') {
      check(propose?.person);
      return this.household(input, propose, authorize);
    }
    check(
      this.reader && input.action !== 'takes' && input.restore === undefined,
    );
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
        return this.stage(
          tx,
          propose,
          input,
          candidate ? candidate.manifest : previous.manifest,
          revision,
        );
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
        'Program Radio Folly. Set target=household for the household site, preserving the station and Pip. Status returns live programming and history. Takes lists MP3s from this private chat only. For each household asset provide take UUID (2 MiB each, 20 MiB total) or sha256 of same-kind live audio; include ui.headline and ui.accent. Preview and publish the same complete draft; rollback with expected and restore revision (0 clears programming). Site audio is retained after take deletion. Default target=rack: IDs name private radio-folly-inbox MP3s without extensions (2 MiB each, 32 MiB total). Listen with track=ID to attach one inbox MP3 in private chat without publishing. Three ordered station lists of music IDs prepend local songs; links map music IDs to DJ IDs. Preview the entire program; publish the same program with expected=revision and preview hash. Rollback with expected=revision. Publish and rollback require explicit owner approval in the private chat audio panel within 30 minutes. Status reads the feed, not the speaker.',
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

  async feed(req: Request): Promise<Response> {
    const deny = () => new Response(null, { status: 404 });
    const { pathname, search } = new URL(req.url);
    const key =
      /^\/api\/radio-folly\/(manifest\.json|blobs\/[a-f0-9]{64})$/.exec(
        pathname,
      )?.[1];
    if (!this.reader || !key || req.method !== 'GET' || search) return deny();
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
