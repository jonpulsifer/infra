import { z } from 'zod';
import {
  type AuthoredManifest,
  installationManifestSchema,
} from '../../config/manifest.schema.ts';
import {
  ManifestError,
  parseManifest,
  trustedGatewayRefusal,
  validateManifest,
} from '../../config/manifest.ts';
import { writeStoredManifest } from '../../config/manifest-store.ts';
import { targetLabel } from '../../domain/target.ts';
import { type Command, failed, ok } from '../types.ts';

export const configureInstallationInput = z
  .object({
    manifest: z.unknown(),
  })
  .strict();

export type ConfigureInstallationInput = z.infer<
  typeof configureInstallationInput
>;

export interface ConfigureInstallationResult {
  readonly installation: string;
  readonly targets: readonly string[];
}

export const configureInstallation: Command<
  ConfigureInstallationInput,
  ConfigureInstallationResult
> = async (input, context) => {
  if (context.principal.kind !== 'human') {
    return failed(
      'FORBIDDEN',
      'an agent token cannot change the installation — sign in and save it from Settings',
    );
  }

  let manifest: AuthoredManifest;
  try {
    manifest =
      typeof input.manifest === 'string'
        ? parseManifest(input.manifest, 'the restored document')
        : validateManifest(input.manifest, 'the submitted manifest');
  } catch (cause) {
    if (cause instanceof ManifestError) {
      return failed('INVALID_INPUT', cause.message);
    }
    throw cause;
  }

  const boundary = trustedGatewayRefusal({
    auth: manifest.auth,
    boundary: context.manifest.boundary,
  });
  if (boundary !== null) {
    return failed('NOT_DEPLOYABLE', boundary);
  }

  await writeStoredManifest(context.db, manifest);

  return ok({
    installation: manifest.installation.name,
    targets: manifest.targets.map(targetLabel),
  });
};

export { installationManifestSchema };
