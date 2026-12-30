import type { Principal } from '../commands/types.ts';
import { isClaimed, resolveSession } from './session.ts';
import type { AuthDeps, RequestAuthentication } from './types.ts';

export type GatewayDeps = AuthDeps;

export async function authenticateRequest(
  request: Request,
  deps: GatewayDeps,
): Promise<RequestAuthentication> {
  const session = await resolveSession(request, deps);
  if (session !== null) {
    return { kind: 'authenticated', principal: session };
  }
  return { kind: 'anonymous' };
}

export type SessionState = {
  readonly principal: Principal | null;
  readonly claimed: boolean;
  readonly gatewayUnlinked: boolean;
};

export async function readSessionState(
  request: Request,
  deps: GatewayDeps,
): Promise<SessionState> {
  const authentication = await authenticateRequest(request, deps);
  const principal =
    authentication.kind === 'authenticated' ? authentication.principal : null;
  return {
    principal,
    claimed: await isClaimed(deps),
    gatewayUnlinked: false,
  };
}
