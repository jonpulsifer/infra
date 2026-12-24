import type { SQL } from 'bun';
import { checkMp3 } from './radio.ts';

export const TAKE_LIMIT = 4 * 1024 * 1024;
const OWNER_LIMIT = 128 * 1024 * 1024;
const filename = /^[\p{L}\p{N}_][\p{L}\p{N} _.()-]{0,119}\.mp3$/iu;
type Scope = { owner: string; thread: string };
type Take = {
  id: string;
  name: string;
  saved: boolean;
  agent: boolean;
  bytes: number;
};

export class AudioTakes {
  constructor(private readonly sql: SQL) {}

  private active({ owner, thread }: Scope) {
    return this.sql`EXISTS (
      SELECT 1 FROM mate_threads t WHERE t.key = ${thread} AND t.person = ${owner}
        AND t.surface = 'web' AND t.channel_id = 'web' AND NOT t.archived
        AND t.automation_id IS NULL AND t.automation_origin IS NULL
        AND t.visibility = 'private' AND t.space_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM mate_thread_members WHERE thread_key = t.key AND person_id <> ${owner})
    )`;
  }

  async add(
    scope: Scope,
    name: string,
    data: Buffer,
    source: 'agent' | 'upload',
  ): Promise<'ok' | 'full' | 'invalid' | 'inactive'> {
    if (!filename.test(name) || !data.length || data.length > TAKE_LIMIT)
      return 'invalid';
    try {
      checkMp3(data, 600);
    } catch {
      return 'invalid';
    }
    const { owner, thread } = scope;
    return this.sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`audio:${owner}`}, 0))`;
      const [current] =
        await tx`SELECT key FROM mate_threads WHERE key = ${thread} AND person = ${owner} FOR UPDATE`;
      if (!current) return 'inactive';
      const [usage] = await tx`SELECT count(*) >= 128 OR
        COALESCE(sum(octet_length(audio)), 0) + ${data.length} > ${OWNER_LIMIT} AS full
        FROM mate_audio_takes WHERE owner = ${owner}`;
      if (usage.full) return 'full';
      const [added] =
        await tx`INSERT INTO mate_audio_takes (id, owner, thread, name, audio, agent)
        SELECT ${crypto.randomUUID()}, ${owner}, ${thread}, ${name}, ${data}, ${source === 'agent'}
        WHERE ${this.active(scope)} RETURNING id`;
      return added ? 'ok' : 'inactive';
    });
  }

  async list(scope: Scope) {
    const rows: (Take & { local: boolean })[] = await this.sql`
      SELECT id, name, saved, agent, octet_length(audio) AS bytes, thread = ${scope.thread} AS local
      FROM mate_audio_takes WHERE owner = ${scope.owner} AND (thread = ${scope.thread} OR saved)
        AND ${this.active(scope)} ORDER BY created_at DESC, id`;
    const takes: Take[] = [];
    const library: Take[] = [];
    for (const { local, ...take } of rows) {
      if (local) takes.push(take);
      if (take.saved) library.push(take);
    }
    return { takes, library };
  }

  async read(
    scope: Scope,
    id: string,
  ): Promise<Buffer<ArrayBuffer> | undefined> {
    const [row] = await this.sql`SELECT audio FROM mate_audio_takes
      WHERE id = ${id} AND owner = ${scope.owner} AND (thread = ${scope.thread} OR saved)
        AND ${this.active(scope)}`;
    return row && Buffer.from(row.audio);
  }

  async save(scope: Scope, id: string, saved: boolean) {
    const [row] = await this.sql`UPDATE mate_audio_takes SET saved = ${saved}
      WHERE id = ${id} AND owner = ${scope.owner} AND (thread = ${scope.thread} OR saved)
        AND ${this.active(scope)} RETURNING id`;
    return !!row;
  }

  async delete(scope: Scope, id: string) {
    const [row] = await this.sql`DELETE FROM mate_audio_takes
      WHERE id = ${id} AND owner = ${scope.owner} AND thread = ${scope.thread} AND NOT saved
        AND ${this.active(scope)} RETURNING id`;
    return !!row;
  }
}

export function audioResponse(data: Buffer<ArrayBuffer>, range: string | null) {
  const size = data.length;
  const headers = new Headers({
    'Content-Type': 'audio/mpeg',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
  if (range === null) {
    headers.set('Content-Length', String(size));
    return new Response(data, { headers });
  }
  const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
  const invalid = () => {
    headers.set('Content-Range', `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  };
  if (!match || (!match[1] && !match[2])) return invalid();
  const first = Number(match[1]);
  const last = Number(match[2]);
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last))
    return invalid();
  const start = match[1] ? first : Math.max(0, size - last);
  const end = match[1] && match[2] ? last : size - 1;
  if (start >= size || start > end) return invalid();
  const stop = Math.min(end, size - 1);
  headers.set('Content-Range', `bytes ${start}-${stop}/${size}`);
  headers.set('Content-Length', String(stop - start + 1));
  return new Response(data.subarray(start, stop + 1), { status: 206, headers });
}
