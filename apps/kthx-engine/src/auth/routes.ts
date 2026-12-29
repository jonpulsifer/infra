import { z } from 'zod';
import type { Principal } from '../commands/types.ts';
import {
  AUTH_ACTS,
  AUTH_PATH_PREFIX,
  type AuthAct,
  authPathFor,
} from '../web/auth-path.ts';
import {
  beginAddPasskey,
  beginCredentialChange,
  type CredentialAdminDeps,
  completeAddPasskey,
  credentialSettings,
  linkGatewayIdentity,
  removePasskey,
  unlinkGatewayIdentity,
} from './credential-admin.ts';
import {
  beginEnrolment,
  completeEnrolment,
  type EnrolmentDeps,
} from './enrol.ts';
import {
  authenticateRequest,
  type GatewayDeps,
  readSessionState,
} from './gateway.ts';
import {
  beginInviteEnrolment,
  completeInviteEnrolment,
  createMemberInvite,
  listHouseholdUsers,
  listMemberInvites,
  revokeMemberInvite,
  setUserDisabled,
} from './invites.ts';
import {
  beginSignIn,
  completeSignIn,
  endSession,
  type OpenedSession,
  sessionCookie,
} from './session.ts';
import { type AuthFailureCode, type AuthResult, authOk } from './types.ts';

export type { AuthAct };
export { AUTH_ACTS, AUTH_PATH_PREFIX, authPathFor };

const STATUS = {
  ALREADY_CLAIMED: 409,
  INVITE_INVALID: 401,
  INVITE_EXPIRED: 410,
  INVITE_USED: 409,
  ACCOUNT_DISABLED: 403,
  CHALLENGE_UNKNOWN: 400,
  CEREMONY_REFUSED: 401,
  CREDENTIAL_UNKNOWN: 401,
  NOT_ENROLLED: 409,
  GATEWAY_ASSERTION_MISSING: 401,
  LAST_PASSKEY: 409,
  CREDENTIAL_ALREADY_ENROLLED: 409,
  UNAUTHENTICATED: 401,
  GATEWAY_IDENTITY_UNLINKED: 403,
  MALFORMED_REQUEST: 400,
  METHOD_NOT_ALLOWED: 405,
  INVALID_INPUT: 422,
} as const satisfies Record<AuthFailureCode | TransportCode, number>;

type TransportCode =
  | 'MALFORMED_REQUEST'
  | 'METHOD_NOT_ALLOWED'
  | 'INVALID_INPUT'
  | 'UNAUTHENTICATED'
  | 'GATEWAY_IDENTITY_UNLINKED';

function refuse(
  code: AuthFailureCode | TransportCode,
  message: string,
): Response {
  return Response.json(
    { ok: false, failure: { code, message } },
    { status: STATUS[code] },
  );
}

function answer<Value>(
  result: AuthResult<Value>,
  cookieFrom?: (value: Value) => OpenedSession,
): Response {
  if (!result.ok) {
    return Response.json(result, { status: STATUS[result.failure.code] });
  }

  if (cookieFrom === undefined) {
    return Response.json(result, { status: 200 });
  }

  const session = cookieFrom(result.value);
  return Response.json(
    { ok: true, value: { principal: session.principal } },
    {
      status: 200,
      headers: {
        'set-cookie': sessionCookie(session.token),
      },
    },
  );
}

const enrolBeginInput = z.object({}).strict();

const enrolCompleteInput = z
  .object({
    credentialId: z.string().min(1),
    publicKey: z.string().min(1),
    algorithm: z.number().int(),
    authenticatorData: z.string().min(1),
    clientDataJSON: z.string().min(1),
  })
  .strict();

const inviteBeginInput = z.object({ token: z.string().min(1) }).strict();

const inviteCompleteInput = z
  .object({
    token: z.string().min(1),
    credentialId: z.string().min(1),
    publicKey: z.string().min(1),
    algorithm: z.number().int(),
    authenticatorData: z.string().min(1),
    clientDataJSON: z.string().min(1),
  })
  .strict();

const createInviteInput = z
  .object({
    personId: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9][a-z0-9-]*$/i),
    login: z.string().trim().email(),
    displayName: z.string().trim().min(1).max(80),
    role: z.enum(['admin', 'member']).default('member'),
  })
  .strict();

