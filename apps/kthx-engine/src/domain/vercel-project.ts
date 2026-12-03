import { type WorkloadNameParts, workloadName } from './workload-name.ts';

export const VERCEL_PROJECT_NAME_LIMIT = 100;

export function vercelProjectName(parts: WorkloadNameParts): string {
  return workloadName(parts, VERCEL_PROJECT_NAME_LIMIT);
}
