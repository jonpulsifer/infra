import { z } from 'zod';
import { MemoryFull } from './private-memory.ts';
import {
  SCOPED_MEMORY_MAX,
  type ScopedMemoryKey,
  type ScopedMemorySnapshot,
  type ScopedMemoryStore,
  WORKFLOW_MEMORY_LIMIT,
} from './scoped-memory.ts';

export const SCOPED_MEMORY_PATH = '/api/memory';
const body = z.strictObject({
  text: z
    .string()
    .trim()
    .max(SCOPED_MEMORY_MAX)
    .refine((text) => !text.includes('\0')),
});

const pauseBody = z.strictObject({
  paused: z.boolean(),
  expectedRevision: z.string().uuid(),
});
const inspectorBody = body.extend({ expectedRevision: z.string().nullable() });

function reply(
  value: ScopedMemorySnapshot | { text: string } | { error: string },
  status = 200,
) {
  return Response.json(value, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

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
  const inspect = query.get('inspect');
  if (
    [...query.keys()].some(
      (key) => key !== 'scope' && key !== 'id' && key !== 'inspect',
    ) ||
    query.getAll('scope').length > 1 ||
    query.getAll('id').length > 1 ||
    query.getAll('inspect').length > 1 ||
    (inspect !== null && inspect !== '1')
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

  const inspected = (note: ScopedMemorySnapshot) => ({
    ...note,
    maxLength: SCOPED_MEMORY_MAX,
    ...(scope === 'workflow' ? { contextLimit: WORKFLOW_MEMORY_LIMIT } : {}),
  });
  const { method } = request;
  if (method !== 'GET' && method !== 'PUT')
    return reply({ error: 'Unsupported method.' }, 405);
  const { store } = options;
  if (!store || (method === 'PUT' && options.stopped))
    return reply({ error: 'Memory store unavailable.' }, 503);
  try {
    if (method === 'GET')
      return reply(
        inspect
          ? inspected(await store.inspect(key))
          : { text: await store.read(key) },
      );
    const input: unknown = await request.json().catch(() => null);
    if (inspect) {
      const pause = scope === 'user' ? pauseBody.safeParse(input) : null;
      if (pause?.success) {
        const result = await store.setPaused(
          options.personId,
          pause.data.expectedRevision,
          pause.data.paused,
        );
        return result
          ? reply(inspected(result))
          : reply({ error: 'Memory revision is stale.' }, 409);
      }
      const parsed = inspectorBody.safeParse(input);
      if (!parsed.success)
        return reply({ error: 'Invalid memory write.' }, 400);
      const result = await store.compareAndWrite(
        key,
        parsed.data.text,
        parsed.data.expectedRevision,
        options.personId,
      );
      return result
        ? reply(inspected(result))
        : reply({ error: 'Memory revision is stale.' }, 409);
    }
    const parsed = body.safeParse(input);
    if (!parsed.success)
      return reply(
        { error: `Enter up to ${SCOPED_MEMORY_MAX} characters.` },
        400,
      );
    await store.write(key, parsed.data.text, options.personId);
    return reply(parsed.data);
  } catch (error) {
    if (error instanceof MemoryFull)
      return reply({ error: error.message }, 400);
    return reply({ error: 'Memory store unavailable.' }, 503);
  }
}
