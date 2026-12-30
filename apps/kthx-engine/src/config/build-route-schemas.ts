import { z } from 'zod';

const nonEmptyString = z.string().trim().min(1);

export const DEFAULT_CLOUD_BUILD_ENDPOINT = 'https://cloudbuild.googleapis.com';
export const DEFAULT_CLOUD_LOGS_ENDPOINT = 'https://logging.googleapis.com';
export const DEFAULT_IN_CLUSTER_ENDPOINT = 'https://kubernetes.default.svc';
export const DEFAULT_IN_CLUSTER_NAMESPACE = 'kthx-build';
export const DEFAULT_IN_CLUSTER_SERVICE_ACCOUNT = 'kthx-build';

export const githubActionsConfigSchema = z
  .object({
    name: nonEmptyString,
    adapter: z.literal('github-actions'),
    sealPublicKey: nonEmptyString.optional(),
  })
  .strict();

export const cloudBuildConfigSchema = z
  .object({
    name: nonEmptyString,
    adapter: z.literal('cloud-build'),
    endpoint: z.url().default(DEFAULT_CLOUD_BUILD_ENDPOINT),
    logsEndpoint: z.url().default(DEFAULT_CLOUD_LOGS_ENDPOINT),
    project: nonEmptyString,
    region: nonEmptyString,
    image: nonEmptyString,
  })
  .strict();

const tolerationSchema = z
  .object({
    key: nonEmptyString.optional(),
    operator: z.enum(['Equal', 'Exists']).optional(),
    value: z.string().optional(),
    effect: z.enum(['NoSchedule', 'PreferNoSchedule', 'NoExecute']).optional(),
  })
  .strict();

export type Toleration = z.infer<typeof tolerationSchema>;

export const inClusterConfigSchema = z
  .object({
    name: nonEmptyString,
    adapter: z.literal('in-cluster'),
    endpoint: z.url().default(DEFAULT_IN_CLUSTER_ENDPOINT),
    namespace: nonEmptyString.default(DEFAULT_IN_CLUSTER_NAMESPACE),
    image: nonEmptyString,
    serviceAccount: nonEmptyString.default(DEFAULT_IN_CLUSTER_SERVICE_ACCOUNT),
    nodeSelector: z.record(nonEmptyString, z.string()).optional(),
    tolerations: z.array(tolerationSchema).optional(),
  })
  .strict();

export const bosunConfigSchema = z
  .object({
    name: nonEmptyString,
    adapter: z.literal('bosun'),
    class: nonEmptyString,
    provenanceBuilderId: nonEmptyString,
  })
  .strict();

export const buildRouteAdapterSchema = z.enum([
  'github-actions',
  'cloud-build',
  'in-cluster',
  'bosun',
]);

export const buildRouteSchema = z.discriminatedUnion('adapter', [
  githubActionsConfigSchema,
  cloudBuildConfigSchema,
  inClusterConfigSchema,
  bosunConfigSchema,
]);
