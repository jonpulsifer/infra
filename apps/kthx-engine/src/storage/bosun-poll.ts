let at: Date | null = null;

export function recordClaimPoll(now: Date): void {
  at = now;
}

export function lastClaimPollAt(): Date | null {
  return at;
}
