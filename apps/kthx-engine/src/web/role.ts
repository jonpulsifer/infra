import type { Principal } from '../commands/types.ts';

export function isAdminPrincipal(principal: Principal): boolean {
  return principal.role === undefined || principal.role === 'admin';
}

export function isSettingsOwner(principal?: Principal): boolean {
  return (
    principal === undefined ||
    (principal.kind !== 'agent' &&
      principal.installationOwner !== false &&
      isAdminPrincipal(principal))
  );
}
