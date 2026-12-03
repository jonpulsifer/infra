import { groupActivity } from '../lib/activity.ts';
import type { ToolCall } from '../lib/types.ts';
import './activity.css';

const states = {
  in_progress: 'Running',
  complete: 'Done',
  error: 'Failed',
};

export function Activity({ tools }: { tools: ToolCall[] }) {
  return (
    <div className="activity" aria-label="Tool activity" role="group">
      {Array.from(groupActivity(tools), ([label, calls]) => {
        const failed = calls.filter((call) => call.state === 'error').length;
        const running = calls.filter(
          (call) => call.state === 'in_progress',
        ).length;
        return (
          <details className="activity-group" key={label}>
            <summary>
              <span className="activity-label">{label}</span>
              <span className="activity-count">{calls.length}</span>
              {running > 0 && (
                <span className="activity-running">{running} running</span>
              )}
              {failed > 0 && (
                <span className="activity-error">{failed} failed</span>
              )}
            </summary>
            <ul>
              {calls.map((call) => (
                <li key={call.id}>
                  <code>{call.title}</code>
                  <span data-state={call.state}>{states[call.state]}</span>
                </li>
              ))}
            </ul>
          </details>
        );
      })}
    </div>
  );
}
