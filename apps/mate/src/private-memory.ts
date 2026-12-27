import type { SQL } from 'bun';
import { z } from 'zod';
import type { ScopedMemoryStore } from './scoped-memory.ts';

export const SCOPED_MEMORY_MAX = 16_000;

export class MemoryFull extends Error {
  constructor() {
    super(
      'Make room first. Memories and suggestions share 16,000 characters and 100 entries.',
    );
  }
}

export function checkPrivateCapacity(entries: string[]) {
  if (entries.length > 100 || entries.join('\n\n').length > SCOPED_MEMORY_MAX)
    throw new MemoryFull();
}

const text = z
  .string()
  .trim()
  .min(1)
  .max(SCOPED_MEMORY_MAX)
  .refine((value) => !value.includes('\0'));
const existing = {
  id: z.union([z.literal('legacy'), z.uuid()]),
  revision: z.uuid(),
};
const changeSchema = z.union([
  z.strictObject({ action: z.enum(['add', 'suggest']), text }),
  z.strictObject({ ...existing, action: z.literal('edit'), text }),
  z.strictObject({
    ...existing,
    action: z.enum(['pause', 'resume', 'delete', 'approve', 'reject']),
  }),
]);
type Change = z.infer<typeof changeSchema>;
type Fact = {
  id: string;
  revision: string;
  text: string;
  paused: boolean;
  pending: boolean;
  source: 'settings' | 'chat';
  updatedAt: Date;
  lastIncludedAt: Date | null;
};

export class PrivateFacts {
  constructor(
    private readonly sql: SQL,
    private readonly ready: () => Promise<void>,
  ) {}

  async list(owner: string) {
    await this.ready();
    return this.sql<
      Fact[]
    >`SELECT id, revision, text, paused, pending, source, updated_at AS "updatedAt", last_included_at AS "lastIncludedAt" FROM mate_private_facts WHERE owner=${owner} ORDER BY created_at,id`;
  }

  async read(
    owner: string,
    remaining: number,
    capture?: (record: () => Promise<void>) => void,
  ) {
    await this.ready();
    const facts = await this.sql<Pick<Fact, 'revision' | 'text'>[]>`
      SELECT revision, text FROM mate_private_facts
      WHERE owner = ${owner} AND NOT paused AND NOT pending
      ORDER BY created_at, id
    `;
    const included: string[] = [];
    const lines: string[] = [];
    for (const fact of facts) {
      if (fact.text.length > remaining) continue;
      included.push(fact.revision);
      lines.push(fact.text);
      remaining -= fact.text.length + 2;
    }
    if (included.length)
      capture?.(async () => {
        await this
          .sql`UPDATE mate_private_facts SET last_included_at=GREATEST(last_included_at, statement_timestamp()) WHERE owner=${owner} AND NOT pending AND NOT paused AND revision IN ${this.sql(included)}`;
      });
    return lines.join('\n\n');
  }

  async change(owner: string, change: Change) {
    await this.ready();
    return this.sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext('user'), hashtext(${owner}))`;
      const rows = await tx<
        Fact[]
      >`SELECT id,revision,text,paused,pending FROM mate_private_facts WHERE owner=${owner} FOR UPDATE`;
      const current =
        'id' in change
          ? rows.find(
              (row) => row.id === change.id && row.revision === change.revision,
            )
          : undefined;
      if ('id' in change && !current) return 'stale';
      const { action } = change;
      if (
        current &&
        current.pending !== (action === 'approve' || action === 'reject')
      )
        return 'invalid';
      if (current && (action === 'delete' || action === 'reject')) {
        await tx`DELETE FROM mate_private_facts WHERE owner=${owner} AND id=${current.id}`;
        return 'ok';
      }
      if ('text' in change) {
        const [note] =
          await tx`SELECT text FROM mate_scoped_memory WHERE scope='user' AND subject=${owner}`;
        const contents = [
          note?.text,
          ...rows.filter((row) => row !== current).map((row) => row.text),
          change.text,
        ].filter(Boolean);
        checkPrivateCapacity(contents);
      }
      if (current) {
        const updated = 'text' in change ? change.text : current.text;
        const paused =
          action === 'pause' || (action === 'edit' && current.paused);
        await tx`UPDATE mate_private_facts SET text=${updated},paused=${paused},pending=false,revision=gen_random_uuid(),updated_at=clock_timestamp(),last_included_at=CASE WHEN text=${updated} THEN last_included_at ELSE NULL END WHERE owner=${owner} AND id=${current.id}`;
      } else if ('text' in change) {
        const suggested = action === 'suggest';
        await tx`INSERT INTO mate_private_facts(owner,text,pending,source) VALUES (${owner},${change.text},${suggested},${suggested ? 'chat' : 'settings'})`;
      }
      return 'ok';
    });
  }
}

export async function privateMemoryRoute(
  request: Request,
  owner: string,
  store: ScopedMemoryStore | undefined,
  memberView: boolean,
  stopped: boolean,
) {
  const reply = (body: unknown, status = 200) =>
    Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  if (memberView)
    return reply({ error: 'Memory is unavailable in member view.' }, 403);
  if (new URL(request.url).search)
    return reply(
      { error: 'Memory always belongs to the signed-in person.' },
      400,
    );
  if (!['GET', 'POST'].includes(request.method))
    return reply({ error: 'Unsupported method.' }, 405);
  if (!store?.facts || (stopped && request.method === 'POST'))
    return reply({ error: 'Memory store unavailable.' }, 503);
  const key = { scope: 'user' as const, id: owner };
  try {
    if (request.method === 'POST') {
      const parsed = changeSchema.safeParse(
        await request.json().catch(() => null),
      );
      if (!parsed.success)
        return reply({ error: 'Invalid memory change.' }, 400);
      const change = parsed.data;
      if ('id' in change && change.id === 'legacy') {
        if (change.action === 'approve' || change.action === 'reject')
          return reply({ error: 'Not a suggestion.' }, 400);
        const saved =
          change.action === 'pause' || change.action === 'resume'
            ? await store.setPaused(
                owner,
                change.revision,
                change.action === 'pause',
              )
            : await store.compareAndWrite(
                key,
                change.action === 'edit' ? change.text : '',
                change.revision,
                owner,
              );
        if (!saved) return reply({ error: 'Memory changed elsewhere.' }, 409);
      } else {
        const result = await store.facts.change(owner, change);
        if (result === 'stale')
          return reply({ error: 'Memory changed elsewhere.' }, 409);
        if (result === 'invalid')
          return reply(
            { error: 'Review pending suggestions separately.' },
            400,
          );
      }
      if (change.action === 'suggest') return reply({ pending: true });
    }
    const [note, facts] = await Promise.all([
      store.inspect(key),
      store.facts.list(owner),
    ]);
    return reply({
      items: [
        ...(note.revision
          ? [{ ...note, id: 'legacy', pending: false, source: 'legacy' }]
          : []),
        ...facts,
      ],
    });
  } catch (error) {
    if (error instanceof MemoryFull)
      return reply({ error: error.message }, 400);
    return reply({ error: 'Memory store unavailable.' }, 503);
  }
}
