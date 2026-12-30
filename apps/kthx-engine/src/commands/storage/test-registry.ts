import { z } from 'zod';
import { probeRegistry, type RegistryProbe } from '../../storage/registry.ts';
import { type Command, failed, ok } from '../types.ts';

export const testRegistryReachabilityInput = z
  .object({
    namespace: z.string().trim().min(1, 'a registry namespace is required'),
  })
  .strict();

export type TestRegistryReachabilityInput = z.infer<
  typeof testRegistryReachabilityInput
>;

export type TestRegistryReachabilityResult = RegistryProbe;

export const testRegistryReachability: Command<
  TestRegistryReachabilityInput,
  TestRegistryReachabilityResult
> = async (input, context) => {
  const send = context.adapters.registryTransport?.() ?? null;
  if (send === null) {
    return failed(
      'NOT_DEPLOYABLE',
      'this installation has no transport to reach a registry with',
    );
  }

  return ok(await probeRegistry(input.namespace, send, null));
};
