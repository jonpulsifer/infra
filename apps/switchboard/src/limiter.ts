const DAY_MS = 24 * 60 * 60_000;

export type LimitReason = 'cooldown' | 'daily-cap';
export type LimitResult = { ok: true } | { ok: false; reason: LimitReason };

export interface LimiterOptions {
  readonly dailyCap: number;
  readonly cooldownMs: number;
}

export class Limiter {
  private readonly attempts: number[] = [];
  private lastAttempt = Number.NEGATIVE_INFINITY;

  constructor(private readonly opts: LimiterOptions) {}

  attempt(now: number): LimitResult {
    if (now - this.lastAttempt < this.opts.cooldownMs) {
      return { ok: false, reason: 'cooldown' };
    }
    this.prune(now);
    if (this.attempts.length >= this.opts.dailyCap) {
      return { ok: false, reason: 'daily-cap' };
    }
    this.attempts.push(now);
    this.lastAttempt = now;
    return { ok: true };
  }

  private prune(now: number): void {
    const floor = now - DAY_MS;
    while (this.attempts.length > 0 && (this.attempts[0] ?? 0) <= floor) {
      this.attempts.shift();
    }
  }
}
