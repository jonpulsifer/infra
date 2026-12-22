import { SQL } from 'bun';
import type { readSessionConfig } from './config.ts';
import {
  CrewSessions,
  handleCrewSession,
  hasCrewAdminGrant,
} from './crew-sessions.ts';
import { OidcTokenVerifier, type ProxyTokenVerifier } from './oidc.ts';
import { type People, readPeople } from './people.ts';
import { composeUrl, POOL_OPTIONS } from './store.ts';

export function sessionRoutes(
  auth: ProxyTokenVerifier,
  people: People,
  sessions: Pick<CrewSessions, 'handle'>,
) {
  return async (request: Request) => {
    const { pathname, search } = new URL(request.url);
    const registry =
      pathname === '/api/internal/people' && request.method === 'GET';
    const command =
      pathname === '/api/internal/crew-session' && request.method === 'POST';
    if (search || !(registry || command))
      return new Response(null, { status: 404 });
    const raw = request.headers.get('x-mate-proxy-auth');
    if (
      !raw?.startsWith('Bearer ') ||
      !(await auth.verify(raw.slice(7).trim()))
    )
      return Response.json(
        { error: 'proxy credential required' },
        { status: 403 },
      );
    if (command) return handleCrewSession(request, sessions, people);
    return Response.json({
      people: people.list().map((person) => ({
        id: person.id,
        name: person.name,
        logins: person.logins,
        profile: person.profile,
        crewAdmin: hasCrewAdminGrant(person),
      })),
    });
  };
}

export async function startSessions(
  config: ReturnType<typeof readSessionConfig>,
) {
  const people = readPeople(config.peopleFile, undefined, config.ownerLogin);
  const auth = new OidcTokenVerifier(
    {
      issuer: config.issuer,
      audience: 'crew-mate',
      subject: 'system:serviceaccount:kthx:crew-proxy-native',
    },
    { singleAudience: true },
  );
  const sql = new SQL(composeUrl(config.databaseUrl), {
    ...POOL_OPTIONS,
    max: 4,
    tls: {
      ca: await Bun.file(config.databaseCaFile).text(),
      cert: await Bun.file('/var/run/mate/db-client/tls.crt').text(),
      key: await Bun.file('/var/run/mate/db-client/tls.key').text(),
      rejectUnauthorized: true,
    },
  });
  const routes = sessionRoutes(auth, people, new CrewSessions(sql));
  const server = Bun.serve({
    port: config.port,
    maxRequestBodySize: 16384,
    async fetch(request) {
      if (
        request.method === 'GET' &&
        new URL(request.url).pathname === '/readyz'
      ) {
        try {
          const [row] = await sql`SELECT 1 FROM pg_stat_ssl
            WHERE pid = pg_backend_pid() AND ssl AND client_dn IS NOT NULL
              AND current_user = 'mate_sessions'
              AND has_table_privilege('mate_crew_sessions', 'SELECT')
              AND has_table_privilege('mate_crew_sessions', 'INSERT')
              AND has_table_privilege('mate_crew_sessions', 'DELETE')
              AND has_table_privilege('mate_crew_bindings', 'SELECT')
              AND has_table_privilege('mate_crew_bindings', 'INSERT')`;
          if (!row) return new Response(null, { status: 503 });
          return new Response('ok');
        } catch {
          return new Response(null, { status: 503 });
        }
      }
      return routes(request);
    },
    error: () => new Response(null, { status: 503 }),
  });
  return async () => {
    await server.stop(false);
    await sql.close({ timeout: 5 });
  };
}
