import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { DatastoreEngine } from '../../adapters/datastore/contract.ts';
import { datastores } from '../../db/schema.ts';
import { capabilitiesOfRow } from '../../domain/capabilities.ts';
import {
  datastoreVesselLabel,
  deployTargetOf,
  hasTargetConnection,
  hasVesselLocation,
} from '../../domain/target.ts';
import { type Command, failed, ok } from '../types.ts';
import { datastoreSurfaceTargetOf } from './vessel-surface.ts';

export const createDatastoreInput = z
  .object({
    name: z.string().min(1),
    engine: z.enum(['postgres', 'valkey']),
    vesselId: z.uuid(),
    storageGiB: z.number().int().min(1).default(10),
  })
  .strict();

export type CreateDatastoreInput = z.infer<typeof createDatastoreInput>;

export interface CreateDatastoreResult {
  readonly id: string;
  readonly name: string;
  readonly engine: DatastoreEngine;
  readonly vesselId: string;
  readonly ref: string;
}

export const createDatastore: Command<
  CreateDatastoreInput,
  CreateDatastoreResult
> = async (input, context) => {
  const vessel = await context.db.query.vessels.findFirst({
    where: (vessels, { eq }) => eq(vessels.id, input.vesselId),
  });
  if (vessel === undefined) {
    return failed('NOT_FOUND', `there is no Vessel with id ${input.vesselId}`);
  }

  const target = await datastoreSurfaceTargetOf(context.db, vessel);
  if (target === undefined) {
    return failed(
      'NOT_DEPLOYABLE',
      `${vessel.name} has no surface kthx can host a Datastore on`,
    );
  }

  if (!hasTargetConnection(target) || !hasVesselLocation(vessel)) {
    return failed(
      'NOT_DEPLOYABLE',
      `${datastoreVesselLabel(vessel)} is not connected, so nothing can be provisioned there`,
    );
  }

  const capabilities = capabilitiesOfRow(target, {
    artifactTypes:
      context.adapters.deploy(target.adapter)?.artifactTypes ?? null,
    manifest: context.manifest,
  });
  const served =
    input.engine === 'postgres' ? capabilities.postgres : capabilities.valkey;
  if (!served) {
    return failed(
      'NOT_DEPLOYABLE',
      `${datastoreVesselLabel(vessel)} does not serve ${input.engine}`,
    );
  }

  const adapter = context.adapters.datastore?.(target.adapter) ?? null;
  if (adapter === null) {
    return failed(
      'NOT_DEPLOYABLE',
      `this installation has no ${target.adapter} datastore adapter`,
    );
  }

  const now = context.clock.now();
  const id = randomUUID();
  const serverName = `${input.name}-${id.slice(0, 8)}`;
  try {
    await context.db.insert(datastores).values({
      id,
      serverName,
      name: input.name,
      engine: input.engine,
      provenance: 'managed',
      requestedStorageGiB: input.storageGiB,
      vesselId: vessel.id,
      phase: 'PENDING',
      ref: null,
      createdAt: now,
      updatedAt: now,
    });
  } catch {
    return failed(
      'NOT_DEPLOYABLE',
      `${datastoreVesselLabel(vessel)} already has a Datastore called '${input.name}'`,
    );
  }
  let ref: string;
  try {
    ref = await adapter.provision(deployTargetOf(target, vessel), {
      name: input.name,
      engine: input.engine,
      storageGiB: input.storageGiB,
      serverName,
    });
  } catch (cause) {
    await context.db.delete(datastores).where(eq(datastores.id, id));
    return failed(
      'NOT_DEPLOYABLE',
      cause instanceof Error ? cause.message : String(cause),
    );
  }

  await context.db
    .update(datastores)
    .set({ ref, updatedAt: now })
    .where(eq(datastores.id, id));

  return ok({
    id,
    name: input.name,
    engine: input.engine,
    vesselId: vessel.id,
    ref,
  });
};
