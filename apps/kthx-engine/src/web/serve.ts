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
import { assertTrustedGatewayBoundary } from '../config/manifest.ts';
import {
  currentStoredManifest,
  loadStoredManifest,
} from '../config/manifest-store.ts';
import { CredentialKeyring } from '../crypto/credential-envelope.ts';
import { createDb } from '../db/client.ts';
import {
  GitHubAppAuth,
  githubAppWebhookSecret,
} from '../integrations/github/app-auth.ts';
import { BOSUN_SECRET_VAR } from './bosun-route.ts';
import { inClusterHostnames, scopeToHost } from './host-scope.ts';
import { type ClientRoute, webRoutes } from './routes.ts';
import { type StreamSocketData, streamWebSocket } from './streams.ts';

export const ENROLMENT_TOKEN_VAR = engineEnvVar('KTHX_ENGINE_ENROLMENT_TOKEN');
export const OWNER_LOGIN_VAR = engineEnvVar('KTHX_ENGINE_OWNER_LOGIN');
export const PROXY_ISSUER_VAR = engineEnvVar('KTHX_ENGINE_PROXY_ISSUER');
export const PROXY_EXTRA_ISSUERS_VAR = engineEnvVar(
  'KTHX_ENGINE_PROXY_EXTRA_ISSUERS',
);
export const PROXY_AUDIENCE_VAR = engineEnvVar('KTHX_ENGINE_PROXY_AUDIENCE');
export const CREW_PROXY_ISSUER_VAR = engineEnvVar(
  'KTHX_ENGINE_CREW_PROXY_ISSUER',
);
export const PROXY_SUBJECT_VAR = engineEnvVar('KTHX_ENGINE_PROXY_SUBJECT');
export const AGENT_SUBJECTS_VAR = engineEnvVar('KTHX_ENGINE_AGENT_SUBJECTS');
export const TAILNET_HOSTNAME_VAR = engineEnvVar(
  'KTHX_ENGINE_TAILNET_HOSTNAME',
);
export const EXTRA_TAILNET_HOSTNAMES_VAR = engineEnvVar(
  'KTHX_ENGINE_EXTRA_TAILNET_HOSTNAMES',
);

import {
  httpRequestCounter,
  httpRequestDuration,
  initTelemetry,
  logInfo,
  tracer,
} from '../telemetry/index.ts';

export function instrumentRoutes<T extends Record<string, any>>(routes: T): T {
  const instrumented: Record<string, any> = {};
  for (const [path, handler] of Object.entries(routes)) {
    if (typeof handler === 'function') {
      instrumented[path] = async (
        req: Request,
        server: Bun.Server<StreamSocketData>,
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
                  s: Bun.Server<StreamSocketData>,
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

export async function start(
  client: Record<string, ClientRoute>,
  { development }: { development: boolean },
): Promise<void> {
  initTelemetry('web');

  const db = createDb();
  const manifest = await loadStoredManifest(db);
  assertTrustedGatewayBoundary(manifest);
  const adapters = createAdapterRegistry({
    manifest,
    db,
    clock: systemClock,
  });

  let current = { manifest, adapters };
  const installationNow = async () => {
    const stored = await currentStoredManifest(db);
    if (stored === null || Bun.deepEquals(stored, current.manifest, true)) {
      return current;
    }
    current = {
      manifest: stored,
      adapters: createAdapterRegistry({
        manifest: stored,
        db,
        clock: systemClock,
      }),
    };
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
    ...new Set([
      ...parseList(readEnv(Bun.env, PROXY_ISSUER_VAR)).map((s) =>
        s.replace(/\/+$/, ''),
      ),
      ...parseList(readEnv(Bun.env, PROXY_EXTRA_ISSUERS_VAR)).map((s) =>
        s.replace(/\/+$/, ''),
      ),
    ]),
  ];
  const proxyAudience =
    readEnv(Bun.env, PROXY_AUDIENCE_VAR)?.trim() || 'kthx-engine';
  const proxySubject =
    readEnv(Bun.env, PROXY_SUBJECT_VAR)?.trim() ||
    'system:serviceaccount:kthx-engine:kthx-proxy';
  const agentSubjects = parseList(readEnv(Bun.env, AGENT_SUBJECTS_VAR));
  const agentProxy =
    proxyIssuers.length > 0 && agentSubjects.length > 0
      ? new OidcProxyVerifier({
          issuer: proxyIssuers,
          audience: proxyAudience,
          subject: agentSubjects,
        })
      : null;

  const ownerLogin = readEnv(Bun.env, OWNER_LOGIN_VAR)?.trim().toLowerCase();
  const tailnetHosts = [
    ...new Set([
      ...parseList(readEnv(Bun.env, TAILNET_HOSTNAME_VAR)).map((s) =>
        s.toLowerCase(),
      ),
      ...parseList(readEnv(Bun.env, EXTRA_TAILNET_HOSTNAMES_VAR)).map((s) =>
        s.toLowerCase(),
      ),
    ]),
  ];
  const tailnetHost = tailnetHosts[0] ?? null;
  if (ownerLogin && !z.email().safeParse(ownerLogin).success) {
    throw new Error(`${OWNER_LOGIN_VAR} must be an email address`);
  }
  const owner = ownerLogin
    ? await bindInstallationOwner({ db, clock: systemClock }, ownerLogin)
    : undefined;

  const crewProxyIssuer = readEnv(Bun.env, CREW_PROXY_ISSUER_VAR)?.trim();
  const auth: EnrolmentDeps & GatewayDeps = {
    crewProxy: crewProxyIssuer
      ? new OidcProxyVerifier(
          {
            issuer: crewProxyIssuer,
            audience: 'crew-engine',
            subject: 'system:serviceaccount:kthx:crew-proxy-native',
          },
          { singleAudience: true },
        )
      : null,
    db,
    clock: systemClock,
    ...(owner ? { owner } : {}),
    ...(owner && proxyIssuers.length > 0 && tailnetHost
      ? { ownerSignInUrl: `https://${tailnetHost}/` }
      : {}),
    relyingParty: {
      id: manifest.controlPlane.hostname,
      name: manifest.installation.name,
      origin: `https://${manifest.controlPlane.hostname}`,
    },
    enrolmentToken: readEnv(Bun.env, ENROLMENT_TOKEN_VAR)?.trim() || null,
    gateway: manifest.auth.gateway,
    proxy:
      proxyIssuers.length > 0
        ? new OidcProxyVerifier({
            issuer: proxyIssuers,
            audience: proxyAudience,
            subject: proxySubject,
          })
        : null,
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

  const instrumented = instrumentRoutes(rawRoutes);

  const server = Bun.serve<StreamSocketData>({
    port: Number(Bun.env.PORT ?? 3000),
    development,
    routes: development
      ? instrumented
      : scopeToHost(instrumented, {
          controlPlane: manifest.controlPlane.hostname,
          tailnet: tailnetHosts,
          public: manifest.controlPlane.publicHostname,
          hooks: Bun.env.KTHX_HOOKS_HOSTNAME,
          builds: Bun.env.KTHX_BUILDS_HOSTNAME,
          inCluster: inClusterHostnames(Bun.env),
        }),
    websocket: streamWebSocket,
    maxRequestBodySize: 32 * 1024 * 1024,
  });

  logInfo(`kthx-engine web → ${server.url} (${manifest.installation.name})`, {
    url: String(server.url),
    installation: manifest.installation.name,
  });
}
