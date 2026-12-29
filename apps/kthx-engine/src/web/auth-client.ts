import { base64urlDecode, base64urlEncode } from '@repo/archive/bytes';
import type {
  AddPasskeyChallenge,
  CredentialChangeChallenge,
  CredentialSettings,
  CredentialSummary,
} from '../auth/credential-admin.ts';
import type { EnrolmentChallenge } from '../auth/enrol.ts';
import type { SessionState } from '../auth/gateway.ts';
import type {
  CreatedInvite,
  CreateInviteInput,
  HouseholdUserSummary,
  MemberInviteSummary,
} from '../auth/invites.ts';
import type { AuthFailure } from '../auth/types.ts';
import type { Principal } from '../commands/types.ts';
import { AUTH_PATH_PREFIX, type AuthAct } from './auth-path.ts';
import { isCrewHost } from './crew.ts';
import { consolePath } from './impersonation.ts';

export type AuthClientResult<Value> =
  | { readonly ok: true; readonly value: Value }
  | { readonly ok: false; readonly failure: AuthFailure };

function decode(value: string): Uint8Array<ArrayBuffer> {
  const bytes = base64urlDecode(value);
  if (bytes === null) {
    throw new Error('the server returned a malformed WebAuthn challenge');
  }
  return bytes;
}

async function callAuth<Value>(
  act: AuthAct,
  init: RequestInit,
): Promise<AuthClientResult<Value>> {
  const response = await fetch(consolePath(`${AUTH_PATH_PREFIX}/${act}`), {
    credentials: 'same-origin',
    ...init,
  });

  if (act === 'session' && response.ok === false) {
    throw new Error('Session lookup failed');
  }
  const body: unknown = await response.json().catch(() => null);
  if (body === null || typeof body !== 'object' || !('ok' in body)) {
    throw new Error(`${act} answered ${response.status} with no auth result`);
  }
  return body as AuthClientResult<Value>;
}