const revokeInviteInput = z.object({ id: z.string().uuid() }).strict();

const disableUserInput = z
  .object({
    userId: z.string().uuid(),
    disabled: z.boolean(),
  })
  .strict();

const signInCompleteInput = z
  .object({
    credentialId: z.string().min(1),
    authenticatorData: z.string().min(1),
    clientDataJSON: z.string().min(1),
    signature: z.string().min(1),
  })
  .strict();

const assertionInput = signInCompleteInput;

const addPasskeyInput = z
  .object({
    credentialId: z.string().min(1),
    publicKey: z.string().min(1),
    algorithm: z.number().int(),
    authenticatorData: z.string().min(1),
    clientDataJSON: z.string().min(1),
  })
  .strict();

const removePasskeyInput = z
  .object({
    credentialId: z.string().min(1),
    assertion: assertionInput,
  })
  .strict();

export function authRoutes(
  deps: EnrolmentDeps & CredentialAdminDeps,
): Record<string, (request: Request) => Promise<Response>> {
  const handlers: Record<AuthAct, (request: Request) => Promise<Response>> = {
    'enrol/begin': (request) =>
      post(request, enrolBeginInput, () => beginEnrolment(deps)),

    'enrol/complete': (request) =>
      post(request, enrolCompleteInput, async (input) =>
        answered(await completeEnrolment(deps, input)),
      ),

    'invite/begin': (request) =>
      post(request, inviteBeginInput, (input) =>
        beginInviteEnrolment(deps, input),
      ),

    'invite/complete': (request) =>
      post(request, inviteCompleteInput, async (input) =>
        answered(await completeInviteEnrolment(deps, input)),
      ),

    invites: async (request) => {
      if (request.method === 'GET') {
        return withAdmin(request, deps, async () =>
          Response.json(
            { ok: true, value: await listMemberInvites(deps) },
            { status: 200 },
          ),
        );
      }
      if (request.method === 'POST') {
        return withAdmin(request, deps, (principal) =>
          post(request, createInviteInput, async (input) =>
            authOk(await createMemberInvite(deps, principal, input)),
          ),
        );
      }
      return refuse('METHOD_NOT_ALLOWED', 'invites accepts GET or POST');
    },

    'invites/revoke': (request) =>
      withAdmin(request, deps, () =>
        post(request, revokeInviteInput, async (input) =>
          authOk({ revoked: await revokeMemberInvite(deps, input.id) }),
        ),
      ),

    users: async (request) => {
      if (request.method !== 'GET') {
        return refuse('METHOD_NOT_ALLOWED', 'reading users is a GET');
      }
      return withAdmin(request, deps, async () =>
        Response.json(
          { ok: true, value: await listHouseholdUsers(deps) },
          { status: 200 },
        ),
      );
    },

    'users/disable': (request) =>
      withAdmin(request, deps, () =>
        post(request, disableUserInput, (input) =>
          setUserDisabled(deps, input.userId, input.disabled),
        ),
      ),

    'signin/begin': (request) =>
      post(request, z.object({}).strict(), () => beginSignIn(deps)),

    'signin/complete': (request) =>
      post(request, signInCompleteInput, async (input) =>
        answered(await completeSignIn(deps, input)),
      ),

    signout: async (request) => {
      if (request.method !== 'POST') {
        return refuse('METHOD_NOT_ALLOWED', 'signing out is a POST');
      }
      const headers = new Headers();
      for (const cookie of await endSession(request, deps)) {
        headers.append('set-cookie', cookie);
      }
      return Response.json({ ok: true, value: null }, { status: 200, headers });
    },

    session: async (request) => {
      if (request.method !== 'GET') {
        return refuse('METHOD_NOT_ALLOWED', 'reading the session is a GET');
      }
      const state = await readSessionState(request, deps);
      return Response.json(
        {
          ok: true,
          value: state,
        },
        { status: 200 },
      );
    },

    credentials: async (request) => {
      if (request.method !== 'GET') {
        return refuse('METHOD_NOT_ALLOWED', 'reading credentials is a GET');
      }
      return withHuman(request, deps, async (principal) =>
        Response.json(
          { ok: true, value: await credentialSettings(deps, principal) },
          { status: 200 },
        ),
      );
    },

    'credentials/verify/begin': (request) =>
      humanPost(request, deps, z.object({}).strict(), (_input, principal) =>
        beginCredentialChange(deps, principal).then(authOk),
      ),

    'passkeys/add/begin': (request) =>
      humanPost(request, deps, assertionInput, (input, principal) =>
        beginAddPasskey(deps, principal, input),
      ),

    'passkeys/add/complete': (request) =>
      humanPost(request, deps, addPasskeyInput, (input, principal) =>
        completeAddPasskey(deps, principal, input),
      ),

    'passkeys/remove': (request) =>
      humanPost(request, deps, removePasskeyInput, (input, principal) =>
        removePasskey(deps, principal, input),
      ),

    'gateway/link': (request) =>
      ownerPost(request, deps, assertionInput, (input, principal) =>
        linkGatewayIdentity(deps, principal, request, input),
      ),

    'gateway/unlink': (request) =>
      ownerPost(request, deps, assertionInput, (input, principal) =>
        unlinkGatewayIdentity(deps, principal, input),
      ),
  };

  return Object.fromEntries(
    AUTH_ACTS.map((act) => [authPathFor(act), handlers[act]]),
  );
}

