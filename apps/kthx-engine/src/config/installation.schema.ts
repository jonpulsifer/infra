import { z } from 'zod';
import { buildRouteSchema } from './build-route-schemas.ts';

const nonEmptyString = z.string().trim().min(1);

export const targetNameSchema = nonEmptyString
  .max(63)
  .regex(
    /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/,
    'must be lowercase letters, digits and hyphens',
  );

export const zoneSchema = nonEmptyString.regex(
  /^(localhost|(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+)$/,
  'must be a lowercase DNS name or localhost',
);

export const appNamespaceSchema = nonEmptyString.refine(
  (pattern) => pattern.includes('{app}'),
  { message: 'must contain {app}, or every App shares one namespace' },
);

export const reachSchema = z.enum(['none', 'private', 'public']);

export const dnsZoneSchema = z
  .object({
    name: zoneSchema,
    reaches: z.array(z.enum(['private', 'public'])).min(1),
  })
  .strict();

export const externalAuthSchema = z
  .object({
    name: nonEmptyString,
    namespace: nonEmptyString,
    port: z.number().int().positive(),
  })
  .strict();

export const clusterAnchorSchema = z
  .object({
    name: targetNameSchema,
    controlPlane: z.boolean().optional(),
    apiServer: z.url().optional(),
    namespace: nonEmptyString.default('kthx-apps'),
    appNamespace: appNamespaceSchema.default('app-{app}'),
    datastoreNamespace: nonEmptyString.default('kthx-datastores'),
    tunnelHostname: nonEmptyString.optional(),
    logHistorySeconds: z.number().int().nonnegative().optional(),
    reachableRegistries: z.array(nonEmptyString).optional(),
    servedHosts: z.array(nonEmptyString).optional(),
    externalAuth: externalAuthSchema.optional(),
  })
  .strict();

export const gcpAnchorSchema = z
  .object({
    name: targetNameSchema.optional(),
    project: nonEmptyString.optional(),
    region: nonEmptyString,
    artifactsProject: nonEmptyString.optional(),
    sourceBucket: nonEmptyString.optional(),
    network: nonEmptyString.optional(),
    serviceAccount: nonEmptyString.optional(),
    policyEndpoint: z.url().optional(),
    endpoint: z.url().optional(),
    hostingEndpoint: z.url().optional(),
    logHistorySeconds: z.number().int().nonnegative().optional(),
    reachableRegistries: z.array(nonEmptyString).optional(),
    servedHosts: z.array(nonEmptyString).optional(),
    signer: nonEmptyString.optional(),
    attestor: nonEmptyString.optional(),
  })
  .strict();

export const cloudflareAnchorSchema = z
  .object({
    name: targetNameSchema.optional(),
    account: nonEmptyString.optional(),
    endpoint: z.url().optional(),
    servedHosts: z.array(nonEmptyString).optional(),
  })
  .strict();

export const vercelAnchorSchema = z
  .object({
    name: targetNameSchema.optional(),
    team: nonEmptyString.optional(),
    endpoint: z.url().optional(),
    servedHosts: z.array(nonEmptyString).optional(),
  })
  .strict();

export const buildWorkflowSchema = nonEmptyString.regex(
  /^[^/@\s]+\/[^/@\s]+\/\.github\/workflows\/[^@\s]+@\S+$/,
  'must be owner/repo/.github/workflows/<file>@<ref>',
);

export const installationConfigSchema = z
  .object({
    name: nonEmptyString,
    clusters: z
      .array(clusterAnchorSchema)
      .min(1)
      .refine(
        (clusters) =>
          new Set(clusters.map((c) => c.name)).size === clusters.length,
        'cluster names must be unique',
      )
      .refine(
        (clusters) => clusters.filter((c) => c.controlPlane).length <= 1,
        'at most one cluster may be marked controlPlane',
      ),
    gcp: gcpAnchorSchema.optional(),
    cloudflare: z.union([z.boolean(), cloudflareAnchorSchema]).optional(),
    vercel: z.union([z.boolean(), vercelAnchorSchema]).optional(),
    dns: z
      .object({
        zones: z.array(dnsZoneSchema).min(1),
      })
      .strict()
      .optional(),
    charts: z
      .object({
        app: nonEmptyString.optional(),
      })
      .strict()
      .optional(),
    supplyChain: z
      .object({
        registry: z
          .union([nonEmptyString, z.array(nonEmptyString).min(1)])
          .transform((value) => (typeof value === 'string' ? [value] : value))
          .optional(),
        verifier: nonEmptyString.optional(),
        signer: nonEmptyString.optional(),
        attestor: nonEmptyString.optional(),
      })
      .strict()
      .optional(),
    github: z
      .object({
        appSlug: nonEmptyString.optional(),
        accounts: z.array(nonEmptyString).min(1).optional(),
        buildWorkflow: buildWorkflowSchema.nullable().optional(),
      })
      .strict()
      .optional(),
    build: z
      .object({
        routes: z
          .array(buildRouteSchema)
          .refine(
            (routes) =>
              new Set(routes.map((r) => r.name)).size === routes.length,
            'build route names must be unique',
          ),
        zeroConfigFrontend: nonEmptyString.optional(),
      })
      .strict(),
    policy: z
      .object({
        targetOrder: z.array(nonEmptyString).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type ClusterAnchor = z.infer<typeof clusterAnchorSchema>;
export type GcpAnchor = z.infer<typeof gcpAnchorSchema>;
export type CloudflareAnchor = z.infer<typeof cloudflareAnchorSchema>;
export type VercelAnchor = z.infer<typeof vercelAnchorSchema>;
export type ExternalAuthConfig = z.infer<typeof externalAuthSchema>;
export type InstallationConfig = z.infer<typeof installationConfigSchema>;
