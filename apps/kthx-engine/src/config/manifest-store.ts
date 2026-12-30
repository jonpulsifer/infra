import { loadDeploymentFederation } from '@repo/archive/federation-credential';
import { and, eq, notInArray, sql } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { installation, targets, vessels } from '../db/schema.ts';
import { unreachablePrerequisites } from '../domain/capabilities.ts';
import type { TargetConnection } from '../domain/target.ts';
import type { VesselKind, VesselLocation } from '../domain/vessel.ts';
import { readEnv } from './env.ts';
import type {
  AuthoredManifest,
  InstallationManifest,
  TargetSeed,
} from './manifest.schema.ts';
import {
  buildPolicyFromConfig,
  compileInstallationConfig,
  INSTALLATION_PATH_VAR,
  type InstallationPolicy,
  ManifestError,
  parseInstallationConfig,
  resolveManifest,
  validateManifest,
} from './manifest.ts';

type Env = Record<string, string | undefined>;

export interface LoadedInstallation {
  readonly manifest: InstallationManifest;
  readonly policy: InstallationPolicy | null;
  readonly source: 'file' | 'database';
}

export async function loadInstallation(
  db: Database,
  env: Env = Bun.env,
): Promise<LoadedInstallation> {
  const path = readEnv(env, INSTALLATION_PATH_VAR)?.trim();
  if (path) {
    const file = Bun.file(path);
    if (!(await file.exists())) {
      throw new ManifestError(
        `${INSTALLATION_PATH_VAR} points to missing file: ${path}`,
      );
    }
    const config = parseInstallationConfig(await file.text(), path);
    const federation = await loadDeploymentFederation(env);
    const authored = compileInstallationConfig(config, { env, federation });
    const manifest = await resolveManifest(authored, env);
    await reconcileInstallationTargets(db, authored);
    return {
      manifest,
      policy: buildPolicyFromConfig(config, federation),
      source: 'file',
    };
  }

  const stored = await readLegacyStoredManifest(db);
  if (stored === null) {
    throw new ManifestError(
      `${INSTALLATION_PATH_VAR} is not set and no legacy installation row exists in Postgres`,
    );
  }
  console.warn(
    `${INSTALLATION_PATH_VAR} is not set — falling back read-only to legacy installation table row`,
  );
  const manifest = await resolveManifest(stored, env);
  return { manifest, policy: null, source: 'database' };
}

export async function loadStoredManifest(
  db: Database,
  env: Env = Bun.env,
): Promise<InstallationManifest> {
  return (await loadInstallation(db, env)).manifest;
}

export async function currentInstallation(
  db: Database,
  env: Env = Bun.env,
): Promise<LoadedInstallation | null> {
  const path = readEnv(env, INSTALLATION_PATH_VAR)?.trim();
  if (path) {
    const file = Bun.file(path);
    if (!(await file.exists())) return null;
    const config = parseInstallationConfig(await file.text(), path);
    const federation = await loadDeploymentFederation(env);
    const authored = compileInstallationConfig(config, { env, federation });
    return {
      manifest: await resolveManifest(authored, env),
      policy: buildPolicyFromConfig(config, federation),
      source: 'file',
    };
  }
  const stored = await readLegacyStoredManifest(db);
  return stored === null
    ? null
    : {
        manifest: await resolveManifest(stored, env),
        policy: null,
        source: 'database',
      };
}

export async function currentStoredManifest(
  db: Database,
  env: Env = Bun.env,
): Promise<InstallationManifest | null> {
  return (await currentInstallation(db, env))?.manifest ?? null;
}

export async function readLegacyStoredManifest(
  db: Database,
): Promise<AuthoredManifest | null> {
  const [stored] = await db
    .select({ manifest: installation.manifest })
    .from(installation)
    .limit(1);
  return stored
    ? validateManifest(stored.manifest, 'legacy database installation manifest')
    : null;
}

