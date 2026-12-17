import { z } from 'zod';
import {
  SCOPED_MEMORY_MAX,
  type ScopedMemoryKey,
  type ScopedMemoryStore,
} from './scoped-memory.ts';

export const SCOPED_MEMORY_PATH = '/api/memory';
const body = z.strictObject({
  text: z
    .string()
    .trim()
    .max(SCOPED_MEMORY_MAX)
    .refine((text) => !text.includes('\0')),
});

function reply(value: { text: string } | { error: string }, status = 200) {
  return Response.json(value, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

/** Called only after WebApi authentication and mutation origin checks. */
export async function scopedMemoryRoute(
  request: Request,
  options: {
    personId: string;
    superAdmin: boolean;
    memberView: boolean;
    stopped: boolean;
    store?: ScopedMemoryStore;
  },
): Promise<Response> {
  if (options.memberView)
    return reply({ error: 'Memory is unavailable in member view.' }, 403);
  const query = new URL(request.url).searchParams;
  const scope = query.get('scope') ?? 'user';
  const id = query.get('id');
  if (
    [...query.keys()].some((key) => key !== 'scope' && key !== 'id') ||
    query.getAll('scope').length > 1 ||
    query.getAll('id').length > 1
  )
    return reply({ error: 'Invalid memory scope.' }, 400);

  let key: ScopedMemoryKey;
  if (scope === 'user') {
    if (id !== null)
      return reply(
        { error: 'User memory always belongs to the signed-in user.' },
        400,
      );
    key = { scope, id: options.personId };
  } else if (scope === 'agent' || scope === 'workflow') {
    if (!options.superAdmin)
      return reply({ error: 'Crew superadmin required.' }, 403);
    const valid =
      scope === 'agent'
        ? /^[a-z0-9][a-z0-9-]{0,62}$/
        : /^[a-z][a-z0-9_-]{0,79}$/;
    if (id === null || !valid.test(id))
      return reply({ error: 'Invalid memory subject.' }, 400);
    key = { scope, id };
  } else return reply({ error: 'Invalid memory scope.' }, 400);

  const { method } = request;
  if (method !== 'GET' && method !== 'PUT')
    return reply({ error: 'Unsupported method.' }, 405);
  const { store } = options;
  if (!store || (method === 'PUT' && options.stopped))
    return reply({ error: 'Memory store unavailable.' }, 503);
  try {
    if (method === 'GET') return reply({ text: await store.read(key) });
    const parsed = body.safeParse(await request.json().catch(() => null));
    if (!parsed.success)
      return reply(
        { error: `Enter up to ${SCOPED_MEMORY_MAX} characters.` },
        400,
      );
    await store.write(key, parsed.data.text);
    return reply(parsed.data);
  } catch {
    // SQL or request errors must never send memory text into diagnostics.
    return reply({ error: 'Memory store unavailable.' }, 503);
  }
}
