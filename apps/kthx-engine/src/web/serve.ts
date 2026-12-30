import { z } from 'zod';
import { createAdapterRegistry } from '../adapters/registry.ts';
import type { EnrolmentDeps } from '../auth/enrol.ts';
import { authenticateRequest, type GatewayDeps } from '../auth/gateway.ts';
import { bindInstallationOwner } from '../auth/owner.ts';
import {
  authenticateAgentProxyRequest,
  OidcProxyVerifier,
} from '../auth/proxy.ts';
import { resolveAgentToken } from '../auth/session.ts';
import { type Principal, systemClock } from '../commands/types.ts';
import { engineEnvVar, readEnv } from '../config/env.ts';
import {
  currentInstallation,
  loadInstallation,
} from '../config/manifest-store.ts';
import { CredentialKeyring } from '../crypto/credential-envelope.ts';
import { createDb } from '../db/client.ts';
import {
  GitHubAppAuth,
  githubAppWebhookSecret,
} from '../integrations/github/app-auth.ts';
import { enrichInstallationFromConnectors } from '../reconciler/connector-loop.ts';
import {
  httpRequestCounter,
  httpRequestDuration,
  initTelemetry,
  logInfo,
  tracer,
} from '../telemetry/index.ts';
import { BOSUN_SECRET_VAR } from './bosun-route.ts';
import {
  type ConsoleSocketData,
  createConsoleProxy,
  isConsoleProxyPath,
  proxyWebSocketHandlers,
} from './console-proxy.ts';
import { hostOf, inClusterHostnames, scopeToHost } from './host-scope.ts';
import { type ClientRoute, webRoutes } from './routes.ts';
import { STATUS_PATH } from './status-route.ts';
import { type StreamSocketData, streamWebSocket } from './streams.ts';

export const OWNER_LOGIN_VAR = engineEnvVar('KTHX_ENGINE_OWNER_LOGIN');
export const PROXY_ISSUER_VAR = engineEnvVar('KTHX_ENGINE_PROXY_ISSUER');
export const PROXY_AUDIENCE_VAR = engineEnvVar('KTHX_ENGINE_PROXY_AUDIENCE');
export const PROXY_JWKS_FILE_VAR = engineEnvVar('KTHX_ENGINE_PROXY_JWKS_FILE');
export const AGENT_SUBJECTS_VAR = engineEnvVar('KTHX_ENGINE_AGENT_SUBJECTS');
export const MATE_UPSTREAM_VAR = engineEnvVar('KTHX_ENGINE_MATE_UPSTREAM');
export const MATE_TOKEN_PATH_VAR = engineEnvVar('KTHX_ENGINE_MATE_TOKEN_PATH');
export const KTHX_UPSTREAM_VAR = engineEnvVar('KTHX_ENGINE_KTHX_UPSTREAM');
export const KTHX_TOKEN_PATH_VAR = engineEnvVar('KTHX_ENGINE_KTHX_TOKEN_PATH');
export const RADIO_FEED_PATH_VAR = engineEnvVar('KTHX_ENGINE_RADIO_FEED_PATH');

export function instrumentRoutes<T extends Record<string, any>>(routes: T): T {
  const instrumented: Record<string, any> = {};
  for (const [path, handler] of Object.entries(routes)) {
    if (typeof handler === 'function') {
      instrumented[path] = async (
        req: Request,
        server: Bun.Server<ConsoleSocketData>,
      ) => {
        const startTime = Date.now();
        return tracer.startActiveSpan(
          `HTTP ${req.method} ${path}`,
          async (span: any) => {
            span.setAttribute('http.method', req.method);
            span.setAttribute('http.target', path);

            try {
              const res = await (
                handler as (
                  r: Request,
                  s: Bun.Server<ConsoleSocketData>,
                ) => Promise<Response | undefined> | Response | undefined
              )(req, server);
              const durationSec = (Date.now() - startTime) / 1000;
              const status = res?.status ?? 101;

              httpRequestCounter.add(1, { path, status: String(status) });
              httpRequestDuration.record(durationSec, {
                path,
                status: String(status),
              });

              span.setAttribute('http.status_code', status);
              span.setStatus({ code: status < 400 ? 1 : 2 });
              span.end();
              return res;
            } catch (err) {
              const durationSec = (Date.now() - startTime) / 1000;
              httpRequestCounter.add(1, { path, status: '500' });
              httpRequestDuration.record(durationSec, {
                path,
                status: '500',
              });

              span.setStatus({ code: 2, message: String(err) });
              span.recordException(
                err instanceof Error ? err : new Error(String(err)),
              );
              span.end();
              throw err;
            }
          },
        );
      };
    } else {
      instrumented[path] = handler;
    }
  }
  return instrumented as T;
}

