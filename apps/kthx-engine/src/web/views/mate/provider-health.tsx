import type { ProviderHealthSnapshot } from './lib/types.ts';

function elapsed(ms: number | null) {
  if (ms === null) return '—';
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60000)}m ${Math.floor(ms / 1000) % 60}s`;
}

export function ProviderHealth({ health }: { health: ProviderHealthSnapshot }) {
  const failures = Object.entries(health.failures);
  const stats = [
    ['Primary failures', failures.reduce((sum, [, count]) => sum + count, 0)],
    ['Masked by fallback', health.masked],
    ['Turn retries scheduled', health.retries],
    ['Primary trials', health.trials],
    ['Trial recoveries', health.recoveries],
    ['Last recovery', elapsed(health.lastRecoveryMs)],
  ] as const;
  return (
    <section className="space-y-3 rounded-2xl border bg-card p-4 text-sm">
      <h3 className="font-medium">Provider health · since Crew started</h3>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {stats.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="text-lg font-medium tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {failures.length > 0 && (
        <p className="text-xs">
          Primary failures by reason:{' '}
          {failures.map(([reason, count]) => `${reason} ${count}`).join(' · ')}
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        Router failures include sign-in checks. Masked means the same request
        succeeded on fallback. Recovery runs from outage detection until a trial
        restores primary routing, including backoff and idle time.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-right text-xs tabular-nums">
          <thead>
            <tr className="text-muted-foreground">
              <th className="text-left">Route</th>
              <th>Attempts</th>
              <th>Errors</th>
              <th>Timed</th>
              <th>Mean latency</th>
            </tr>
          </thead>
          <tbody>
            {(['primary', 'fallback', 'direct'] as const).map((route) => {
              const row = health[route];
              return (
                <tr key={route} className="border-t">
                  <th
                    scope="row"
                    className="py-2 text-left font-medium capitalize"
                  >
                    {route}
                  </th>
                  <td>{row.attempts}</td>
                  <td>{row.errors}</td>
                  <td>{row.completed}</td>
                  <td>{elapsed(row.meanMs)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted-foreground">
        Inference latency measures successful provider streams through
        completion, including network time but excluding Crew tool execution.
        Attempts include cancellations. Direct calls bypass primary routing.
      </p>
    </section>
  );
}
