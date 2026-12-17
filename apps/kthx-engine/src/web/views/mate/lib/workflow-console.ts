import { consolePath } from '../../../impersonation.ts';

export type WorkflowVersion = {
  name: string;
  version: number;
  digest: string;
  runnable?: boolean;
};

export type WorkflowRun = {
  package?: string | null;
  target?: string | null;
  startedAt?: string;
  id: string;
  name: string;
  version: number;
  status: string;
};

export type WorkflowCatalogue = {
  starters?: {
    kind: string;
    handler: string;
    input: string;
    output: string;
    yaml: string;
  }[];
  versions: WorkflowVersion[];
  runs: WorkflowRun[];
  dependencyReportAvailable: boolean;
  repository: string | null;
};

export type WorkflowDetail = {
  run: WorkflowRun;
  humanSignal?: { node: string; schema: unknown } | null;
  acknowledgmentAvailable: boolean;
  history: unknown[];
  attempts: unknown[];
  evidence: unknown[];
};

export async function workflowRequest<T>(
  path = '',
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(
    consolePath(`/api/mate/admin/workflows${path}`),
    {
      method: body === undefined ? 'GET' : 'POST',
      credentials: 'same-origin',
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    },
  );
  const result = await response.json().catch(() => null);
  if (!response.ok || result === null) {
    throw new Error(
      result?.error ?? `Workflow request failed (${response.status}).`,
    );
  }
  return result as T;
}
