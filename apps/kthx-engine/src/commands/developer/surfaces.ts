import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ExternalMcpApp } from '../../config/manifest.schema.ts';
import { UNSERVED_HOSTNAME } from '../../config/manifest.ts';
import { installation } from '../../db/schema.ts';
import { type Command, failed, ok, type Principal } from '../types.ts';

export const getDeveloperSurfacesInput = z
  .object({})
  .strict()
  .describe(
    "Read where the developer surfaces answer: this MCP endpoint's private and public addresses, public app MCP endpoints, and kthx's origin and zone. Changes nothing.",
  );
export type GetDeveloperSurfacesInput = z.infer<
  typeof getDeveloperSurfacesInput
>;

export interface DeveloperSurfaces {
  readonly externalMcpApps?: readonly ExternalMcpApp[];
  readonly disconnectedMcpApps?: readonly ExternalMcpApp[];
  readonly canManageExternalMcp?: boolean;
  readonly adminMcp: {
    readonly private: string | null;
    readonly public: string | null;
  };
  readonly kthx: { readonly origin: string; readonly zone: string } | null;
}

export const getDeveloperSurfaces: Command<
  GetDeveloperSurfacesInput,
  DeveloperSurfaces
> = async (_input, context) => {
  const { hostname, publicHostname, externalMcpApps } =
    context.manifest.controlPlane;
  const kthx = context.adapters.kthx?.() ?? null;
  const paused = new Set(context.manifest.installation.disconnectedMcpHosts);
  const active = externalMcpApps?.filter((app) => !paused.has(app.host));
  const inactive = externalMcpApps?.filter((app) => paused.has(app.host));
  return ok({
    ...(active?.length ? { externalMcpApps: active } : {}),
    ...(externalMcpApps?.length && canManageExternalMcp(context.principal)
      ? {
          canManageExternalMcp: true,
          ...(inactive?.length ? { disconnectedMcpApps: inactive } : {}),
        }
      : {}),
    adminMcp: {
      private:
        hostname === UNSERVED_HOSTNAME ? null : `https://${hostname}/mcp`,
      public: publicHostname === null ? null : `https://${publicHostname}/mcp`,
    },
    kthx: kthx === null ? null : { origin: kthx.origin, zone: kthx.zone },
  });
};

export function canManageExternalMcp(principal: Principal) {
  return (
    principal.kind === 'human' &&
    (!principal.role || principal.role === 'admin')
  );
}
export const setExternalMcpConnectionInput = z.strictObject({
  host: z.string().min(1).max(253),
  connected: z.boolean(),
});
export const setExternalMcpConnection: Command<
  z.infer<typeof setExternalMcpConnectionInput>,
  { connected: boolean }
> = async ({ host, connected }, context) => {
  if (!canManageExternalMcp(context.principal))
    return failed('FORBIDDEN', 'Human administrator required.');
  if (
    !context.manifest.controlPlane.externalMcpApps?.some(
      (app) => app.host === host,
    )
  )
    return failed('NOT_FOUND', 'Unknown external MCP endpoint.');
  const current = sql`coalesce(${installation.manifest} #> '{installation,disconnectedMcpHosts}', '[]'::jsonb)`;
  const remaining = sql`(${current} - ${host}::text)`;
  const next = connected
    ? remaining
    : sql`${remaining} || jsonb_build_array(${host}::text)`;
  const [saved] = await context.db
    .update(installation)
    .set({
      manifest: sql`jsonb_set(${installation.manifest},'{installation,disconnectedMcpHosts}',${next})`,
    })
    .returning({ id: installation.id });
  if (!saved) return failed('NOT_FOUND', 'No stored installation.');
  return ok({ connected });
};
