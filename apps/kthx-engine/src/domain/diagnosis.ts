import {
  type Blame,
  blameFor,
  type DeployPhase,
  type DeployVerdict,
  type FailureReason,
} from '../adapters/deploy/contract.ts';

export interface Diagnosis {
  readonly reason: FailureReason;
  readonly blame: Blame | null;
  readonly detail: string | null;
  readonly debug: unknown;
}

export function diagnosisOf(verdict: DeployVerdict): Diagnosis | null {
  if (verdict.phase === 'LIVE') return null;
  return {
    reason: verdict.reason,
    blame: blameFor(verdict.reason),
    detail: verdict.detail ?? null,
    debug: verdict.debug ?? null,
  };
}

export function failureColumns(diagnosis: Diagnosis): {
  phase: 'FAILED';
  reason: FailureReason;
  blame: Blame | null;
  detail: string | null;
  debug: unknown;
} {
  return {
    phase: 'FAILED',
    reason: diagnosis.reason,
    blame: diagnosis.blame,
    detail: diagnosis.detail,
    debug: diagnosis.debug,
  };
}

export function hasDrifted(args: {
  readonly phase: DeployPhase;
  readonly desiredDigest: string;
  readonly observedDigest: string | null;
  readonly observedPhase?: DeployPhase;
  readonly desiredSchedule?: string | null;
  readonly observedSchedule?: string | null;
}): boolean {
  if (args.phase !== 'LIVE') return false;
  if (args.observedDigest === null) return true;
  if (args.observedPhase === 'FAILED') return true;
  if (scheduleDrift(args) !== null) return true;
  return args.observedDigest !== args.desiredDigest;
}

export function scheduleDrift(args: {
  readonly desiredSchedule?: string | null;
  readonly observedSchedule?: string | null;
}): string | null {
  if (args.observedSchedule === undefined) return null;
  const desired = args.desiredSchedule ?? null;
  if (desired === args.observedSchedule) return null;
  if (args.observedSchedule === null) {
    return `nothing is firing this job — it declares the schedule "${desired}", and the platform holds none`;
  }
  return desired === null
    ? `this job declares no schedule, and the platform is still firing it on "${args.observedSchedule}"`
    : `this job declares the schedule "${desired}", and the platform is firing it on "${args.observedSchedule}"`;
}
