import { z } from 'zod';
import {
  type AuthoredManifest,
  toAuthoredManifest,
} from '../../config/manifest.schema.ts';
import { isUnconfiguredInstallation } from '../../config/manifest.ts';
import { type Command, ok } from '../types.ts';

export const getInstallationManifestInput = z.object({}).strict();

export type GetInstallationManifestInput = z.infer<
  typeof getInstallationManifestInput
>;

export interface GetInstallationManifestResult {
  readonly manifest: AuthoredManifest;
  readonly configured: boolean;
  readonly version: string | null;
}

export const getInstallationManifest: Command<
  GetInstallationManifestInput,
  GetInstallationManifestResult
> = async (_input, context) => {
  const manifest = toAuthoredManifest(context.manifest);
  return ok({
    manifest,
    configured: !isUnconfiguredInstallation(manifest),
    version: context.manifest.controlPlane.version,
  });
};