function postAuth<Value>(
  act: AuthAct,
  input: unknown,
): Promise<AuthClientResult<Value>> {
  return callAuth(act, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
}

export async function readSession(): Promise<SessionState> {
  const result = await callAuth<SessionState>('session', {
    method: 'GET',
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  });
  if (
    result.ok !== true ||
    typeof result.value?.claimed !== 'boolean' ||
    typeof result.value.gatewayUnlinked !== 'boolean' ||
    (result.value.principal !== null &&
      typeof result.value.principal?.id !== 'string')
  ) {
    throw new Error('Invalid session response');
  }
  return result.value;
}

export class CeremonyAbandonedError extends Error {
  override readonly name = 'CeremonyAbandonedError';
}

interface RegistrationFields {
  readonly credentialId: string;
  readonly publicKey: string;
  readonly algorithm: number;
  readonly authenticatorData: string;
  readonly clientDataJSON: string;
}

interface AssertionFields {
  readonly credentialId: string;
  readonly authenticatorData: string;
  readonly clientDataJSON: string;
  readonly signature: string;
}

async function createPasskey(
  options: EnrolmentChallenge | AddPasskeyChallenge,
): Promise<RegistrationFields> {
  const created = (await navigator.credentials.create({
    publicKey: {
      challenge: decode(options.challenge),
      rp: { id: options.rpId, name: options.rpName },
      user: {
        id: crypto.getRandomValues(new Uint8Array(32)),
        name: options.userName,
        displayName: options.displayName ?? options.userName,
      },
      pubKeyCredParams: options.algorithms.map((alg) => ({
        type: 'public-key' as const,
        alg,
      })),
      authenticatorSelection: {
        residentKey: options.residentKey,
        userVerification: 'required',
      },
      attestation: 'none',
    },
  })) as PublicKeyCredential | null;

  if (created === null) {
    throw new CeremonyAbandonedError('no passkey was created');
  }

  const response = created.response as AuthenticatorAttestationResponse;
  const publicKey = response.getPublicKey();
  if (publicKey === null) {
    throw new CeremonyAbandonedError(
      'that authenticator did not hand over a public key this browser could read',
    );
  }
  return {
    credentialId: created.id,
    publicKey: base64urlEncode(publicKey),
    algorithm: response.getPublicKeyAlgorithm(),
    authenticatorData: base64urlEncode(response.getAuthenticatorData()),
    clientDataJSON: base64urlEncode(response.clientDataJSON),
  };
}

async function assertPasskey(
  challenge: string,
  rpId: string,
): Promise<AssertionFields> {
  const asserted = (await navigator.credentials.get({
    publicKey: {
      challenge: decode(challenge),
      rpId,
      userVerification: 'required',
    },
  })) as PublicKeyCredential | null;

  if (asserted === null) {
    throw new CeremonyAbandonedError('no passkey was offered');
  }

  const response = asserted.response as AuthenticatorAssertionResponse;
  return {
    credentialId: asserted.id,
    authenticatorData: base64urlEncode(response.authenticatorData),
    clientDataJSON: base64urlEncode(response.clientDataJSON),
    signature: base64urlEncode(response.signature),
  };
}

export async function enrol(
  token: string,
): Promise<AuthClientResult<{ principal: Principal }>> {
  const begun = await postAuth<EnrolmentChallenge>('enrol/begin', { token });
  if (!begun.ok) return begun;

  return postAuth('enrol/complete', {
    token,
    ...(await createPasskey(begun.value)),
  });
}

export async function enrolInvite(
  token: string,
): Promise<AuthClientResult<{ principal: Principal }>> {
  const begun = await postAuth<EnrolmentChallenge>('invite/begin', { token });
  if (!begun.ok) return begun;

  return postAuth('invite/complete', {
    token,
    ...(await createPasskey(begun.value)),
  });
}

export function listInvites() {
  return callAuth<readonly MemberInviteSummary[]>('invites', {
    method: 'GET',
    cache: 'no-store',
  });
}

export function createInvite(input: CreateInviteInput) {
  return postAuth<CreatedInvite>('invites', input);
}

export function revokeInvite(id: string) {
  return postAuth<{ revoked: boolean }>('invites/revoke', { id });
}

export function listHouseholdUsers() {
  return callAuth<readonly HouseholdUserSummary[]>('users', {
    method: 'GET',
    cache: 'no-store',
  });
}

export function setUserDisabled(userId: string, disabled: boolean) {
  return postAuth<HouseholdUserSummary>('users/disable', { userId, disabled });
}

export async function signIn(): Promise<
  AuthClientResult<{ principal: Principal }>
> {
  const begun = await postAuth<{ challenge: string; rpId: string }>(
    'signin/begin',
    {},
  );
  if (!begun.ok) return begun;

  return postAuth(
    'signin/complete',
    await assertPasskey(begun.value.challenge, begun.value.rpId),
  );
}

export async function signOut(): Promise<void> {
  await postAuth('signout', {});
}

export function readCredentialSettings() {
  return callAuth<CredentialSettings>('credentials', { method: 'GET' });
}

async function verifyCredentialChange(): Promise<
  AuthClientResult<AssertionFields>
> {
  const begun = await postAuth<CredentialChangeChallenge>(
    'credentials/verify/begin',
    {},
  );
  if (!begun.ok) return begun;
  return {
    ok: true,
    value: await assertPasskey(begun.value.challenge, begun.value.rpId),
  };
}

export async function addPasskey(): Promise<
  AuthClientResult<CredentialSummary>
> {
  const verified = await verifyCredentialChange();
  if (!verified.ok) return verified;
  const begun = await postAuth<AddPasskeyChallenge>(
    'passkeys/add/begin',
    verified.value,
  );
  if (!begun.ok) return begun;
  return postAuth('passkeys/add/complete', await createPasskey(begun.value));
}

export async function removePasskey(
  credentialId: string,
): Promise<AuthClientResult<null>> {
  const verified = await verifyCredentialChange();
  if (!verified.ok) return verified;
  return postAuth('passkeys/remove', {
    credentialId,
    assertion: verified.value,
  });
}
