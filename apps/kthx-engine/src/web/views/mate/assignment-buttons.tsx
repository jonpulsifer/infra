import { Square } from 'lucide-react';
import { Button } from '../../ui/button.tsx';
import type { AssignmentActions } from './lib/chat-controls.ts';
import type { SubagentSummary } from './lib/types.ts';

export function AssignmentButtons({
  worker,
  actions,
  held = false,
}: {
  worker: SubagentSummary;
  actions: AssignmentActions;
  held?: boolean;
}) {
  if (worker.status !== 'running') return null;
  const state = actions.stopState(worker);
  return (
    <>
      {state && (
        <span role="status" className="text-xs">
          {state}
        </span>
      )}
      {!held && actions.canSteer(worker) && (
        <Button
          type="button"
          size="xs"
          variant="outline"
          title={`Steer ${worker.title}`}
          onClick={() => actions.steer(worker)}
        >
          Steer
        </Button>
      )}
      {actions.canStop(worker) && (
        <Button
          type="button"
          size="xs"
          variant="destructive"
          disabled={false}
          title={`Stop ${worker.title}. This does not reverse side effects.`}
          onClick={() => actions.stop(worker)}
        >
          <Square aria-hidden="true" className="size-3" />
          Stop
        </Button>
      )}
    </>
  );
}
