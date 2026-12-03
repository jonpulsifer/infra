import type { DeployPhase, FailureReason } from '../contract.ts';

export interface DeliveryStatus {
  phase: DeployPhase;
  reason?: FailureReason;
  detail?: string;
  debug?: unknown;
}
