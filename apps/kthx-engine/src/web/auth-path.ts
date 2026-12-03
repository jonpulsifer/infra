export const AUTH_PATH_PREFIX = '/internal/auth';

export const AUTH_ACTS = [
  'enrol/begin',
  'enrol/complete',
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
