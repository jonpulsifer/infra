import { z } from 'zod';
import type { AuthoredManifest } from '../../config/manifest.schema.ts';
import { ManifestError, validateManifest } from '../../config/manifest.ts';
import {
  readStoredManifest,
  writeStoredManifest,
} from '../../config/manifest-store.ts';
import { probeRegistry, type RegistryProbe } from '../../storage/registry.ts';
import { type Command, failed, ok } from '../types.ts';

export const useArtifactRegistryInput = z
  .object({
    namespace: z.string().trim().min(1).max(255),
    makeFirst: z.boolean().default(false),
  })
  .strict();

export type UseArtifactRegistryInput = z.infer<typeof useArtifactRegistryInput>;

export interface UseArtifactRegistryResult {
  readonly registries: readonly string[];
  readonly probe: RegistryProbe;
}

export const useArtifactRegistry: Command<
  UseArtifactRegistryInput,
  UseArtifactRegistryResult
> = async (input, context) => {
  const send = context.adapters.registryTransport?.() ?? null;
  if (send === null) {
    return failed(
      'NOT_DEPLOYABLE',
      'this installation has no transport to reach a registry with',
    );
  }

  const probe = await probeRegistry(input.namespace, send);
  if (!probe.answers) {
    return failed(
      'NOT_DEPLOYABLE',
      `kthx cannot push artifacts to ${input.namespace}: ${probe.detail}`,
    );
  }

  const stored = await readStoredManifest(context.db);
  if (stored === null) {
    return failed(
      'NOT_FOUND',
      'this installation has no stored manifest to add a registry to',
    );
  }

  const declared = stored.supplyChain.registry;
  const registry = input.makeFirst
    ? [input.namespace, ...declared.filter((one) => one !== input.namespace)]
    : declared.includes(input.namespace)
      ? declared
      : [...declared, input.namespace];

  const next: AuthoredManifest = {
    ...stored,
    supplyChain: { ...stored.supplyChain, registry },
  };

  try {
    await writeStoredManifest(
      context.db,
      validateManifest(next, 'the updated manifest'),
    );
  } catch (cause) {
    if (cause instanceof ManifestError) {
      return failed('NOT_DEPLOYABLE', cause.message);
    }
    throw cause;
  }

  return ok({ registries: next.supplyChain.registry, probe });
};
