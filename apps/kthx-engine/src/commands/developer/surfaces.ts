import { z } from 'zod';
import type { ExternalMcpApp } from '../../config/manifest.schema.ts';
import { UNSERVED_HOSTNAME } from '../../config/manifest.ts';
import { type Command, ok } from '../types.ts';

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
  return ok({
    ...(externalMcpApps?.length ? { externalMcpApps } : {}),
    adminMcp: {
      private:
        hostname === UNSERVED_HOSTNAME ? null : `https://${hostname}/mcp`,
      public: publicHostname === null ? null : `https://${publicHostname}/mcp`,
    },
    kthx: kthx === null ? null : { origin: kthx.origin, zone: kthx.zone },
  });
};
