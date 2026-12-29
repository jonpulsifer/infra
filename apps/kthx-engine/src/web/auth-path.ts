export const AUTH_PATH_PREFIX = '/internal/auth';

export const AUTH_ACTS = [
  'enrol/begin',
  'enrol/complete',
  'invite/begin',
  'invite/complete',
  'invites',
  'invites/revoke',
  'users',
  'users/disable',
  'signin/begin',
  'signin/complete',
  'signout',
  'session',
  'credentials',
  'credentials/verify/begin',
  'passkeys/add/begin',
  'passkeys/add/complete',
  'passkeys/remove',
  'gateway/link',
  'gateway/unlink',
] as const;

export type AuthAct = (typeof AUTH_ACTS)[number];

export function authPathFor(act: AuthAct): string {
  return `${AUTH_PATH_PREFIX}/${act}`;
}
