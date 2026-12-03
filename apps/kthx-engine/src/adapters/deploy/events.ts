import type {
  DeployEvent,
  DeployPhase,
  DeployVerdict,
  FailureReason,
} from './contract.ts';

export interface DeployEvents {
  now(): number;
  status(
    phase: DeployPhase,
    extra?: { resource?: string; reason?: FailureReason; detail?: string },
  ): DeployEvent;
  log(line: string, resource?: string): DeployEvent;
}

export function deployEvents(now?: () => number): DeployEvents {
  const clock = () => now?.() ?? Date.now();
  return {
    now: clock,
    status: (phase, extra = {}) => ({
      type: 'status',
      at: new Date(clock()),
      phase,
      ...extra,
    }),
    log: (line, resource) => ({
      type: 'log',
      at: new Date(clock()),
      line,
      ...(resource === undefined ? {} : { resource }),
    }),
  };
}

export function internalFailure(detail: string): DeployVerdict {
  return { phase: 'FAILED', reason: 'INTERNAL', detail };
}
