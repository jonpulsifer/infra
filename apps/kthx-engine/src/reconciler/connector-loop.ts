import { and, eq } from 'drizzle-orm';
import type { KubernetesDeployAdapter } from '../adapters/deploy/kubernetes/index.ts';
import type { VercelDeployAdapter } from '../adapters/deploy/vercel/index.ts';
import type { AdapterRegistry } from '../commands/types.ts';
import type {
  InstallationManifest,
  StoreAdapter,
} from '../config/manifest.schema.ts';
import type { InstallationPolicy } from '../config/manifest.ts';
import type { Database } from '../db/client.ts';
import { targets, vessels } from '../db/schema.ts';
import type { KubernetesConnection } from '../domain/target.ts';
import type { VesselLocation } from '../domain/vessel.ts';

export async function enrichInstallationFromConnectors(
  manifest: InstallationManifest,
  policy: InstallationPolicy | null,
  adapters: Pick<AdapterRegistry, 'deploy' | 'discovery' | 'cloudflare'>,
  db: Database,
): Promise<InstallationManifest> {
  if (policy === null) return manifest;

  let next = manifest;

  // 1. Kubernetes clusters: auto-discover Flux sourceRef, Gateway + private IP,
  //    ClusterSecretStores, and synthesize chartValues.platform + reaches.
  const k8sAdapter = adapters.deploy('kubernetes') as
    | (KubernetesDeployAdapter & {
        discoverConnection?: KubernetesDeployAdapter['discoverConnection'];
      })
    | null;
  if (k8sAdapter?.discoverConnection) {
    for (const anchor of policy.clusters.values()) {
      try {
        const discovered = await k8sAdapter.discoverConnection(anchor);
        if (discovered === null) continue;
        const [vessel] = await db
          .select({ id: vessels.id })
          .from(vessels)
          .where(eq(vessels.name, anchor.name))
          .limit(1);
        if (vessel) {
          await db
            .update(targets)
            .set({
              connection: discovered.connection as KubernetesConnection,
              reaches: [...discovered.reaches],
              authReaches: [...discovered.authReaches],
            })
            .where(
              and(
                eq(targets.vesselId, vessel.id),
                eq(targets.adapter, 'kubernetes'),
              ),
            );
        }
        next = {
          ...next,
          targets: next.targets.map((t) =>
            t.vessel === anchor.name && t.adapter === 'kubernetes'
              ? {
                  ...t,
                  reaches: [...discovered.reaches],
                  authReaches: [...discovered.authReaches],
                  connection: {
                    namespace: discovered.connection.namespace,
                    appNamespace: discovered.connection.appNamespace,
                    datastoreNamespace:
                      discovered.connection.datastoreNamespace,
                    delivery: discovered.connection.delivery,
                    ...(discovered.connection.logHistorySeconds === undefined
                      ? {}
                      : {
                          logHistorySeconds:
                            discovered.connection.logHistorySeconds,
                        }),
                    ...(discovered.connection.chartValues === undefined
                      ? {}
                      : { chartValues: discovered.connection.chartValues }),
                  },
                }
              : t,
          ),
        };
      } catch {
        // Keep declared baseline when cluster is temporarily unreachable.
      }
    }
  }

  // 2. GCP: discover sourceBucket, Artifact Registry namespace, and KMS signer key
  //    when omitted from IaC.
  const discovery = adapters.discovery?.() ?? null;
  if (discovery && policy.gcpRegion !== null) {
    const home = next.vessels.find(
      (v) =>
        v.name === next.installation.homeVessel && v.kind === 'gcp-project',
    );
    const homeProject =
      home?.location && 'project' in home.location
        ? home.location.project
        : null;
    const artifactsProject = policy.gcpArtifactsProject ?? homeProject;

    if (homeProject && !policy.gcpSourceBucketExplicit) {
      const buckets = await discovery.buckets(homeProject).catch(() => null);
      if (buckets?.kind === 'found' && buckets.candidates.length > 0) {
        const picked =
          buckets.candidates.find((b) => b.includes('kthx-engine-source')) ??
          buckets.candidates.find((b) => b.includes('source')) ??
          buckets.suggested ??
          buckets.candidates[0]!;
        next = {
          ...next,
          sources: { buckets: [...buckets.candidates] },
          vessels: next.vessels.map((v) =>
            v.name === home?.name && v.shared
              ? { ...v, shared: { ...v.shared, sourceBucket: picked } }
              : v,
          ),
        };
      }
    }

    if (artifactsProject && !policy.gcpSignerExplicit) {
      const keys = await discovery
        .signingKeys(artifactsProject, policy.gcpRegion)
        .catch(() => null);
      if (keys?.kind === 'found' && keys.candidates.length > 0) {
        const picked =
          keys.candidates.find((k) => k.endsWith('/cryptoKeys/signer')) ??
          keys.suggested ??
          keys.candidates[0]!;
        next = {
          ...next,
          supplyChain: { ...next.supplyChain, signer: picked },
        };
      }
    }

    if (artifactsProject && !policy.gcpRegistryExplicit) {
      const repos = await discovery
        .artifactRegistries(artifactsProject, policy.gcpRegion)
        .catch(() => null);
      if (repos?.kind === 'found' && repos.candidates.length > 0) {
        next = {
          ...next,
          supplyChain: {
            ...next.supplyChain,
            registry: [...repos.candidates],
          },
        };
      }
    }
  }

  // 3. Cloudflare: auto-discover account ID (when omitted) and merge active zones.
  const cf = adapters.cloudflare?.() ?? null;
  if (cf && policy.cloudflareEnabled) {
    const cfVessel = next.vessels.find((v) => v.kind === 'cloudflare-account');
    if (cfVessel) {
      let accountId =
        cfVessel.location && 'account' in cfVessel.location
          ? cfVessel.location.account
          : undefined;
      if (!accountId && cf.listAccounts) {
        const accounts = await cf.listAccounts().catch(() => []);
        if (accounts.length === 1) {
          accountId = accounts[0]!.id;
          const location: VesselLocation = {
            kind: 'cloudflare-account',
            account: accountId,
          };
          await db
            .update(vessels)
            .set({ location })
            .where(eq(vessels.name, cfVessel.name));
          next = {
            ...next,
            vessels: next.vessels.map((v) =>
              v.name === cfVessel.name && v.kind === 'cloudflare-account'
                ? { ...v, location: { account: accountId! } }
                : v,
            ),
          };
        }
      }
      if (accountId) {
        const info = await cf.read(accountId).catch(() => null);
        if (info?.zones && info.zones.length > 0) {
          const merged = new Map<
            string,
            { name: string; reaches: ('private' | 'public')[] }
          >();
          for (const zone of next.dns.zones) {
            merged.set(zone.name, {
              name: zone.name,
              reaches: [...zone.reaches],
            });
          }
          for (const zone of info.zones) {
            if (zone.status !== 'active' || merged.has(zone.name)) continue;
            merged.set(zone.name, {
              name: zone.name,
              reaches: [
                ...(policy.dnsZoneOverrides.get(zone.name) ?? ['public']),
              ],
            });
          }
          next = { ...next, dns: { zones: [...merged.values()] } };
        }
      }
    }
  }

  // 4. Vercel: auto-discover team slug/id when omitted.
  const vercelAdapter = adapters.deploy('vercel') as
    | (VercelDeployAdapter & {
        discoverTeam?: VercelDeployAdapter['discoverTeam'];
      })
    | null;
  if (vercelAdapter?.discoverTeam && policy.vercelEnabled) {
    const vercelVessel = next.vessels.find((v) => v.kind === 'vercel-team');
    if (
      vercelVessel &&
      !(vercelVessel.location && 'team' in vercelVessel.location)
    ) {
      const team = await vercelAdapter.discoverTeam().catch(() => null);
      if (team) {
        const location: VesselLocation = { kind: 'vercel-team', team };
        await db
          .update(vessels)
          .set({ location })
          .where(eq(vessels.name, vercelVessel.name));
        next = {
          ...next,
          vessels: next.vessels.map((v) =>
            v.name === vercelVessel.name && v.kind === 'vercel-team'
              ? { ...v, location: { team } }
              : v,
          ),
        };
      }
    }
  }

  return next;
}

export function secretStoreAdapterOf(
  manifest: InstallationManifest,
): StoreAdapter {
  return manifest.secretStore.adapter;
}
