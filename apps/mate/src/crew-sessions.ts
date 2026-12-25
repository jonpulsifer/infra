import type { SQL } from 'bun';
import { z } from 'zod';
import type { People, PersonEntry } from './people.ts';

const key = {
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  issuer: z.url({ protocol: /^https$/ }).max(512),
  client: z.string().min(1).max(512),
  host: z.hostname(),
};

export const CrewSessionRequest = z.discriminatedUnion('action', [
  z.strictObject({
    ...key,
    action: z.literal('create'),
    personId: z.string().min(1).max(64),
    subject: z.string().regex(/^userid:[1-9][0-9]{0,19}$/),
    login: z.string().min(3).max(320).trim().toLowerCase(),
  }),
  z.strictObject({ ...key, action: z.literal('resolve') }),
  z.strictObject({ ...key, action: z.literal('revoke') }),
]);

export function hasCrewAdminGrant(person: PersonEntry): boolean {
  return (
    !!person.ownerLogin ||
    (person.agentAccess?.all ?? person.superAdmin === true) ||
    person.admin === true
  );
}

export class CrewSessions {
  constructor(private readonly sql: SQL) {}

  async handle(input: z.infer<typeof CrewSessionRequest>, people: People) {
    const { digest, issuer, host, client } = input;
    if (input.action === 'revoke') {
      await this.sql`DELETE FROM mate_crew_sessions WHERE digest = ${digest}
        AND host = ${host} AND issuer = ${issuer} AND client = ${client}`;
      return { revoked: true };
    }
    if (input.action === 'create') {
      const { login, subject } = input;
      const person = people.signedIn(login);
      if (!person || person.id !== input.personId) return null;
      return this.sql.begin(async (tx) => {
        await tx`DELETE FROM mate_crew_sessions WHERE expires_at <= now()`;
        await tx`INSERT INTO mate_crew_bindings (issuer, subject, person_id)
          VALUES (${issuer}, ${subject}, ${person.id}) ON CONFLICT DO NOTHING`;
        const [created] = await tx`INSERT INTO mate_crew_sessions
          (digest, host, client, login, issuer, subject, expires_at)
          SELECT ${digest}, ${host}, ${client}, ${login}, issuer, subject, now() + interval '24 hours'
          FROM mate_crew_bindings WHERE issuer = ${issuer} AND subject = ${subject} AND person_id = ${person.id}
          RETURNING 1`;
        return created ? { created: true } : null;
      });
    }
    const [row] = await this
      .sql`SELECT s.login, b.person_id FROM mate_crew_sessions s
      JOIN mate_crew_bindings b USING (issuer, subject)
      WHERE s.digest = ${digest} AND s.host = ${host} AND s.client = ${client}
        AND s.issuer = ${issuer} AND s.expires_at > now()`;
    if (!row) return null;
    const person = people.signedIn(row.login);
    if (!person || person.id !== row.person_id) return null;
    return {
      id: person.id,
      login: row.login,
      name: person.name,
      role: hasCrewAdminGrant(person) ? 'admin' : 'member',
    };
  }
}

export async function handleCrewSession(
  request: Request,
  sessions: Pick<CrewSessions, 'handle'> | undefined,
  people: People,
) {
  const failure = (status: number, error: string) =>
    Response.json({ error }, { status });
  if (!sessions) return failure(503, 'session store unavailable');
  const input = CrewSessionRequest.safeParse(
    await request.json().catch(() => null),
  );
  if (!input.success) return failure(400, 'invalid session request');
  try {
    const result = await sessions.handle(input.data, people);
    return result
      ? Response.json(result)
      : failure(403, 'Crew session refused');
  } catch {
    return failure(503, 'session store unavailable');
  }
}
