import { and, eq, inArray, sql } from 'drizzle-orm';
import type { EnrolmentDeps } from '../auth/enrol.ts';
import type { GatewayDeps } from '../auth/gateway.ts';
import { authRoutes } from '../auth/routes.ts';
import type { Database } from '../db/client.ts';
import { githubPullStates, repositories } from '../db/schema.ts';
import { type BosunRouteDeps, bosunRoutes } from './bosun-route.ts';
import { commandRoutes, type DispatchDeps } from './dispatch.ts';
import {
  type GitHubSetupRouteDeps,
  githubSetupRoutes,
} from './github-setup-route.ts';
import { type McpRouteDeps, mcpRoutes } from './mcp-route.ts';
import { isAdminPrincipal } from './role.ts';
import { type StatusRouteDeps, statusRoutes } from './status-route.ts';
import { attemptLogTextRoutes, streamRoutes } from './streams.ts';
import { uploadRoutes } from './upload.ts';
import { type WebhookRouteDeps, webhookRoutes } from './webhook-route.ts';

export const HEALTH_PATH = '/healthz';

export const READY_PATH = '/readyz';

async function readyResponse(db: Database): Promise<Response> {
  try {
    await db.execute(sql`select 1`);
    return new Response('ok\n');
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    return new Response(`not ready: ${detail}\n`, { status: 503 });
  }
}

export type ClientRoute = Response | Bun.HTMLBundle;

export function webRoutes<Client extends Record<string, ClientRoute>>(
  client: Client,
  deps: DispatchDeps,
  auth: EnrolmentDeps & GatewayDeps,
  webhook: WebhookRouteDeps,
  bosun: BosunRouteDeps,
  githubSetup: GitHubSetupRouteDeps,
  status: StatusRouteDeps,
  mcp: McpRouteDeps,
) {
  return {
    ...client,
    '/api/session-pull-states': async (request: Request) => {
      if (request.method !== 'POST') return new Response(null, { status: 405 });
      const authn = await deps.authenticate(request);
      if (authn.kind !== 'authenticated' || !isAdminPrincipal(authn.principal))
        return new Response(null, { status: 403 });
      const urls: unknown = await request.json().catch(() => null);
      if (
        !Array.isArray(urls) ||
        !urls.length ||
        urls.length > 200 ||
        !urls.every((u) => typeof u === 'string' && u.length <= 512)
      )
        return new Response(null, { status: 400 });
      const url = sql<string>`'https://github.com/' || ${repositories.fullName} || '/pull/' || ${githubPullStates.number}::text`;
      const rows = await auth.db
        .select({
          url,
          state: githubPullStates.state,
          updatedAt: githubPullStates.updatedAt,
        })
        .from(githubPullStates)
        .innerJoin(
          repositories,
          eq(repositories.id, githubPullStates.repositoryId),
        )
        .where(and(eq(repositories.access, 'active'), inArray(url, urls)));
      return Response.json(rows, { headers: { 'cache-control': 'no-store' } });
    },
    [HEALTH_PATH]: new Response('ok\n'),
    [READY_PATH]: () => readyResponse(auth.db),
    ...authRoutes(auth),
    ...commandRoutes(deps),
    ...streamRoutes(deps),
    ...attemptLogTextRoutes(deps),
    ...uploadRoutes(deps),
    ...githubSetupRoutes(githubSetup),
    ...webhookRoutes(webhook),
    ...bosunRoutes(bosun),
    ...mcpRoutes(mcp),
    ...statusRoutes(status),
  };
}
