type Total = { samples: number; value: number | null };
type Timing = { samples: number; p90Ms: number | null };
type Usage = {
  attempts: number;
  tokens: Total;
  reported: Total;
  estimated: Total;
  equivalent: Total;
};
export type WorkflowSummary = Usage & {
  runIds: string[];
  runs: number;
  completed: number;
  failed: number;
  open: number;
  retries: number;
  terminalCompletionRate: number | null;
  duration: Timing;
  reportedPerCompletion: number | null;
  estimatedPerCompletion: number | null;
  equivalentPerCompletion: number | null;
};
type Run = {
  id: string;
  name: string;
  version: number;
  status: string;
  startedAt: string;
};
export type WorkflowAnalyticsReport = {
  from: string;
  to: string;
  limit: number;
  truncated: boolean;
  overview: WorkflowSummary;
  trends: (WorkflowSummary & { day: string })[];
  workflows: (WorkflowSummary & { workflow: string })[];
  steps: (Usage & {
    runIds: string[];
    step: string;
    kind: string;
    retries: number;
    failed: number;
    latency: Timing;
    retryDelay: Total;
  })[];
  attribution: (Usage & {
    runIds: string[];
    workflow: string;
    handler: string | null;
    model: string | null;
  })[];
  approvals: {
    runIds: string[];
    signals: number;
    pending: number;
    resolved: Timing;
    oldestPendingMs: number | null;
    rejections: null;
  };
  runs: Run[];
};
export type WorkflowAnalyticsTrace = Run & {
  events: {
    node: string;
    event: string;
    at: string;
    target: string | null;
    status: string | null;
  }[];
  attempts: {
    node: string;
    kind: string;
    handler: string | null;
    model: string | null;
    number: number;
    startedAt: string;
    finishedAt: string | null;
    outcome: string | null;
    retryDelayMs: number | null;
    totalTokens: number | null;
    costUsd: number | null;
    apiEquivalentUsd: number | null;
    costEstimated: boolean | null;
  }[];
  waits: {
    node: string;
    enteredAt: string;
    signaledAt: string | null;
    waitMs: number | null;
  }[];
};