async function withHuman(
  request: Request,
  deps: GatewayDeps,
  run: (principal: Principal) => Promise<Response>,
): Promise<Response> {
  const authentication = await authenticateRequest(request, deps);
  if (authentication.kind === 'anonymous') {
    return refuse(
      'UNAUTHENTICATED',
      'credential settings require a signed-in account',
    );
  }
  if (authentication.kind === 'forbidden') {
    return refuse('GATEWAY_IDENTITY_UNLINKED', authentication.message);
  }
  if (authentication.principal.kind === 'agent') {
    return refuse(
      'GATEWAY_IDENTITY_UNLINKED',
      'agent tokens cannot manage passkeys',
    );
  }
  return run(authentication.principal);
}

async function withAdmin(
  request: Request,
  deps: GatewayDeps,
  run: (principal: Principal) => Promise<Response>,
): Promise<Response> {
  return withHuman(request, deps, (principal) => {
    if (principal.installationOwner !== true && principal.role !== 'admin') {
      return Promise.resolve(
        refuse(
          'GATEWAY_IDENTITY_UNLINKED',
          'household access management requires an admin',
        ),
      );
    }
    return run(principal);
  });
}

async function withOwner(
  request: Request,
  deps: GatewayDeps,
  run: (principal: Principal) => Promise<Response>,
): Promise<Response> {
  return withHuman(request, deps, (principal) => {
    if (
      (deps.owner && principal.id !== deps.owner.id) ||
      principal.installationOwner === false ||
      (principal.role !== undefined && principal.role !== 'admin')
    ) {
      return Promise.resolve(
        refuse(
          'GATEWAY_IDENTITY_UNLINKED',
          'credential settings require the installation owner',
        ),
      );
    }
    return run(principal);
  });
}

async function humanPost<Schema extends z.ZodType>(
  request: Request,
  deps: GatewayDeps,
  schema: Schema,
  run: (
    input: z.infer<Schema>,
    principal: Principal,
  ) => Promise<AuthResult<unknown>>,
): Promise<Response> {
  return withHuman(request, deps, (principal) =>
    post(request, schema, (input) => run(input, principal)),
  );
}

async function ownerPost<Schema extends z.ZodType>(
  request: Request,
  deps: GatewayDeps,
  schema: Schema,
  run: (
    input: z.infer<Schema>,
    principal: Principal,
  ) => Promise<AuthResult<unknown>>,
): Promise<Response> {
  return withOwner(request, deps, (principal) =>
    post(request, schema, (input) => run(input, principal)),
  );
}

function answered(result: AuthResult<OpenedSession>): Response {
  return answer(result, (session) => session);
}

async function post<Schema extends z.ZodType>(
  request: Request,
  schema: Schema,
  run: (input: z.infer<Schema>) => Promise<AuthResult<unknown> | Response>,
): Promise<Response> {
  if (request.method !== 'POST') {
    return refuse('METHOD_NOT_ALLOWED', 'this is dispatched with POST');
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return refuse('MALFORMED_REQUEST', 'the request body is not JSON');
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return refuse('INVALID_INPUT', 'that is not a well-formed request');
  }

  const result = await run(parsed.data);
  return result instanceof Response ? result : answer(result);
}
