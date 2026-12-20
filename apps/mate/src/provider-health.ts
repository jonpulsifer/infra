import type { AssistantMessageEventStream } from '@earendil-works/pi-ai';
import type { Clock } from './clock.ts';
import type { Failure, Route } from './route.ts';

class Streams {
  attempts = 0;
  errors = 0;
  completed = 0;
  meanMs = 0;

  snapshot() {
    return {
      attempts: this.attempts,
      errors: this.errors,
      completed: this.completed,
      meanMs: this.completed ? Math.round(this.meanMs) : null,
    };
  }
}

export class ProviderHealth {
  private readonly streams = {
    primary: new Streams(),
    fallback: new Streams(),
    direct: new Streams(),
  };
  private readonly failures: Partial<Record<Failure, number>> = {};
  private recoveries = 0;
  private lastRecoveryMs: number | null = null;
  trials = 0;
  retries = 0;
  masked = 0;

  constructor(private readonly clock: Clock) {}

  failed(reason: Failure) {
    this.failures[reason] = (this.failures[reason] ?? 0) + 1;
  }

  recovered(since: number) {
    this.recoveries++;
    this.lastRecoveryMs = Math.max(0, this.clock.now() - since);
  }

  observe(
    route: Route | 'direct',
    stream: AssistantMessageEventStream,
    afterFailure = false,
  ) {
    const stats = this.streams[route];
    stats.attempts++;
    const started = this.clock.now();
    void stream.result().then(
      (message) => {
        if (message.stopReason === 'aborted') return;
        if (message.stopReason === 'error') {
          stats.errors++;
          return;
        }
        if (afterFailure) this.masked++;
        const elapsed = message.durationMs ?? this.clock.now() - started;
        if (!Number.isFinite(elapsed) || elapsed < 0) return;
        stats.completed++;
        stats.meanMs += (elapsed - stats.meanMs) / stats.completed;
      },
      () => {
        stats.errors++;
      },
    );
    return stream;
  }

  snapshot() {
    return {
      primary: this.streams.primary.snapshot(),
      fallback: this.streams.fallback.snapshot(),
      direct: this.streams.direct.snapshot(),
      failures: { ...this.failures },
      masked: this.masked,
      trials: this.trials,
      retries: this.retries,
      recoveries: this.recoveries,
      lastRecoveryMs: this.lastRecoveryMs,
    };
  }
}