export async function reconcileInstallationTargets(
  db: Database,
  manifest: AuthoredManifest,
): Promise<void> {
  await db.transaction(async (tx) => {
    const reconciledVessels = await reconcileManifestVessels(tx, manifest);
    const declaredIds: string[] = [];

    for (const [rank, target] of manifest.targets.entries()) {
      const { adapter } = target;
      const vessel = reconciledVessels.get(target.vessel)!;
      const declaredConnection = connectionFromSeed(target);
      const existing = await tx.query.targets.findFirst({
        where: (row, { and: a, eq: e }) =>
          a(e(row.vesselId, vessel.id), e(row.adapter, adapter)),
      });

      const awaitingInspection = unreachablePrerequisites(
        'Declared Target connection is awaiting inspection',
        adapter,
      );
      const isK8s = adapter === 'kubernetes';
      const connectionAsserted =
        declaredConnection !== null &&
        (isK8s
          ? existing?.connection == null
          : !Bun.deepEquals(existing?.connection, declaredConnection, true));
      const reassess = vessel.moved || connectionAsserted;

      const [row] = await tx
        .insert(targets)
        .values({
          adapter,
          vesselId: vessel.id,
          rank,
          status:
            declaredConnection === null
              ? ('disconnected' as const)
              : ('connected' as const),
          connection: declaredConnection,
          ...assertedBySeed(target),
          health: 'unhealthy' as const,
          prerequisites:
            declaredConnection === null
              ? unreachablePrerequisites(
                  'Target connection has not been configured',
                  adapter,
                )
              : awaitingInspection,
        })
        .onConflictDoUpdate({
          target: [targets.vesselId, targets.adapter],
          set: {
            rank,
            status: 'connected' as const,
            ...assertedBySeed(target),
            ...(connectionAsserted ? { connection: declaredConnection } : {}),
            ...(reassess
              ? {
                  health: 'unhealthy' as const,
                  prerequisites: awaitingInspection,
                  discovery: null,
                  inspectedAt: null,
                  updatedAt: sql`now()`,
                }
              : {}),
          },
        })
        .returning({ id: targets.id });
      declaredIds.push(row!.id);
    }

    if (declaredIds.length > 0) {
      await tx
        .update(targets)
        .set({ status: 'disconnected', updatedAt: sql`now()` })
        .where(
          and(
            eq(targets.status, 'connected'),
            notInArray(targets.id, declaredIds),
          ),
        );
    }
  });
}

function assertedBySeed(target: TargetSeed): {
  reaches?: ('none' | 'private' | 'public')[];
  authReaches?: ('none' | 'private' | 'public')[];
} {
  if (target.adapter !== 'kubernetes') return {};
  return {
    ...(target.reaches === undefined ? {} : { reaches: [...target.reaches] }),
    ...(target.authReaches === undefined
      ? {}
      : { authReaches: [...target.authReaches] }),
  };
}

function connectionFromSeed(target: TargetSeed): TargetConnection | null {
  if (target.connection === undefined) return null;
  return { adapter: target.adapter, ...target.connection } as TargetConnection;
}

function vesselRowsOf(manifest: AuthoredManifest): Map<
  string,
  {
    kind: VesselKind;
    location: VesselLocation | null;
    servedHosts: string[] | null;
    reachableRegistries: string[] | null;
  }
> {
  return new Map(
    manifest.vessels.map((vessel) => [
      vessel.name,
      {
        kind: vessel.kind,
        location:
          vessel.location === undefined
            ? null
            : ({ kind: vessel.kind, ...vessel.location } as VesselLocation),
        servedHosts:
          vessel.servedHosts === undefined ? null : [...vessel.servedHosts],
        reachableRegistries:
          vessel.reachableRegistries === undefined
            ? null
            : [...vessel.reachableRegistries],
      },
    ]),
  );
}

interface ReconciledVessel {
  readonly id: string;
  readonly moved: boolean;
}

async function reconcileManifestVessels(
  db: Pick<Database, 'insert' | 'query'>,
  manifest: AuthoredManifest,
): Promise<Map<string, ReconciledVessel>> {
  const reconciled = new Map<string, ReconciledVessel>();
  for (const [name, vessel] of vesselRowsOf(manifest)) {
    const existing = await db.query.vessels.findFirst({
      where: (row, { eq: e }) => e(row.name, name),
    });
    const moved =
      vessel.location !== null &&
      existing?.location != null &&
      !Bun.deepEquals(existing.location, vessel.location, true);
    const [row] = await db
      .insert(vessels)
      .values({ name, ...vessel })
      .onConflictDoUpdate({
        target: vessels.name,
        set: {
          kind: vessel.kind,
          ...(vessel.location === null ? {} : { location: vessel.location }),
          ...(vessel.servedHosts === null
            ? {}
            : { servedHosts: vessel.servedHosts }),
          ...(vessel.reachableRegistries === null
            ? {}
            : { reachableRegistries: vessel.reachableRegistries }),
        },
      })
      .returning({ id: vessels.id });
    reconciled.set(name, { id: row!.id, moved });
  }
  return reconciled;
}
