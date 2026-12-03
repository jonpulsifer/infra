import { z } from 'zod';
import {
  type RegistryFlavour,
  registryFlavour,
  registryHostOf,
} from '../../domain/artifact-name.ts';
import { type Command, ok } from '../types.ts';

export const listArtifactRegistriesInput = z.object({}).strict();

export type ListArtifactRegistriesInput = z.infer<
  typeof listArtifactRegistriesInput
>;

export interface ArtifactRegistryView {
  readonly namespace: string;
  readonly host: string;
  readonly flavour: RegistryFlavour;
  readonly first: boolean;
  readonly credentialUsername: string | null;
  readonly credentialUpdatedAt: string | null;
}

export interface ListArtifactRegistriesResult {
  readonly registries: readonly ArtifactRegistryView[];
  readonly canHoldCredentials: boolean;
}

export const listArtifactRegistries: Command<
  ListArtifactRegistriesInput,
  ListArtifactRegistriesResult
> = async (_input, context) => {
  const store = context.adapters.registryCredentials?.() ?? null;
  const held = new Map(
    (await store?.list())?.map((one) => [one.host, one]) ?? [],
  );

  return ok({
    canHoldCredentials: store !== null,
    registries: context.manifest.supplyChain.registry.map(
      (namespace, index) => {
        const host = registryHostOf(namespace);
        const credential = held.get(host);
        return {
          namespace,
          host,
          flavour: registryFlavour(host),
          first: index === 0,
          credentialUsername: credential?.username ?? null,
          credentialUpdatedAt: credential?.updatedAt.toISOString() ?? null,
        };
      },
    ),
  });
};
