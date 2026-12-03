export const SESSION_EXPIRED_EVENT = 'kthx:session-expired';

export function reportSessionExpired(): void {
  dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
}
