export type WorkflowTraceEvent = {
  sequence: string;
  node: string;
  event: string;
  at: string;
  attempt: number | null;
};

export type WorkflowAttempt = {
  node: string;
  number: number;
  started_at: string;
  finished_at: string | null;
  outcome: string | null;
  latencyMs: number | null;
  retryDelayMs: number | null;
  totalTokens: number | null;
  costUsd: number | null;
  costEstimated: boolean | null;
};

const events: Record<string, string> = {
  started: 'Run started',
  claimed: 'Attempt started',
  retry_scheduled: 'Retry scheduled',
  failed: 'Step failed',
  access_revoked: 'Access revoked; execution stopped',
  human_signal: 'Human response recorded',
  advanced: 'Step advanced',
};

function duration(ms: number | null) {
  return ms == null ? 'Unknown' : `${ms.toLocaleString()} ms`;
}

export function WorkflowTrace({
  trace,
  attempts,
}: {
  trace: WorkflowTraceEvent[];
  attempts: WorkflowAttempt[];
}) {
  return (
    <section className="space-y-3" aria-label="Execution trace">
      <h3 className="font-semibold">Execution trace</h3>
      {trace.length === 0 ? (
        <p>No trace events recorded.</p>
      ) : (
        <ol className="space-y-1 text-sm">
          {trace.map(({ sequence, node, event, at, attempt }) => (
            <li key={sequence}>
              <time dateTime={at}>{new Date(at).toLocaleString()}</time>
              {' · '}
              {node}
              {attempt != null && ` #${attempt}`}
              {' · '}
              {events[event] ?? 'Workflow event'}
            </li>
          ))}
        </ol>
      )}
      <h4 className="font-semibold">Step attempts</h4>
      {attempts.length === 0 ? (
        <p>No executor attempts recorded.</p>
      ) : (
        <div className="overflow-auto">
          <table className="w-full text-left text-sm [&_td]:p-2 [&_th]:p-2">
            <thead>
              <tr>
                <th scope="col">Step</th>
                <th scope="col">Attempt</th>
                <th scope="col">Outcome</th>
                <th scope="col">Latency</th>
                <th scope="col">Retry delay</th>
                <th scope="col">Tokens</th>
                <th scope="col">Cost (USD)</th>
              </tr>
            </thead>
            <tbody>
              {attempts.map((attempt) => (
                <tr key={`${attempt.node}:${attempt.number}`}>
                  <th scope="row">{attempt.node}</th>
                  <td>
                    {attempt.number}
                    {attempt.number > 1 && ` (retry ${attempt.number - 1})`}
                  </td>
                  <td>
                    {attempt.outcome?.replaceAll('_', ' ') ?? 'In progress'}
                  </td>
                  <td>{duration(attempt.latencyMs)}</td>
                  <td>{duration(attempt.retryDelayMs)}</td>
                  <td>{attempt.totalTokens?.toLocaleString() ?? 'Unknown'}</td>
                  <td>
                    {attempt.costUsd == null
                      ? 'Unknown'
                      : `${attempt.costUsd}${attempt.costEstimated ? ' (estimated)' : ''}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
