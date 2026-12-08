import type { RequestAuthentication } from '../auth/types.ts';
import {
  type CommandName,
  commandNames,
  dispatch,
  isCommandAllowedForPrincipal,
} from '../commands/registry.ts';
import type { CommandContext, Principal } from '../commands/types.ts';
import {
  COMMAND_PATH_PREFIX,
  pathFor,
  type TransportFailureCode,
} from './command-path.ts';

export type { TransportFailureCode };
export { COMMAND_PATH_PREFIX, pathFor };

export interface DispatchDeps {
  authenticate(request: Request): Promise<RequestAuthentication>;
  context(principal: Principal): CommandContext | Promise<CommandContext>;
}

const STATUS = {
  UNKNOWN_COMMAND: 404,
  INVALID_INPUT: 422,
  NOT_FOUND: 404,
  NOT_DEPLOYABLE: 409,
  NOT_BUILDABLE: 409,
  NOT_RUNNABLE: 409,
  NOT_RESTARTABLE: 409,
  NOT_REMOVABLE: 409,
  STALE_EDIT: 409,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  METHOD_NOT_ALLOWED: 405,
  MALFORMED_REQUEST: 400,
  INTERNAL: 500,
} as const satisfies Record<TransportFailureCode, number>;

function refuse(code: TransportFailureCode, message: string): Response {
  return Response.json(
    { ok: false, failure: { code, message } },
    {
      status: STATUS[code],
    },
  );
}

export function commandRoutes(
  deps: DispatchDeps,
): Record<string, (request: Request) => Promise<Response>> {
  return Object.fromEntries(
    commandNames.map((name) => [
      pathFor(name),
      async (request: Request) => handle(name, request, deps),
    ]),
  );
}

async function handle(
  name: CommandName,
  request: Request,
  deps: DispatchDeps,
): Promise<Response> {
  if (request.method !== 'POST') {
    return refuse('METHOD_NOT_ALLOWED', 'a command is dispatched with POST');
  }

  const authentication = await deps.authenticate(request);
  if (authentication.kind === 'anonymous') {
    return refuse(
      'UNAUTHENTICATED',
      'this surface is reachable only with a session',
    );
  }
  if (authentication.kind === 'forbidden') {
    return refuse('FORBIDDEN', authentication.message);
  }
  const { principal } = authentication;
  if (!isCommandAllowedForPrincipal(name, principal)) {
    return refuse('FORBIDDEN', 'this action requires an admin role');
  }

  let input: unknown;
  try {
    input = await request.json();
  } catch {
    return refuse('MALFORMED_REQUEST', 'the request body is not JSON');
  }

  try {
    const result = await dispatch(name, input, await deps.context(principal));
    return result.ok
      ? Response.json(result, { status: 200 })
      : Response.json(result, { status: STATUS[result.failure.code] });
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    return refuse('INTERNAL', message);
  }
}
