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
}

export interface ListArtifactRegistriesResult {
  readonly registries: readonly ArtifactRegistryView[];
}

export const listArtifactRegistries: Command<
  ListArtifactRegistriesInput,
  ListArtifactRegistriesResult
> = async (_input, context) => {
  return ok({
    registries: context.manifest.supplyChain.registry.map(
      (namespace, index) => {
        const host = registryHostOf(namespace);
        return {
          namespace,
          host,
          flavour: registryFlavour(host),
          first: index === 0,
        };
      },
    ),
  });
};