export function mountConsoleRoutes<T extends Record<string, unknown>>(
  scoped: T,
  controlPlane: string,
  consoleProxy: (
    request: Request,
    server: Bun.Server<ConsoleSocketData>,
  ) => Promise<Response | undefined>,
): {
  routes: Omit<T, typeof STATUS_PATH>;
  fetch: (
    request: Request,
    server: Bun.Server<ConsoleSocketData>,
  ) => Response | Promise<Response | undefined>;
} {
  const { [STATUS_PATH]: fallback, ...routes } = scoped;
  const controlHost = controlPlane.toLowerCase();
  return {
    routes: routes as Omit<T, typeof STATUS_PATH>,
    fetch(request, srv) {
      const pathname = new URL(request.url).pathname;
      if (hostOf(request) === controlHost && isConsoleProxyPath(pathname)) {
        return consoleProxy(request, srv);
      }
      if (typeof fallback === 'function') {
        return (
          fallback as (
            req: Request,
            server: Bun.Server<ConsoleSocketData>,
          ) => Response | Promise<Response>
        )(request, srv);
      }
      return new Response('not found\n', { status: 404 });
    },
  };
}

export async function start(
  client: Record<string, ClientRoute>,
  { development }: { development: boolean },
): Promise<void> {
  initTelemetry('web');

  const db = createDb();
  const loaded = await loadInstallation(db);
  const manifest = loaded.manifest;
  const adapters = createAdapterRegistry({
    manifest,
    db,
    clock: systemClock,
  });

  let current = { manifest, adapters };
  let enrichInFlight: Promise<void> | null = null;
  let lastEnrichAt = 0;
  const ENRICH_TTL_MS = 60_000;

  const scheduleEnrich = (base: typeof loaded) => {
    if (enrichInFlight !== null || Date.now() - lastEnrichAt < ENRICH_TTL_MS) {
      return;
    }
    lastEnrichAt = Date.now();
    enrichInFlight = enrichInstallationFromConnectors(
      base.manifest,
      base.policy,
      createAdapterRegistry({
        manifest: base.manifest,
        db,
        clock: systemClock,
      }),
      db,
    )
      .then((enriched) => {
        if (!Bun.deepEquals(enriched, current.manifest, true)) {
          current = {
            manifest: enriched,
            adapters: createAdapterRegistry({
              manifest: enriched,
              db,
              clock: systemClock,
            }),
          };
        }
      })
      .catch(() => {})
      .finally(() => {
        enrichInFlight = null;
      });
  };
  scheduleEnrich(loaded);

  const installationNow = async () => {
    const next = await currentInstallation(db);
    if (next === null) return current;
    if (!Bun.deepEquals(next.manifest, loaded.manifest, true)) {
      current = {
        manifest: next.manifest,
        adapters: createAdapterRegistry({
          manifest: next.manifest,
          db,
          clock: systemClock,
        }),
      };
      lastEnrichAt = 0;
    }
    scheduleEnrich(next);
    return current;
  };

  const commandContext = async (principal: Principal) => {
    const installation = await installationNow();
    return {
      principal,
      clock: systemClock,
      db,
      adapters: installation.adapters,
      manifest: installation.manifest,
    };
  };

  const parseList = (raw: string | undefined) =>
    (raw ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  const proxyIssuers = [
    ...new Set(
      parseList(readEnv(Bun.env, PROXY_ISSUER_VAR)).map((s) =>
        s.replace(/\/+$/, ''),
      ),
    ),
  ];
  const proxyAudience =
    readEnv(Bun.env, PROXY_AUDIENCE_VAR)?.trim() || 'kthx-engine';
  const proxyJwksFile = readEnv(Bun.env, PROXY_JWKS_FILE_VAR)?.trim() || null;
  const agentSubjects = parseList(readEnv(Bun.env, AGENT_SUBJECTS_VAR));
  const agentProxy =
    proxyIssuers.length > 0 && agentSubjects.length > 0
      ? new OidcProxyVerifier({
          issuer: proxyIssuers,
          audience: proxyAudience,
          subject: agentSubjects,
          jwksFile: proxyJwksFile,
        })
      : null;

  const ownerLogin = readEnv(Bun.env, OWNER_LOGIN_VAR)?.trim().toLowerCase();
  if (ownerLogin && !z.email().safeParse(ownerLogin).success) {
    throw new Error(`${OWNER_LOGIN_VAR} must be an email address`);
  }
  const owner = ownerLogin
    ? await bindInstallationOwner({ db, clock: systemClock }, ownerLogin)
    : undefined;

  const auth: EnrolmentDeps & GatewayDeps = {
    db,
    clock: systemClock,
    ...(owner ? { owner } : {}),
    relyingParty: {
      id: manifest.controlPlane.hostname,
      name: manifest.installation.name,
      origin: `https://${manifest.controlPlane.hostname}`,
    },
  };

  const keyring = CredentialKeyring.fromEnvironment(Bun.env);

  const rawRoutes = webRoutes(
    client,
    {
      authenticate: (request) => authenticateRequest(request, auth),
      context: commandContext,
    },
    auth,
    {
      db,
      clock: systemClock,
      secret: () => githubAppWebhookSecret(db, keyring),
      current: installationNow,
    },
    {
      db,
      clock: systemClock,
      secret: readEnv(Bun.env, BOSUN_SECRET_VAR)?.trim() || null,
    },
    {
      authenticate: (request) => authenticateRequest(request, auth),
      auth: async () => {
        const installation = await installationNow();
        return new GitHubAppAuth({
          db,
          clock: systemClock,
          keyring,
          env: Bun.env,
          apiBaseUrl: installation.manifest.github.apiBaseUrl,
          webBaseUrl: installation.manifest.github.webBaseUrl,
          controlPlaneHostname: installation.manifest.controlPlane.hostname,
          installationName: installation.manifest.installation.name,
          appSlug: installation.manifest.github.appSlug ?? null,
          webhookUrl: installation.manifest.github.webhookUrl ?? null,
        });
      },
    },
    { db, current: installationNow },
    {
      authenticate: async (request) => {
        const proxied = await authenticateAgentProxyRequest(
          request,
          agentProxy,
        );
        if (proxied !== null) return proxied;
        const principal = await resolveAgentToken(request, auth);
        return principal === null
          ? { kind: 'anonymous' as const }
          : { kind: 'authenticated' as const, principal };
      },
      context: commandContext,
    },
  );

  const consoleProxy = createConsoleProxy({
    controlPlane: manifest.controlPlane.hostname,
    mateUpstream: readEnv(Bun.env, MATE_UPSTREAM_VAR)?.trim() || null,
    mateTokenPath: readEnv(Bun.env, MATE_TOKEN_PATH_VAR)?.trim() || null,
    kthxUpstream: readEnv(Bun.env, KTHX_UPSTREAM_VAR)?.trim() || null,
    kthxTokenPath: readEnv(Bun.env, KTHX_TOKEN_PATH_VAR)?.trim() || null,
    radioFeedPath: readEnv(Bun.env, RADIO_FEED_PATH_VAR)?.trim() || null,
    authenticate: (request) => authenticateRequest(request, auth),
    dispatchInternal: async (request, principal) => {
      const target = new URL(request.url).pathname;
      const impersonatedAuth: EnrolmentDeps & GatewayDeps = {
        ...auth,
      };
      const scoped = webRoutes(
        {},
        {
          authenticate: async () => ({ kind: 'authenticated', principal }),
          context: commandContext,
        },
        impersonatedAuth,
        {
          db,
          clock: systemClock,
          secret: () => githubAppWebhookSecret(db, keyring),
          current: installationNow,
        },
        {
          db,
          clock: systemClock,
          secret: null,
        },
        {
          authenticate: async () => ({
            kind: 'forbidden',
            message: 'member view cannot change GitHub App settings',
          }),
          auth: async () => {
            throw new Error('member view cannot access GitHub App settings');
          },
        },
        { db, current: installationNow },
        {
          authenticate: async () => ({
            kind: 'forbidden',
            message: 'member view cannot call MCP',
          }),
          context: commandContext,
        },
      );
      if (target === '/internal/auth/session') {
        return Response.json({
          ok: true,
          value: { principal, claimed: true, gatewayUnlinked: false },
        });
      }
      const handler = (scoped as Record<string, unknown>)[target];
      if (typeof handler === 'function') {
        return (handler as (r: Request) => Promise<Response>)(request);
      }
      return undefined;
    },
  });

  const instrumented = instrumentRoutes(rawRoutes);

  const websocket: Bun.WebSocketHandler<ConsoleSocketData> = {
    open(socket) {
      if (socket.data.kind === 'proxy') {
        proxyWebSocketHandlers.open?.(
          socket as Bun.ServerWebSocket<
            Extract<ConsoleSocketData, { kind: 'proxy' }>
          >,
        );
      } else {
        streamWebSocket.open?.(socket as Bun.ServerWebSocket<StreamSocketData>);
      }
    },
    message(socket, message) {
      if (socket.data.kind === 'proxy') {
        proxyWebSocketHandlers.message?.(
          socket as Bun.ServerWebSocket<
            Extract<ConsoleSocketData, { kind: 'proxy' }>
          >,
          message,
        );
      } else {
        streamWebSocket.message?.(
          socket as Bun.ServerWebSocket<StreamSocketData>,
          message,
        );
      }
    },
    close(socket, code, reason) {
      if (socket.data.kind === 'proxy') {
        proxyWebSocketHandlers.close?.(
          socket as Bun.ServerWebSocket<
            Extract<ConsoleSocketData, { kind: 'proxy' }>
          >,
          code,
          reason,
        );
      } else {
        streamWebSocket.close?.(
          socket as Bun.ServerWebSocket<StreamSocketData>,
          code,
          reason,
        );
      }
    },
  };

  const scoped = development
    ? instrumented
    : scopeToHost(instrumented, {
        controlPlane: manifest.controlPlane.hostname,
        public: manifest.controlPlane.publicHostname,
        hooks: Bun.env.KTHX_HOOKS_HOSTNAME,
        builds: Bun.env.KTHX_BUILDS_HOSTNAME,
        inCluster: inClusterHostnames(Bun.env),
      });
  const mounted = mountConsoleRoutes(
    scoped,
    manifest.controlPlane.hostname,
    consoleProxy,
  );

  const server = Bun.serve<ConsoleSocketData>({
    port: Number(Bun.env.PORT ?? 3000),
    development,
    routes: mounted.routes as never,
    fetch: mounted.fetch,
    websocket,
    maxRequestBodySize: 32 * 1024 * 1024,
  });

  logInfo(`kthx-engine web → ${server.url} (${manifest.installation.name})`, {
    url: String(server.url),
    installation: manifest.installation.name,
  });
}
