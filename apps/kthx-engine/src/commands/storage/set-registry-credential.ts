import { z } from 'zod';
import { registryHostOf } from '../../domain/artifact-name.ts';
import { probeRegistry, type RegistryProbe } from '../../storage/registry.ts';
import { type Command, failed, ok } from '../types.ts';

export const setRegistryCredentialInput = z
  .object({
    registry: z.string().trim().min(1).max(255),
    username: z.string().trim().min(1).max(255),
    secret: z.string().min(1).max(4096),
  })
  .strict();

export type SetRegistryCredentialInput = z.infer<
  typeof setRegistryCredentialInput
>;

export interface SetRegistryCredentialResult {
  readonly host: string;
  readonly username: string;
  readonly probe: RegistryProbe;
}

export const setRegistryCredential: Command<
  SetRegistryCredentialInput,
  SetRegistryCredentialResult
> = async (input, context) => {
  const send = context.adapters.registryTransport?.() ?? null;
  if (send === null) {
    return failed(
      'NOT_DEPLOYABLE',
      'this installation has no transport to reach a registry with',
    );
  }

  const store = context.adapters.registryCredentials?.() ?? null;
  if (store === null) {
    return failed(
      'NOT_DEPLOYABLE',
      'this installation has no credential keyring, so a registry token has nowhere durable to be kept. Set KTHX_ENGINE_CREDENTIAL_KEYRING in the installation Secret.',
    );
  }

  const host = registryHostOf(input.registry);
  const namespace = input.registry.includes('/')
    ? input.registry
    : `${host}/${PROBE_SEGMENT}`;

  const probe = await probeRegistry(namespace, send, {
    username: input.username,
    secret: input.secret,
  });

  if (!probe.answers) {
    return failed(
      'NOT_DEPLOYABLE',
      `kthx cannot reach ${host}: ${probe.detail}`,
    );
  }
  if (probe.authenticated === false) {
    return failed('NOT_DEPLOYABLE', probe.detail);
  }

  await store.put({
    host,
    username: input.username,
    secret: input.secret,
  });

  return ok({ host, username: input.username, probe });
};

const PROBE_SEGMENT = 'spindrift-probe';
