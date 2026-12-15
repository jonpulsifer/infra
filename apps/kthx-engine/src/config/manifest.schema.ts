import type { FederationConfig } from '@repo/archive/federation';
import { z } from 'zod';

const nonEmptyString = z.string().trim().min(1);

const appNamespaceSchema = nonEmptyString.refine(
  (pattern) => pattern.includes('{app}'),
  { message: 'must contain {app}, or every App shares one namespace' },
);

export const targetNameSchema = nonEmptyString
  .max(63)
  .regex(
    /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/,
    'must be lowercase letters, digits and hyphens',
  );

const zone = nonEmptyString.regex(
  /^(localhost|(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+)$/,
  'must be a lowercase DNS name or localhost',
);

const headerName = nonEmptyString.regex(
  /^[A-Za-z0-9-]+$/,
  'must be an HTTP header name',
);

export const gatewayAuthSchema = z
  .object({
    adapterKey: nonEmptyString,
    issuer: z.string().url(),
    subjectHeader: headerName,
  })
  .strict();

export const targetAdapterSchema = z.enum([
  'kubernetes',
  'cloudrun',
  'static',
  'vercel',
  'cloudflare-pages',
]);

export const storeAdapterSchema = z.enum([
  'onepassword',
  'gcp-secret-manager',
  'vercel',
]);

import {
  buildRouteAdapterSchema,
  buildRouteSchema,
} from './build-route-schemas.ts';

export { buildRouteAdapterSchema, buildRouteSchema };

const kubernetesDeliverySchema = z.discriminatedUnion('flavour', [
  z
    .object({
      flavour: z.literal('flux-helmrelease'),
      namespace: nonEmptyString,
      sourceRef: z
        .object({
          name: nonEmptyString,
          namespace: nonEmptyString,
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      flavour: z.literal('argo-application'),
      namespace: nonEmptyString,
      project: nonEmptyString,
      repoUrl: nonEmptyString,
      revision: nonEmptyString,
      server: nonEmptyString,
    })
    .strict(),
]);

const reachSchema = z.enum(['none', 'private', 'public']);

export const sharedServicesSchema = z
  .object({
    sourceBucket: nonEmptyString,
    artifactsProject: nonEmptyString,
    secretStoreContainer: nonEmptyString,
  })
  .strict();

const repositoryPath = nonEmptyString.refine(
  (value) => !value.startsWith('/') && !value.split(/[\\/]/).includes('..'),
  'must stay inside the repository',
);

const vesselFacts = {
  name: targetNameSchema,
  servedHosts: z.array(nonEmptyString).optional(),
  reachableRegistries: z.array(nonEmptyString).optional(),
  shared: sharedServicesSchema.optional(),
  terraformRoot: repositoryPath.optional(),
};

export const vesselSeedSchema = z.discriminatedUnion('kind', [
  z
    .object({
      ...vesselFacts,
      kind: z.literal('cluster'),
      location: z
        .object({
          apiServer: z.url(),
        })
        .strict()
        .optional(),
    })
    .strict(),
  z
    .object({
      ...vesselFacts,
      kind: z.literal('gcp-project'),
      location: z
        .object({
          project: nonEmptyString,
          network: z
            .object({
              name: nonEmptyString,
              region: nonEmptyString,
            })
            .strict()
            .optional(),
        })
        .strict()
        .optional(),
    })
    .strict(),
  z
    .object({
      ...vesselFacts,
      kind: z.literal('vercel-team'),
      location: z
        .object({
          team: nonEmptyString,
        })
        .strict()
        .optional(),
    })
    .strict(),
  z
    .object({
      ...vesselFacts,
      kind: z.literal('cloudflare-account'),
      location: z
        .object({
          account: nonEmptyString,
          endpoint: z.url().optional(),
        })
        .strict()
        .optional(),
    })
    .strict(),
]);

export const targetSeedSchema = z.discriminatedUnion('adapter', [
  z
    .object({
      vessel: targetNameSchema,
      adapter: z.literal('kubernetes'),
      reaches: z.array(reachSchema).optional(),
      authReaches: z.array(reachSchema).optional(),
      connection: z
        .object({
          namespace: nonEmptyString,
          appNamespace: appNamespaceSchema.optional(),
          datastoreNamespace: nonEmptyString.optional(),
          delivery: kubernetesDeliverySchema,
          logHistorySeconds: z.number().int().nonnegative().optional(),
          chartValues: z.record(z.string(), z.unknown()).optional(),
        })
        .strict()
        .optional(),
    })
    .strict(),
  z
    .object({
      vessel: targetNameSchema,
      adapter: z.literal('cloudrun'),
      connection: z
        .object({
          region: nonEmptyString,
          endpoint: z.url().optional(),
          policyEndpoint: z.url().optional(),
          serviceAccount: nonEmptyString.optional(),
          logHistorySeconds: z.number().int().nonnegative().optional(),
        })
        .strict()
        .optional(),
    })
    .strict(),
  z
    .object({
      vessel: targetNameSchema,
      adapter: z.literal('static'),
      connection: z
        .object({
          endpoint: z.url().optional(),
        })
        .strict()
        .optional(),
    })
    .strict(),
  z
    .object({
      vessel: targetNameSchema,
      adapter: z.literal('vercel'),
      connection: z
        .object({
          endpoint: z.url().optional(),
        })
        .strict()
        .optional(),
    })
    .strict(),
  z
    .object({
      vessel: targetNameSchema,
      adapter: z.literal('cloudflare-pages'),
      connection: z
        .object({
          endpoint: z.url().optional(),
        })
        .strict()
        .optional(),
    })
    .strict(),
]);

export const installationManifestSchema = z
  .object({
    installation: z
      .object({
        name: nonEmptyString,
        controlPlaneVessel: targetNameSchema,
        disconnectedMcpHosts: z.array(zone).optional(),
        homeVessel: targetNameSchema,
      })
      .strict(),

    auth: z
      .object({
        gateway: gatewayAuthSchema.nullable(),
      })
      .strict(),

    dns: z
      .object({
        zones: z
          .array(
            z
              .object({
                name: zone,
                reaches: z.array(z.enum(['private', 'public'])).min(1),
              })
              .strict(),
          )
          .min(1),
      })
      .strict(),

    sources: z
      .object({
        buckets: z.array(nonEmptyString).min(1),
      })
      .strict(),

    charts: z
      .object({
        app: nonEmptyString,
      })
      .strict(),

    supplyChain: z
      .object({
        registry: z
          .union([nonEmptyString, z.array(nonEmptyString).min(1)])
          .transform((value) => (typeof value === 'string' ? [value] : value)),
        verifier: nonEmptyString,
        signer: nonEmptyString,
        attestor: nonEmptyString.optional(),
      })
      .strict(),

    github: z
      .object({
        webBaseUrl: z
          .url()
          .refine((value) => !value.endsWith('/'), 'must not end with a slash'),
        accounts: z.array(nonEmptyString).min(1).optional(),
        appSlug: nonEmptyString.optional(),
        webhookUrl: z.url().optional(),
        apiBaseUrl: z
          .url()
          .refine((value) => !value.endsWith('/'), 'must not end with a slash'),
        buildWorkflow: nonEmptyString
          .regex(
            /^[^/@\s]+\/[^/@\s]+\/\.github\/workflows\/[^@\s]+@\S+$/,
            'must be owner/repo/.github/workflows/<file>@<ref>',
          )
          .nullable(),
        infrastructureRepository: nonEmptyString
          .regex(/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/, 'must be owner/name')
          .optional(),
      })
      .strict(),

    build: z
      .object({
        routes: z
          .array(buildRouteSchema)
          .refine(
            (routes) =>
              new Set(routes.map((r) => r.name)).size === routes.length,
            'build route names must be unique',
          ),
        zeroConfigFrontend: nonEmptyString,
      })
      .strict(),

    secretStore: z
      .object({
        adapter: storeAdapterSchema.exclude(['vercel']),
        endpoint: z.string().url().optional(),
      })
      .strict()
      .refine(
        (store) =>
          store.adapter !== 'onepassword' || store.endpoint !== undefined,
        {
          error:
            'the onepassword adapter needs an endpoint: a Connect server is self-hosted, so there is no universal address to assume',
          path: ['endpoint'],
        },
      ),

    vessels: z
      .array(vesselSeedSchema)
      .min(1)
      .refine(
        (vessels) =>
          new Set(vessels.map((v) => v.name)).size === vessels.length,
        'vessel names must be unique',
      ),

    targets: z
      .array(targetSeedSchema)
      .min(1)
      .refine(
        (targets) =>
          new Set(targets.map((t) => `${t.vessel}/${t.adapter}`)).size ===
          targets.length,
        'a vessel carries one surface of each kind',
      ),
  })
  .strict()
  .superRefine((manifest, context) => {
    const declared = new Set(manifest.vessels.map((vessel) => vessel.name));
    manifest.targets.forEach((target, index) => {
      if (declared.has(target.vessel)) return;
      context.addIssue({
        code: 'custom',
        path: ['targets', index, 'vessel'],
        message: `no vessel named ${target.vessel} is declared`,
      });
    });

    for (const key of ['controlPlaneVessel', 'homeVessel'] as const) {
      if (declared.has(manifest.installation[key])) continue;
      context.addIssue({
        code: 'custom',
        path: ['installation', key],
        message: `no vessel named ${manifest.installation[key]} is declared`,
      });
    }

    manifest.vessels.forEach((vessel, index) => {
      const isHome = vessel.name === manifest.installation.homeVessel;
      if (isHome && vessel.shared === undefined) {
        context.addIssue({
          code: 'custom',
          path: ['vessels', index, 'shared'],
          message: `${vessel.name} is this installation's home vessel and must declare its shared services`,
        });
      }
      if (!isHome && vessel.shared !== undefined) {
        context.addIssue({
          code: 'custom',
          path: ['vessels', index, 'shared'],
          message: `only ${manifest.installation.homeVessel}, this installation's home vessel, may declare shared services`,
        });
      }
    });
  });

export type TargetAdapter = z.infer<typeof targetAdapterSchema>;
export type StoreAdapter = z.infer<typeof storeAdapterSchema>;
export type BuildRouteAdapter = z.infer<typeof buildRouteAdapterSchema>;
export type BuildRouteConfig = z.infer<typeof buildRouteSchema>;
export type TargetSeed = z.infer<typeof targetSeedSchema>;
export type VesselSeed = z.infer<typeof vesselSeedSchema>;
export type SharedServices = z.infer<typeof sharedServicesSchema>;
export type GatewayAuthConfig = z.infer<typeof gatewayAuthSchema>;

export type AuthoredManifest = z.infer<typeof installationManifestSchema>;

export const externalMcpAppsSchema = z.array(
  z.strictObject({ app: targetNameSchema, host: zone, access: nonEmptyString }),
);
export type ExternalMcpApp = z.infer<typeof externalMcpAppsSchema>[number];

export type InstallationManifest = AuthoredManifest & {
  readonly cloud: {
    readonly federation: FederationConfig | null;
  };
  readonly boundary: {
    readonly trustedGateway: boolean;
  };
  readonly controlPlane: {
    readonly hostname: string;
    readonly publicHostname: string | null;
    readonly reservedHostnames: readonly string[];
    readonly externalMcpApps?: readonly ExternalMcpApp[];
    readonly version: string | null;
  };
};

type PointedAt = Pick<AuthoredManifest, 'installation' | 'vessels'>;

function pointedVessel(manifest: PointedAt, name: string): VesselSeed {
  const vessel = manifest.vessels.find((declared) => declared.name === name);
  if (vessel === undefined) {
    throw new Error(`no vessel named ${name} is declared`);
  }
  return vessel;
}

export function homeVesselOf(manifest: PointedAt): VesselSeed {
  return pointedVessel(manifest, manifest.installation.homeVessel);
}

export function controlPlaneVesselOf(manifest: PointedAt): VesselSeed {
  return pointedVessel(manifest, manifest.installation.controlPlaneVessel);
}

export function sharedServicesOf(manifest: PointedAt): SharedServices {
  const home = homeVesselOf(manifest);
  if (home.shared === undefined) {
    throw new Error(`${home.name} declares no shared services`);
  }
  return home.shared;
}

export function homeVesselProjectOf(manifest: PointedAt): string | null {
  const location = homeVesselOf(manifest).location;
  return location !== undefined && 'project' in location
    ? location.project
    : null;
}

export function isDeclaredInstallationVessel(
  manifest: Pick<AuthoredManifest, 'installation'>,
  vessel: string,
): boolean {
  return (
    vessel === manifest.installation.homeVessel ||
    vessel === manifest.installation.controlPlaneVessel
  );
}

export function terraformRootOf(
  manifest: Pick<AuthoredManifest, 'vessels'>,
  vessel: string,
): string | null {
  const declared = manifest.vessels.find((seed) => seed.name === vessel);
  return declared?.terraformRoot ?? null;
}

export function toAuthoredManifest(
  manifest: InstallationManifest,
): AuthoredManifest {
  const {
    cloud: _cloud,
    boundary: _boundary,
    controlPlane: _controlPlane,
    ...authored
  } = manifest;
  return authored;
}
