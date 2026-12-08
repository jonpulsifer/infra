import type { Principal } from '../commands/types.ts';

export function isAdminPrincipal(principal: Principal): boolean {
  return principal.role !== 'member';
}
