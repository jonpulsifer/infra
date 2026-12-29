import type { Clock, Principal } from '../commands/types.ts';
import type { Database } from '../db/client.ts';
import type { InstallationOwner } from './owner.ts';
import type { WebAuthnRejection } from './webauthn.ts';

export interface RelyingParty {
  readonly id: string;
  readonly name: string;
  readonly origin: string;
}

export interface AuthDeps {
  readonly db: Database;
  readonly clock: Clock;
  readonly relyingParty: RelyingParty;
  readonly owner?: InstallationOwner;
}

export type AuthFailureCode =
  | 'TOKEN_INVALID'
  | 'TOKEN_SPENT'
  | 'CHALLENGE_UNKNOWN'
  | 'CEREMONY_REFUSED'
  | 'CREDENTIAL_UNKNOWN'
  | 'NOT_ENROLLED'
  | 'GATEWAY_ASSERTION_MISSING'
  | 'LAST_PASSKEY'
  | 'CREDENTIAL_ALREADY_ENROLLED'
  | 'ACCOUNT_DISABLED'
  | 'INVITE_INVALID'
  | 'INVITE_EXPIRED'
  | 'INVITE_USED';

export type RequestAuthentication =
  | { readonly kind: 'authenticated'; readonly principal: Principal }
  | { readonly kind: 'anonymous' }
  | { readonly kind: 'forbidden'; readonly message: string };

export interface AuthFailure {
  readonly code: AuthFailureCode;
  readonly message: string;
  readonly rejection?: WebAuthnRejection;
}

export type AuthResult<Value> =
  | { readonly ok: true; readonly value: Value }
  | { readonly ok: false; readonly failure: AuthFailure };

export function authOk<Value>(value: Value): AuthResult<Value> {
  return { ok: true, value };
}

export function authFailed<Value>(
  code: AuthFailureCode,
  message: string,
  rejection?: WebAuthnRejection,
): AuthResult<Value> {
  return {
    ok: false,
    failure:
      rejection === undefined
        ? { code, message }
        : { code, message, rejection },
  };
}
